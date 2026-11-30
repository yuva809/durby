import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SettingsService } from '../../../platform/config/settings';
import { OutboxCleanup, OutboxService } from '../../../platform/outbox';
import type { TenantTransactionClient } from '../../../platform/tenancy';

/** Reminders queued per organization and pass; the rest goes next hour. */
const BATCH = 500;
const HOUR_MS = 3_600_000;

/**
 * Reminder before the visit (docs/modules/reservations.md → Mail, R2.5). The worker's hourly pass, per organization in
 * its own transaction: a booking still `booked`, not a walk-in, whose guest has an email and is not erased, starting
 * within `reservations.reminderLeadHours` (at its location; 0 = none) and made before that window opened (else the
 * confirmation just went out), gets `reminder_sent_at` and a `reservations.reminder.due` event; the mail handler
 * sends it. A pass rather than one delayed event per booking, so a moved booking or a changed setting needs no
 * rescheduling: moving the start clears `reminder_sent_at`.
 */
@Injectable()
export class GuestReminders implements OnModuleInit {
  constructor(
    private readonly cleanup: OutboxCleanup,
    private readonly settings: SettingsService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit(): void {
    this.cleanup.register({ name: 'guestReminders', run: (tx, now) => this.run(tx, now) });
  }

  async run(tx: TenantTransactionClient, now: Date): Promise<number> {
    const locations = await tx.location.findMany({
      where: { archivedAt: null },
      select: { id: true },
    });
    let queued = 0;
    for (const { id: locationId } of locations) {
      const resolved = await this.settings.all({ locationId }, tx);
      const hours = resolved.get('reservations.reminderLeadHours')?.value as number;
      if (!hours) continue;
      const until = new Date(now.getTime() + hours * HOUR_MS);
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id
          FROM reservations r
          JOIN reservation_guests g ON g.id = r.guest_id
         WHERE r.location_id = ${locationId}::uuid
           AND r.status = 'booked'
           AND r.source <> 'walk_in'
           AND r.reminder_sent_at IS NULL
           AND r.starts_at > ${now}
           AND r.starts_at <= ${until}
           AND r.created_at < r.starts_at - make_interval(hours => ${hours})
           AND g.email IS NOT NULL
           AND g.anonymised_at IS NULL
         ORDER BY r.starts_at, r.id
         LIMIT ${BATCH - queued}
         FOR UPDATE OF r SKIP LOCKED`;
      for (const { id } of due) {
        await tx.reservation.update({ where: { id }, data: { reminderSentAt: now } });
        await this.outbox.add(tx, {
          type: 'reservations.reminder.due',
          payload: { reservationId: id, locationId },
        });
      }
      queued += due.length;
      if (queued >= BATCH) break;
    }
    return queued;
  }
}

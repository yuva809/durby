import { Inject, Injectable } from '@nestjs/common';
import {
  asCountryCode,
  type BookingImportReason,
  type BookingImportResult,
  type BookingImportRow,
  type ImportBookingsRequest,
  type ImportBookingsResponse,
  normalisePhone,
  zonedInstant,
} from '@durby/shared';
import { Clock } from '../../../platform/auth';
import { SettingsService } from '../../../platform/config/settings';
import { IdempotencyService } from '../../../platform/idempotency';
import { AccessService } from '../../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../../platform/tenancy';
import { reservationErrors } from '../reservations-errors';
import { readableLocation } from '../setup/table-rules.service';
import { BookingsService } from './bookings.service';
import { shortLockWaits } from './busy';

const CREATE = 'reservations.bookings.create';

interface Batch {
  locationId: string;
  channel: ImportBookingsRequest['channel'];
  sendReminders: boolean;
  timeZone: string;
  country: string;
  now: Date;
}

/**
 * Bookings from another system's file (docs/modules/reservations.md → Import, ADR 0109). One batch is one transaction;
 * a row that can't be booked is answered, the others are still made. Guests have their confirmation already, so pacing
 * and reservation hours don't refuse (audited as a staff override); a table is never booked twice.
 */
@Injectable()
export class BookingImportService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly bookings: BookingsService,
    private readonly idempotency: IdempotencyService,
    private readonly clock: Clock,
  ) {}

  async import(body: ImportBookingsRequest): Promise<ImportBookingsResponse> {
    const { tenantId } = this.tenantContext.require();
    const { locationId, channel, sendReminders } = body;
    return this.db.$transaction(async (tx) => {
      await shortLockWaits(tx);
      await readableLocation(tx, this.access, locationId);
      await this.access.assert(CREATE, { locationId });
      // One import per location at a time, so two uploads of one file never make a booking twice.
      const key = `booking_import:${tenantId}:${locationId}`;
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      const batch: Batch = {
        locationId,
        channel,
        sendReminders,
        timeZone: await this.settings.get('timezone', { locationId }, tx),
        country: await this.settings.get('country', { locationId }, tx),
        now: this.clock.now(),
      };
      const data: BookingImportResult[] = [];
      for (const row of body.rows) data.push(await this.importRow(tx, batch, row));
      const response = { data };
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  private async importRow(
    tx: TenantTransactionClient,
    batch: Batch,
    row: BookingImportRow,
  ): Promise<BookingImportResult> {
    const answer = (
      outcome: BookingImportResult['outcome'],
      more: Partial<BookingImportResult> = {},
    ): BookingImportResult => ({
      row: row.row,
      outcome,
      reason: null,
      number: null,
      phoneLeftOut: false,
      ...more,
    });
    const start = zonedInstant(row.date, row.time, batch.timeZone);
    if (!start) return answer('failed', { reason: 'time' });

    const phone = row.phone
      ? normalisePhone(row.phone, asCountryCode(batch.country))
      : ({ ok: true, e164: undefined } as const);
    const guest = {
      name: row.name,
      ...(row.email && { email: row.email }),
      ...(phone.ok && phone.e164 && { phone: phone.e164 }),
    };

    const known = await this.find(tx, batch, row, start, guest);
    if (known) {
      const same =
        known.startsAt.getTime() === start.getTime() && known.partySize === row.partySize;
      return answer(same ? 'exists' : 'differs', { number: known.number });
    }
    if (start.getTime() <= batch.now.getTime()) return answer('skipped', { reason: 'past' });

    const made = await this.bookings.book(tx, {
      locationId: batch.locationId,
      start,
      partySize: row.partySize,
      guest,
      guestNote: row.note ?? null,
      staffNote: null,
      force: true,
      now: batch.now,
      channel: batch.channel,
      externalRef: row.ref ?? null,
      // As if it had gone out; moving the booking clears it, so the new time gets one.
      reminderSentAt: batch.sendReminders ? null : batch.now,
      // Another booking took the table meanwhile: the transaction is over, so the batch is sent again.
      onTaken: reservationErrors.busy,
    });
    if (!made.ok) return answer('failed', { reason: reasonOf(made.problem) });
    return answer('created', { number: made.row.number, phoneLeftOut: !phone.ok });
  }

  /** The booking an earlier upload made: by the channel's number, else by time, party and guest. */
  private find(
    tx: TenantTransactionClient,
    { locationId, channel }: Batch,
    row: BookingImportRow,
    startsAt: Date,
    guest: { name: string; email?: string; phone?: string },
  ) {
    return tx.reservation.findFirst({
      where: {
        locationId,
        channel,
        ...(row.ref
          ? { externalRef: row.ref }
          : {
              externalRef: null,
              startsAt,
              partySize: row.partySize,
              // A returning guest keeps the name they had, so their email or phone count as well.
              guest: {
                OR: [
                  { name: { equals: guest.name, mode: 'insensitive' as const } },
                  ...(guest.email ? [{ email: guest.email }] : []),
                  ...(guest.phone ? [{ phone: guest.phone }] : []),
                ],
              },
            }),
      },
      select: { number: true, startsAt: true, partySize: true },
      orderBy: { id: 'asc' },
    });
  }
}

const reasonOf = (problem: string): BookingImportReason =>
  problem === 'party_size_out_of_range' ? 'party_size' : 'no_table';

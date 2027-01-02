'use client';

import type { LabelKey } from '@durby/i18n';
import type { Order, SendTicketResponse } from '@durby/shared';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { voidLines } from '../../lib/pos/api';
import { useActionKey } from '../../lib/use-action-key';
import { Field, FormDialog } from '../form-dialog';
import { Input } from '../ui/input';
import { Select } from '../ui/select';

/** The built-in reasons, offered while the setting `pos.cancelReasons` is empty (ADR 0110). */
export const STANDARD_CANCEL_REASONS = [
  'pos.order.voidReasons.wrongItem',
  'pos.order.voidReasons.changedMind',
  'pos.order.voidReasons.kitchenMistake',
  'pos.order.voidReasons.notAvailable',
  'pos.order.voidReasons.longWait',
] as const satisfies readonly LabelKey[];

/** Choose how many of each sent item to void, and why; the caller prints the VOID ticket. */
export function VoidDialog({
  order,
  reasons: own,
  reasonRequired,
  onVoided,
}: {
  order: Order;
  /** `pos.cancelReasons` at the table's location; empty: the built-in ones. */
  reasons: readonly string[];
  /** `pos.cancelReasonRequired` there. */
  reasonRequired: boolean;
  onVoided: (response: SendTicketResponse) => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const lines = order.tickets.flatMap((ticket) => ticket.lines.filter((l) => l.remaining > 0));
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const reasons = own.length > 0 ? own : STANDARD_CANCEL_REASONS.map((label) => t(label));
  // Nothing is chosen at first, so nobody saves a reason they didn't pick.
  const [chosenReason, setReason] = useState('');
  // The list may change while the page is open: never send a reason it doesn't show.
  const reason = reasons.includes(chosenReason) ? chosenReason : '';
  const [reasonProblem, setReasonProblem] = useState<string | null>(null);

  return (
    <FormDialog
      trigger={t('pos.order.void')}
      triggerVariant="outline"
      testId="void-items"
      title={t('pos.order.voidTitle')}
      onOpen={() => {
        setCounts({});
        setProblem(null);
        setReason('');
        setReasonProblem(null);
      }}
      submit={() => {
        const chosen = lines
          .map((line) => ({ lineId: line.id, quantity: Number(counts[line.id] ?? '0') }))
          .filter((l) => l.quantity > 0);
        const invalid = lines.some((line) => {
          const n = Number(counts[line.id] ?? '0');
          return !Number.isInteger(n) || n < 0 || n > line.remaining;
        });
        if (chosen.length === 0 || invalid) {
          setProblem(t('pos.order.voidNothing'));
          return null;
        }
        setProblem(null);
        if (reasonRequired && !reason) {
          setReasonProblem(t('pos.order.voidReasonRequired'));
          return null;
        }
        setReasonProblem(null);
        return voidLines(store, action, order.id, {
          lines: chosen,
          ...(reason ? { reason } : {}),
        }).then((result) => {
          if (result.ok && result.data) onVoided(result.data);
          return result;
        });
      }}
      onDone={() => undefined}
    >
      <p className="text-sm text-muted-foreground">{t('pos.order.voidDescription')}</p>
      {lines.map((line) => (
        <Field
          key={line.id}
          id={`${id}-${line.id}`}
          label={t('pos.order.lineQuantity', {
            quantity: String(line.remaining),
            name: line.productName,
          })}
          problem={null}
        >
          <Input
            id={`${id}-${line.id}`}
            inputMode="numeric"
            aria-label={t('pos.order.voidQuantity', { name: line.productName })}
            value={counts[line.id] ?? ''}
            onChange={(e) => setCounts((c) => ({ ...c, [line.id]: e.target.value }))}
          />
        </Field>
      ))}
      <Field id={`${id}-reason`} label={t('pos.order.voidReason')} problem={reasonProblem}>
        <Select
          id={`${id}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          data-testid="void-reason"
        >
          <option value="">
            {t(reasonRequired ? 'pos.order.voidReasonChoose' : 'pos.order.voidReasonNone')}
          </option>
          {reasons.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </Field>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </FormDialog>
  );
}

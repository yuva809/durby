'use client';

import { useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../auth/errors';
import { useActionKey } from '../use-action-key';
import { markTableCleaned } from './api';

/**
 * Cleaned for a table that waits for it (docs/modules/pos.md → Table states): the card on the order panel and the
 * phone's bottom bar both mark it through this, then `onDone` reloads the table.
 */
export function useMarkTableCleaned(
  tableId: string,
  onDone: () => void,
): {
  busy: boolean;
  /** The last tap failed: the label, shown where the button is. */
  error: string | null;
  clean: () => void;
} {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void markTableCleaned(store, action, tableId).then((result) => {
      setBusy(false);
      if (result.ok) onDone();
      else setError(t(errorLabel(result.code)));
    });
  };
  return { busy, error, clean };
}

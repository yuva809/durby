'use client';

import { useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useOrderQueue } from '../../lib/offline/use-order-queue';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../ui/dialog';

/** Asks before signing out while this person's orders still wait on this device (ADR 0098). */
export function useSignOutGuard() {
  const t = useT();
  const { own } = useOrderQueue();
  const [pending, setPending] = useState<(() => void) | null>(null);
  const guard = (signOut: () => void) => {
    if (own.length === 0) signOut();
    else setPending(() => signOut);
  };
  const dialog = (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
      <DialogContent closeLabel={t('pos.offline.stay')}>
        <DialogTitle>{t('pos.offline.signOutTitle', { count: String(own.length) })}</DialogTitle>
        <DialogDescription>{t('pos.offline.signOutDescription')}</DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={() => setPending(null)}>
            {t('pos.offline.stay')}
          </Button>
          <Button
            onClick={() => {
              setPending(null);
              pending?.();
            }}
            data-testid="sign-out-anyway"
          >
            {t('pos.offline.signOutAnyway')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { guard, dialog };
}

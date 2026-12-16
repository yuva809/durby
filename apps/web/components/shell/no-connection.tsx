'use client';

import { CloudOff } from 'lucide-react';
import { useEffect } from 'react';
import { useT } from '../../app/labels-provider';
import { Button } from '../ui/button';

/** The app was opened without a connection and nobody can be let in (ADR 0099). */
export function NoConnection() {
  const t = useT();
  useEffect(() => {
    const again = () => window.location.reload();
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, []);
  return (
    <main
      className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center"
      data-testid="no-connection"
    >
      <CloudOff aria-hidden className="size-10 text-muted-foreground" />
      <h1 className="text-2xl font-semibold">{t('pos.offline.noConnectionTitle')}</h1>
      <p className="max-w-md text-muted-foreground">{t('pos.offline.noConnection')}</p>
      <Button onClick={() => window.location.reload()}>{t('pos.offline.tryAgain')}</Button>
    </main>
  );
}

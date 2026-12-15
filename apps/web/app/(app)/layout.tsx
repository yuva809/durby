'use client';

import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { ChoosePassword } from '../../components/auth/choose-password';
import { DeviceTicketPrinter } from '../../components/pos/device-ticket-printer';
import { PrintJobRunner } from '../../components/pos/print-job-runner';
import { AppShell } from '../../components/shell/app-shell';
import { Skeleton } from '../../components/ui/skeleton';
import { loginPath } from '../../lib/auth/next-path';
import { loadDeviceSettings } from '../../lib/print/device-settings';
import { nativePrinter } from '../../lib/print/native';
import { useSendWaiting } from '../../lib/offline/use-order-queue';
import { NoConnection } from '../../components/shell/no-connection';
import { useOffline } from '../../lib/offline/connection';
import { useAuth } from '../providers';

/**
 * Signed-in pages. The access token lives in memory only (docs/platform/auth.md → Web), so the
 * guard runs in the browser: a skeleton while the session restores, /login when there is none.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  const { status, session } = useAuth();
  // Orders saved on this device go out from any page (ADR 0098).
  useSendWaiting();
  const router = useRouter();
  const pathname = usePathname();
  // Opened without a connection and with nobody to let in: the sign-in page can't load either (ADR 0099).
  const offline = useOffline();

  useEffect(() => {
    if (status === 'anonymous' && !offline) router.replace(loginPath(pathname));
  }, [status, offline, router, pathname]);

  // Inside the Android app: this device's settings (prints, till location, receipt printers), once per page.
  useEffect(() => {
    if (nativePrinter()) void loadDeviceSettings();
  }, []);

  if (status === 'anonymous' && offline) return <NoConnection />;
  if (status !== 'authenticated') {
    return (
      <div
        className="flex min-h-dvh flex-col gap-4 p-6"
        aria-busy="true"
        data-testid="shell-loading"
      >
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-6 w-full max-w-md" />
        <Skeleton className="h-6 w-full max-w-sm" />
      </div>
    );
  }
  // A temporary password: nothing else until it is changed (ADR 0023 §3).
  if (session?.passwordChangeRequired) return <ChoosePassword />;
  return (
    <>
      <AppShell>{children}</AppShell>
      {/* Print jobs on the till, on every page, in the Android app only (ADR 0033). */}
      <PrintJobRunner />
      {/* Tickets of orders waiting on this device, printed from it (ADR 0104); in the Android app only. */}
      <DeviceTicketPrinter />
    </>
  );
}

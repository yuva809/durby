'use client';

import { usePathname } from 'next/navigation';
import { FloorPage } from './floor-page';
import { OfflineBar } from './offline-bar';
import { OrderPage } from './order-page';

/**
 * /service and /service/[tableId]: the floor and its tables as one page, chosen by the address (ADR 0098). Moving
 * between them asks the server for nothing, so it works without a connection.
 */
export function ServicePage() {
  const tableId = /^\/service\/([^/]+)/.exec(usePathname())?.[1];
  return (
    <>
      <OfflineBar />
      {tableId ? <OrderPage key={tableId} tableId={tableId} /> : <FloorPage />}
    </>
  );
}

import { Suspense } from 'react';
import { HostPage } from '../../../components/reservations/host-page';

// The host map reads its view and moment from the address (useSearchParams), which needs a Suspense boundary.
export default function Page() {
  return (
    <Suspense>
      <HostPage />
    </Suspense>
  );
}

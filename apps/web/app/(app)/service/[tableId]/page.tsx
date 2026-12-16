import { Suspense } from 'react';
import { ServicePage } from '../../../../components/pos/service-page';

// One page with the floor (ADR 0098). The floor reads its view from the address (useSearchParams), which needs a Suspense boundary.
export default function Page() {
  return (
    <Suspense>
      <ServicePage />
    </Suspense>
  );
}

import { Suspense } from 'react';
import { ProfitReport } from '../../../../components/reports/profit-report';

// The page reads its period from the URL (useSearchParams), which needs a Suspense boundary.
export default function Page() {
  return (
    <Suspense>
      <ProfitReport />
    </Suspense>
  );
}

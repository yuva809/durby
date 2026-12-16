import { Suspense } from 'react';
import { TipsReport } from '../../../../components/reports/tips-report';

// The page reads its period from the URL (useSearchParams), which needs a Suspense boundary.
export default function Page() {
  return (
    <Suspense>
      <TipsReport />
    </Suspense>
  );
}

import { Suspense } from 'react';
import { CorrectionsReport } from '../../../../components/reports/corrections-report';

// The page reads its period from the URL (useSearchParams), which needs a Suspense boundary.
export default function Page() {
  return (
    <Suspense>
      <CorrectionsReport />
    </Suspense>
  );
}

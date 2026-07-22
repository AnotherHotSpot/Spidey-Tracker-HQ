'use client';

import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import Calendar from '@/components/pages/Calendar';

// useSearchParams() must sit inside a Suspense boundary or the build fails.
export default function Page() {
  return (
    <Suspense fallback={<Card className="text-muted-foreground">Loading…</Card>}>
      <Calendar />
    </Suspense>
  );
}

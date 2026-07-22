'use client';

import dynamic from 'next/dynamic';
import { Card } from '@/components/ui/card';

// ssr:false is mandatory: Leaflet reads `window` at import time and throws in a
// server render. It was a lazy() chunk under Vite, which never SSR'd.
const MapPage = dynamic(() => import('@/components/pages/Map'), {
  ssr: false,
  loading: () => <Card className="text-muted-foreground" style={{ margin: 24 }}>Loading map…</Card>,
});

export default function Page() {
  return <MapPage />;
}

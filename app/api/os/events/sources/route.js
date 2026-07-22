import { eventSources } from '@/backend/os/events';
import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return jsonControlPlane({ sources: eventSources() });
}

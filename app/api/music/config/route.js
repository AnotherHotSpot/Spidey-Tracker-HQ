import { isConfigured } from '@/backend/lib/music-token';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json({ configured: isConfigured() });
}

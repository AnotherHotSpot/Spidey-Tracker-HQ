import { listInternships } from '@/backend/lib/internships';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(listInternships());
}

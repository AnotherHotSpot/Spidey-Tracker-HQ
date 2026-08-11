import { setApplied } from '@/backend/lib/internships';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  if (typeof input.applied !== 'boolean') return err('applied (boolean) required');
  const result = setApplied(Number(id), input.applied);
  if (!result) return err('not found', 404);
  return json(result);
}

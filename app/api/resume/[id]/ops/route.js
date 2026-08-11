import { applyResumeOps } from '@/backend/lib/resume';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The résumé write path: POST { ops: [{op, path, …}], expected_updated_at? }.
 *
 * Ops are applied server-side against the row as it is RIGHT NOW, which is what
 * makes two in-flight edits (you typing on the sheet, Spidey editing by voice)
 * compose instead of clobbering each other. A bad op rejects the whole batch
 * without touching stored data.
 *
 * `expected_updated_at` is optional optimistic concurrency; it returns 409 so a
 * client holding a stale (or Content-Protocol-masked) document finds out loudly
 * instead of writing stand-in data over the real résumé.
 */
export async function POST(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  if (!Array.isArray(input?.ops)) return err('ops array required', 400);

  const r = applyResumeOps(Number(id), input.ops, { expectedUpdatedAt: input.expected_updated_at });
  if (r?.stale) return err('résumé changed since you loaded it — reload before editing', 409);
  if (r?.error) return json(r, { status: 400 });
  return json(r);
}

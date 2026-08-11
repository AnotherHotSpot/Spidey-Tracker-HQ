import { getFullResume, setContact, saveDoc, deleteResume } from '@/backend/lib/resume';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const r = getFullResume(Number(id));
  if (!r) return err('unknown résumé', 404);
  return json(r);
}

/**
 * Two shapes, deliberately distinct:
 *   { data: <whole v5 document> }  → replace everything (import, JSON restore)
 *   { full_name, email, label, … } → patch the header fields only
 *
 * Ordinary field edits do NOT come here — they go to /ops, which applies
 * `{path, value}` against freshly-read data so two edits in flight can't revert
 * each other. See the header of lib/resume/paths.js.
 */
export async function PUT(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  const r = input?.data
    ? saveDoc(Number(id), input.data, { label: input.label, payload: { replaced: true } })
    : setContact(Number(id), input);
  if (r?.error) return json(r, { status: 400 });
  return json(r);
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  const r = deleteResume(Number(id));
  if (r.error) return err('unknown résumé', 404);
  return noContent();
}

import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Create tasks for the reviewed assignment list. Input is re-sanitized in the
// lib; duplicates (same class + title + due date, still open) are skipped so a
// re-import doesn't double the semester up.
export async function POST(req, { params }) {
  const { id } = await params;
  const { assignments } = await body(req);
  try {
    const { applySyllabus } = await import('@/backend/lib/syllabus-import');
    const out = applySyllabus(Number(id), assignments);
    return json(out, { status: 201 });
  } catch (e) {
    return json({ error: e.message }, { status: 400 });
  }
}

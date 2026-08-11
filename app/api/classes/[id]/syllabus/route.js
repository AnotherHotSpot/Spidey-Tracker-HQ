import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Parse a syllabus (PDF/DOCX/TXT/MD as base64 in `data`, or pasted `text`) into
// a PREVIEW assignment list for this class. No tasks are created here — the
// user reviews the list and confirms via POST .../syllabus/apply. Lazily
// imported so the parser libs never load unless used.
export async function POST(req, { params }) {
  const { id } = await params;
  const { filename, data, text } = await body(req);
  try {
    const { parseSyllabus } = await import('@/backend/lib/syllabus-import');
    const buffer = data ? Buffer.from(String(data), 'base64') : undefined;
    const out = await parseSyllabus({ classId: id, filename, buffer, text });
    return json(out);
  } catch (e) {
    return json({ error: e.message }, { status: 400 });
  }
}

import { json } from '@/lib/http';
import { body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Import an existing résumé: a PDF/DOCX/TXT/MD file (base64 in `data`), pasted
// `text`, or a `json` we exported. Text extraction is local; the structuring
// pass uses Claude, and falls back to a raw-text section rather than losing the
// upload. Lazily imported so the parser libs never load unless used.
export async function POST(req) {
  const { filename, data, text, label, json: exported } = await body(req);
  try {
    const { importResume } = await import('@/backend/lib/resume-import');
    const buffer = data ? Buffer.from(String(data), 'base64') : undefined;
    const out = await importResume({ filename, buffer, text, label, json: exported });
    return json(out, { status: 201 });
  } catch (e) {
    return json({ error: e.message }, { status: 400 });
  }
}

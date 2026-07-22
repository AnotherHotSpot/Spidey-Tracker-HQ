import { getNews } from '@/backend/lib/news';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/news — cached world-news headlines for the Today view.
// Serving is cache-first; see backend/lib/news.js for the refresh model.
export async function GET() {
  return json(await getNews());
}

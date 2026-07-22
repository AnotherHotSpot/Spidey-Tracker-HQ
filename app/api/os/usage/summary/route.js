// Usage/activity dashboard (no money: runs on the Claude subscription).
import { db } from '@/backend/os/db';
import { billingMode } from '@/backend/os/llm/client';
import { jsonControlPlane, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const days = Math.min(Number(q(req).days) || 30, 365);
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

  const totals = db.prepare(
    `SELECT COUNT(*) calls,
            COALESCE(SUM(input_tokens),0) input_tokens,
            COALESCE(SUM(output_tokens),0) output_tokens,
            COALESCE(SUM(cache_creation_tokens),0) cache_write,
            COALESCE(SUM(cache_read_tokens),0) cache_read
       FROM os_llm_calls WHERE substr(ts,1,10) >= ?`
  ).get(since);
  const promptTokens = totals.input_tokens + totals.cache_read + totals.cache_write;
  totals.cache_hit_rate = promptTokens ? totals.cache_read / promptTokens : 0;

  const byPurpose = db.prepare(
    `SELECT purpose, COUNT(*) calls,
            COALESCE(SUM(input_tokens+output_tokens+cache_read_tokens+cache_creation_tokens),0) tokens
       FROM os_llm_calls WHERE substr(ts,1,10) >= ? GROUP BY purpose ORDER BY tokens DESC`
  ).all(since);

  const daily = db.prepare(
    `SELECT substr(ts,1,10) date, COUNT(*) calls,
            COALESCE(SUM(input_tokens+output_tokens+cache_read_tokens+cache_creation_tokens),0) tokens
       FROM os_llm_calls WHERE substr(ts,1,10) >= ? GROUP BY date ORDER BY date`
  ).all(since);

  const lat = db.prepare(
    `SELECT latency_ms FROM os_llm_calls
      WHERE substr(ts,1,10) >= ? AND latency_ms IS NOT NULL ORDER BY latency_ms`
  ).all(since).map((r) => r.latency_ms);
  const pct = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null);

  const sessions = db.prepare(
    `SELECT session_id, COUNT(*) calls,
            COALESCE(SUM(input_tokens+output_tokens+cache_read_tokens+cache_creation_tokens),0) tokens,
            MIN(ts) started
       FROM os_llm_calls
      WHERE substr(ts,1,10) >= ? AND session_id IS NOT NULL
      GROUP BY session_id ORDER BY tokens DESC LIMIT 10`
  ).all(since);

  return jsonControlPlane({
    since, days, totals, by_purpose: byPurpose, daily,
    latency: { p50: pct(0.5), p95: pct(0.95), n: lat.length },
    sessions,
    billing: billingMode(),
  });
}

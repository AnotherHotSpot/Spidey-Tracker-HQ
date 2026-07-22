// Plain usage stats over the os_llm_calls ledger. HQ/OS runs on the user's
// Claude subscription — there is NO per-call billing and NO spend cap. This
// module reports activity (calls, tokens, cache efficiency, latency), never
// money and never a gate. (Replaces the old llm/budget.js spend-cap module.)
import { db } from '../db.js';
import { dateStr } from '../../lib/dates.js';

export function usageToday() {
  const r = db.prepare(
    `SELECT COUNT(*) calls,
            COALESCE(SUM(input_tokens+output_tokens+cache_read_tokens+cache_creation_tokens),0) tokens
       FROM os_llm_calls WHERE substr(ts,1,10) = ?`
  ).get(dateStr());
  return { calls: r.calls, tokens: r.tokens };
}

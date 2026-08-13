// HQ/OS background jobs. Phase 2: nightly org-level usage reconciliation —
// gated on ANTHROPIC_ADMIN_KEY; when the key is absent (the normal case,
// especially under subscription billing) the job is skipped entirely, no
// warnings. This file talks to the Anthropic ADMIN API (usage/cost reports),
// which is a reporting surface, not the Messages path — model conversations
// still flow exclusively through llm/client.js.
import cron from 'node-cron';
import { db } from './db.js';
import { emit } from './events.js';
import { addNotification } from '../lib/notify.js';
import { dateStr, addDays } from '../lib/dates.js';

const ADMIN_BASE = 'https://api.anthropic.com/v1/organizations';

async function pullReport(kind, day, adminKey) {
  const endpoint = kind === 'usage' ? 'usage_report/messages' : 'cost_report';
  const url = `${ADMIN_BASE}/${endpoint}?starting_at=${day}T00:00:00Z&ending_at=${addDays(day, 1)}T00:00:00Z`;
  const res = await fetch(url, {
    headers: { 'x-api-key': adminKey, 'anthropic-version': '2023-06-01' },
  });
  if (!res.ok) throw new Error(`${endpoint} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// Best-effort: sum any *_cost_usd / amount-ish numbers in the report payload.
function reportTotalUsd(payload) {
  let total = 0;
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (typeof v === 'number' && /cost|amount/i.test(k)) total += v;
        else walk(v);
      }
    }
  };
  walk(payload);
  return total;
}

export async function reconcileUsage(day = addDays(dateStr(), -1)) {
  const adminKey = process.env.ANTHROPIC_ADMIN_KEY;
  if (!adminKey) return null; // gated — skip silently by design

  for (const kind of ['usage', 'cost']) {
    try {
      const payload = await pullReport(kind, day, adminKey);
      db.prepare(
        `INSERT INTO os_usage_reports (report_date, kind, payload_json) VALUES (?,?,?)
         ON CONFLICT(report_date, kind) DO UPDATE SET payload_json = excluded.payload_json,
           ts = strftime('%Y-%m-%d %H:%M:%S','now','localtime')`
      ).run(day, kind, JSON.stringify(payload));

      if (kind === 'cost') {
        const orgUsd = reportTotalUsd(payload);
        const localUsd = db
          .prepare(
            `SELECT COALESCE(SUM(estimated_cost_usd),0) c FROM os_llm_calls WHERE substr(ts,1,10) = ?`
          )
          .get(day).c;
        const drift = orgUsd - localUsd;
        emit({
          source: 'system', kind: 'budget.reconciled', actor: 'scheduler',
          payload: { day, org_usd: orgUsd, local_usd: localUsd, drift_usd: drift },
        });
        // Drift is the interesting signal — surface it when it's real money.
        if (Math.abs(drift) > Math.max(0.5, localUsd * 0.1)) {
          addNotification({
            kind: 'budget',
            title: 'LLM ledger drift detected',
            body: `${day}: org reports $${orgUsd.toFixed(2)}, local ledger $${localUsd.toFixed(2)} (Δ $${drift.toFixed(2)}).`,
            desktop: false,
          });
        }
      }
    } catch (e) {
      console.warn(`[os/jobs] reconcile ${kind} failed:`, e.message);
    }
  }
  return true;
}

export function startOsJobs() {
  // Nightly brain distillation (learns from the day's events).
  import('./config.js').then(({ getOsConfig }) => {
    const os = getOsConfig();
    const cfg = os.brain;
    // Distillation is a model call — nothing to schedule in lite mode.
    if (os.agent.enabled === false) return;
    if (!cfg.enabled) return;
    cron.schedule(cfg.nightly, async () => {
      try {
        const { distill } = await import('./brain/distill.js');
        const r = await distill({ trigger: 'nightly' });
        console.log(`  [os/brain] nightly distillation: ${JSON.stringify(r)}`);
      } catch (e) {
        console.warn('[os/brain] nightly distillation failed:', e.message);
      }
    });
    console.log(`  [os/brain] nightly distillation scheduled (${cfg.nightly})`);
  }).catch(() => {});

  if (!process.env.ANTHROPIC_ADMIN_KEY) return; // usage reconciliation gated on the key
  cron.schedule('17 3 * * *', () => reconcileUsage());
  console.log('  [os] nightly usage reconciliation scheduled (admin key present)');
}

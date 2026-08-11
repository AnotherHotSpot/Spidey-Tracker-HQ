// Internships — the Summer 2027 cybersecurity application board.
//
// The 25 targets researched on 2026-07-19 (tier list artifact: company-quality
// tier + personal-fit tier, pay verified against postings/levels.fyi/Glassdoor
// where available, "est." where inferred from adjacent roles). The table seeds
// itself on first read so a fresh DB — including the scratch DBs the test
// suite boots — always shows the full board. Checking a row off is the only
// mutation; unchecking is allowed because misclicks happen.
import { db } from '../db.js';
import { emit } from '../os/events.js';

// tier = company quality (S elite pay/name · A big-tech security · B finance
// cyber & vendors). fit = how directly your résumé maps onto the loop.
const SEED = [
  ['Citadel / Citadel Securities', 'Information Security Intern', 'https://www.citadel.com/careers/students/', 'S', 'C', '$100–132/hr', 'Open now', 'NYC · Chicago · Miami'],
  ['Hudson River Trading', 'Systems / Security-adjacent Intern', 'https://www.hudsonrivertrading.com/careers/', 'S', 'C', '$150–175/hr', 'Opens Aug 2026', 'NYC'],
  ['Netflix', 'Security Intern (AppSec / Infra)', 'https://jobs.netflix.com/', 'S', 'B', '$60–110/hr', 'Opens Aug–Oct 2026', 'Los Gatos / LA'],
  ['Amazon', 'Security Engineer Intern', 'https://amazon.jobs/content/en/career-programs/student-programs', 'S', 'S', '$60–102/hr', 'Opens Sep–Oct 2026', 'Seattle · Austin · NYC · Arlington'],
  ['Datadog', 'Security Engineering / Research Intern', 'https://careers.datadoghq.com/early-career/', 'S', 'B', '$56–82/hr', 'Opens Aug–Sep 2026', 'NYC'],
  ['Palantir', 'Information Security Engineer Intern', 'https://www.palantir.com/careers/students-and-early-talent/', 'S', 'B', '~$60/hr ($10.5k/mo)', 'Opens Aug–Sep 2026', 'NYC · DC · Palo Alto'],
  ['Stripe', 'Security Engineer Intern', 'https://stripe.com/jobs/university', 'S', 'B', '~$62/hr', 'Opens early Aug 2026', 'SF · Seattle · NYC'],
  ['Roblox', 'Security Engineer Intern', 'https://careers.roblox.com/', 'S', 'B', '$60–64/hr', 'Opens Aug–Sep 2026', 'San Mateo, CA'],
  ['Microsoft', 'Security Analyst / Research / Ops Intern', 'https://careers.microsoft.com/v2/global/en/students', 'A', 'A', 'up to ~$67/hr', 'Opens Sep 2026', 'Redmond, WA'],
  ['Google', 'Information Security Engineer Intern', 'https://www.google.com/about/careers/applications/internships', 'A', 'B', 'est. $50–60/hr', 'Opens Aug–Nov 2026', 'Sunnyvale · NYC'],
  ['Meta', 'Security Engineer Intern (ProdSec / D&R)', 'https://www.metacareers.com/careerprograms/students/', 'A', 'A', '$7.3k–11.3k/mo', 'Opens Aug–Sep 2026', 'Menlo Park · Bellevue'],
  ['Apple', 'Information Security Intern', 'https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN', 'A', 'B', '$38–68/hr', 'Opens Sep–Nov 2026', 'Cupertino · Austin'],
  ['NVIDIA', 'Security Intern (Product / Offensive)', 'https://www.nvidia.com/en-us/about-nvidia/careers/university-recruiting/', 'A', 'B', 'est. $50–75/hr', 'Opens Aug–Oct 2026', 'Santa Clara · Austin'],
  ['Tesla', 'Offensive Security / Red Team Intern', 'https://www.tesla.com/careers/internships', 'A', 'S', 'est. $45–55/hr', 'Summer + Fall postings', 'Austin · Palo Alto'],
  ['SpaceX', 'Information Security Intern', 'https://www.spacex.com/careers/?department=Information+Security', 'A', 'B', 'est. $35–62/hr', 'Rolling from late Aug 2026', 'Hawthorne · Starbase'],
  ['Coinbase', 'Security Engineer Intern', 'https://www.coinbase.com/careers/internships', 'A', 'A', '~$60/hr', 'Rolling Sep–Oct 2026', 'Remote (US)'],
  ['Salesforce', 'Futureforce Security Intern', 'https://www.salesforce.com/company/careers/university/internships/', 'A', 'B', '$43–52/hr', '2027 postings live', 'SF · Bellevue · Indianapolis'],
  ['Cloudflare', 'Security Engineering Intern', 'https://www.cloudflare.com/careers/early-talent/', 'A', 'B', '$45–55/hr', 'Opens Sep–Oct 2026', 'Austin · SF'],
  ['Capital One', 'Cyber Security Internship Program', 'https://www.capitalonecareers.com/internship-programs', 'B', 'S', '$59–65/hr', 'Apps Dec 2026 – Feb 2027', 'McLean, VA · Plano, TX'],
  ['Goldman Sachs', 'Engineering Summer Analyst — Cybersecurity', 'https://www.goldmansachs.com/careers/students/programs-and-internships', 'B', 'A', 'est. $50–60/hr', 'Opens Jul–Aug 2026', 'NYC · Dallas'],
  ['JPMorgan Chase', 'Cybersecurity & Tech Controls Summer Analyst', 'https://careers.jpmorgan.com/us/en/students/programs', 'B', 'A', 'est. $47–55/hr', 'Opens Aug 2026 · rolling', 'NYC · Columbus · Plano'],
  ['Bank of America', 'Global Tech Summer Analyst — Cybersecurity', 'https://careers.bankofamerica.com/en-us/students', 'B', 'S', 'est. ~$50/hr', 'OPEN NOW', 'Multiple US cities'],
  ['Bloomberg', 'Security Engineering Intern (CTO Office)', 'https://www.bloomberg.com/careers/', 'B', 'A', 'est. $55–70/hr', 'Opens Aug–Sep 2026', 'NYC'],
  ['Palo Alto Networks', 'Unit 42 / Security Engineering Intern', 'https://jobs.paloaltonetworks.com/en/early-in-career', 'B', 'A', 'est. $40–55/hr', 'Rolling from fall 2026', 'Santa Clara · Remote'],
  ['CrowdStrike', 'Red Team / Threat Intel Intern', 'https://www.crowdstrike.com/en-us/careers/university-interns/', 'B', 'S', '~$43/hr (below bar)', 'Rolling from fall 2026', 'Remote (US)'],
];

function ensureSeeded() {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM internships').get();
  if (n > 0) return;
  const ins = db.prepare(
    'INSERT INTO internships (company, role, url, tier, fit, pay, window, location, sort_order) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  db.exec('BEGIN');
  try {
    SEED.forEach((row, i) => ins.run(...row, i));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** The whole board plus the two numbers the page header needs. */
export function listInternships() {
  ensureSeeded();
  const rows = db
    .prepare('SELECT * FROM internships ORDER BY sort_order, id')
    .all()
    .map((r) => ({ ...r, applied: !!r.applied }));
  return { internships: rows, total: rows.length, appliedCount: rows.filter((r) => r.applied).length };
}

/** Check an application off (or back on — misclicks happen). */
export function setApplied(id, applied) {
  ensureSeeded();
  const row = db.prepare('SELECT * FROM internships WHERE id = ?').get(id);
  if (!row) return null;
  db.prepare(
    "UPDATE internships SET applied = ?, applied_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id = ?"
  ).run(applied ? 1 : 0, applied ? 1 : 0, id);
  if (applied && !row.applied) {
    emit({
      source: 'internships',
      kind: 'internship.applied',
      ref: { type: 'internship', id: row.id },
      payload: { company: row.company, role: row.role },
    });
  }
  return listInternships();
}

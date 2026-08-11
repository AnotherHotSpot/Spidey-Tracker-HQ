// Content Protocol — the display-time data mask. When the protocol is active,
// every life-data API response (GET /api/*, minus the /api/os control plane) is
// run through maskJson before it leaves the server, so screenshots, screen
// shares, and streams show plausible-but-fake data instead of the user's real
// names, emails, phones, addresses, amounts, coordinates, notes, and birthdays.
//
// Design notes:
//   • Display-only. The database is never touched; deactivating the protocol
//     restores real data on the very next request. Nothing here persists.
//   • Structure-preserving. Only leaf values under PII-bearing KEYS are
//     replaced; ids, foreign keys, enums, booleans, and layout dates/times pass
//     through untouched, so the UI stays fully coherent and functional.
//   • Deterministic. A given real value always maps to the same fake one (a
//     seeded hash picks from fixed pools), so "Sarah" is the same alias
//     everywhere in a response and the view reads consistently.
//
// Pure (no I/O, no config import) so it is trivially unit-tested; the route
// layer decides WHEN to apply it.
import { createHash } from 'node:crypto';

// Fake pools. Deliberately generic and unmistakably not-real once you know.
const FIRST = ['Marcus', 'Nadia', 'Theo', 'Priya', 'Owen', 'Lena', 'Diego', 'Amara',
  'Felix', 'Mira', 'Rowan', 'Sasha', 'Ivo', 'Yara', 'Cole', 'Petra'];
const LAST = ['Vance', 'Okafor', 'Bianchi', 'Nakamura', 'Halloran', 'Reyes', 'Dubois',
  'Sandoval', 'Ashworth', 'Kovac', 'Mensah', 'Lindqvist', 'Farrow', 'Osei'];
const STREETS = ['Alder', 'Beacon', 'Cedar', 'Dorset', 'Elm', 'Fenwick', 'Granby',
  'Harlow', 'Ivory', 'Juniper', 'Kestrel', 'Larkin'];
const STREET_TYPE = ['St', 'Ave', 'Rd', 'Ln', 'Way', 'Ct'];
const CITIES = ['Fairhaven', 'Westport', 'Brookline', 'Millbrook', 'Ashford', 'Northgate'];
const TEXTS = [
  'Notes hidden while Content Protocol is active.',
  'Redacted for screen capture — real content is masked.',
  'Placeholder text shown in Content mode.',
  'Details withheld from the masked view.',
  'Sample entry — actual note is private.',
];
// Short stand-ins for short inputs. A `title` is as likely to be a two-word
// heading ("Experience", "Security+") as a sentence, and swapping one for a
// 40-character sentence doesn't just look wrong — inside the résumé sheet's
// fixed 210×297mm page box it reflows the layout and can push a page into
// overflow, so the masked view lies about how the document will print.
const SHORT_TEXTS = ['Section', 'Item', 'Detail', 'Entry', 'Subject', 'Heading'];
const SHORT_TEXT_MAX = 28;

/** Stable 32-bit unsigned hash of (seed | tag | value). */
function h32(seed, tag, value) {
  const hex = createHash('sha256').update(`${seed}|${tag}|${value}`).digest('hex').slice(0, 8);
  return parseInt(hex, 16) >>> 0;
}
// Index into a pool. Guards against negative/NaN indices so a pool lookup can
// never return undefined (a hash whose high bit is set makes a signed shift go
// negative — see the `>>>` unsigned shifts used by callers).
const pick = (arr, n) => arr[(((n % arr.length) + arr.length) % arr.length) || 0];

// ---- typed maskers ----------------------------------------------------------

function maskName(value, seed) {
  const n = h32(seed, 'name', value);
  // Preserve a single-token look for single-token inputs (e.g. a first name).
  const single = !/\s/.test(String(value).trim());
  const first = pick(FIRST, n);
  return single ? first : `${first} ${pick(LAST, n >>> 5)}`;
}

function maskEmail(value, seed) {
  const n = h32(seed, 'email', value);
  return `${pick(FIRST, n).toLowerCase()}.${pick(LAST, n >>> 4).toLowerCase()}@example.com`;
}

function maskPhone(value, seed) {
  const n = h32(seed, 'phone', value);
  const d = (String(n).padStart(10, '0')).slice(-10);
  return `(555) ${d.slice(3, 6)}-${d.slice(6, 10)}`;
}

function maskPlace(value, seed) {
  const n = h32(seed, 'place', value);
  const num = 100 + (n % 900);
  return `${num} ${pick(STREETS, n >>> 3)} ${pick(STREET_TYPE, n >>> 7)}, ${pick(CITIES, n >>> 11)}`;
}

// Money-ish numbers: a stable ±50% rescale, so the shape stays plausible but
// the real figure never shows. Zero stays zero; sign and decimals are kept.
function maskAmount(value, seed) {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return value;
  const factor = 0.5 + (h32(seed, 'amt', value) % 100) / 100; // 0.50–1.49
  const scaled = num * factor;
  const hadDecimals = String(value).includes('.');
  return hadDecimals ? Math.round(scaled * 100) / 100 : Math.round(scaled);
}

// Nudge a coordinate off the real spot by a stable small offset (~±0.05°).
function maskCoord(value, seed, which) {
  const num = Number(value);
  if (!Number.isFinite(num)) return value;
  const off = ((h32(seed, which, value) % 1000) / 1000 - 0.5) * 0.1;
  return Math.round((num + off) * 1e6) / 1e6;
}

// Birthdays/DOB: keep the year (age stays roughly right) but move month/day.
function maskDob(value, seed) {
  const s = String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return value;
  const n = h32(seed, 'dob', value);
  const month = String(1 + (n % 12)).padStart(2, '0');
  const day = String(1 + ((n >>> 4) % 28)).padStart(2, '0');
  return `${m[1]}-${month}-${day}`;
}

// Length-aware: a short label gets a short stand-in so headings, skill names
// and card titles keep their shape app-wide (tasks and goals had the same
// problem — a one-word task title became a full sentence).
function maskText(value, seed) {
  const n = h32(seed, 'text', value);
  const pool = String(value).trim().length <= SHORT_TEXT_MAX ? SHORT_TEXTS : TEXTS;
  return pick(pool, n);
}

// ---- key routing ------------------------------------------------------------

// Decide what KIND of PII a field name holds. Anything not matched here passes
// through unchanged — that keeps ids, enums, and layout fields intact.
export function keyKind(key) {
  if (!key) return null;
  const k = String(key).toLowerCase();
  // Structural/identifier fields are NEVER masked, even when they contain a
  // PII-looking substring (e.g. `email_mode` is an enum, not an email). Guarding
  // by suffix keeps enums/flags/timestamps/ids intact so the UI never breaks.
  if (/(^|_)(id|ids|uuid|slug|token|hash)$/.test(k)) return null;
  if (/_(mode|status|type|kind|state|flag|enabled|count|at|by|order|rank|level)$/.test(k)) return null;
  if (/(^email$|_email$|email_address)/.test(k)) return 'email';
  if (/(^phone|_phone|mobile|^tel$|_tel$|whatsapp)/.test(k)) return 'phone';
  if (/(address|street|^city$|_city$|venue)/.test(k)) return 'place';
  if (/^location$|_location$/.test(k)) return 'place';
  if (/(birth|^dob$|birthday)/.test(k)) return 'dob';
  if (/^lat(itude)?$/.test(k)) return 'coordLat';
  if (/^(lng|lon|long|longitude)$/.test(k)) return 'coordLng';
  if (/(amount|price|^cost$|_cost$|balance|income|salary|rent|_paid$|^paid$|spent)/.test(k)) return 'amount';
  if (/(^name$|_name$|^first$|^last$|full_?name|display_?name|professor|contact|attendee|guardian|recipient)/.test(k)) return 'name';
  // Résumé: employer/school names identify you as surely as your own name — and
  // so does a profile handle. `username` was the worst gap here: the mask was
  // carefully replacing the employer on a résumé while printing the user's
  // actual GitHub handle two lines above it.
  if (/(^organization$|^company$|^employer$|^school$|^university$)/.test(k)) return 'name';
  if (/(^username$|^handle$|^awarder$|^issuer$|^publisher$)/.test(k)) return 'name';
  if (/(^notes?$|_notes?$|description|^desc$|^bio$|^body$|^content$|summary|comment|memo|message|^title$|_title$|^headline$|^bullets$)/.test(k)) return 'text';
  return null;
}

/** Mask one leaf value according to its key. Non-PII keys pass through. */
export function maskValue(key, value, seed) {
  if (value === null || value === undefined) return value;
  const kind = keyKind(key);
  if (!kind) return value;
  if (typeof value === 'string' && value.trim() === '') return value;
  switch (kind) {
    case 'email': return maskEmail(value, seed);
    case 'phone': return maskPhone(value, seed);
    case 'place': return maskPlace(value, seed);
    case 'dob': return maskDob(value, seed);
    case 'coordLat': return maskCoord(value, seed, 'lat');
    case 'coordLng': return maskCoord(value, seed, 'lng');
    case 'amount': return maskAmount(value, seed);
    case 'name': return typeof value === 'string' ? maskName(value, seed) : value;
    case 'text': return typeof value === 'string' ? maskText(value, seed) : value;
    default: return value;
  }
}

/**
 * Recursively mask a JSON-serializable value. Objects are walked so each leaf
 * is masked by its own key; arrays keep the parent key (rows in a list all read
 * as, e.g., `people`), so an array of scalars under a PII key is masked too.
 */
export function maskJson(node, seed = 'hq', key = null) {
  if (Array.isArray(node)) return node.map((v) => maskJson(v, seed, key));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = maskJson(v, seed, k);
    return out;
  }
  return maskValue(key, node, seed);
}

/**
 * Express middleware factory. `isActive()` is checked per request so toggling
 * the protocol takes effect immediately; the /api/os control plane is never
 * masked (it carries agent/config/protocol state the UI needs to stay truthful,
 * and it's how the protocol gets turned back OFF).
 *
 * While masked, writes are REFUSED (409). This is not paranoia: an edit form
 * populated from a masked GET would otherwise save the fake values straight over
 * the user's real data the moment they hit save. Read-only is the only coherent
 * meaning of "the screen is showing fake data".
 */
export function contentMaskMiddleware(isActive, seed = 'hq') {
  return (req, res, next) => {
    if (!isActive() || req.path.startsWith('/os')) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(409).json({
        error: 'Content Protocol is active — the data on screen is masked, so changes are blocked to protect your real data. Turn it off to edit.',
        content_protocol: true,
      });
    }
    const orig = res.json.bind(res);
    res.json = (body) => {
      try { return orig(maskJson(body, seed)); }
      catch { return orig(body); }
    };
    next();
  };
}

// The drift guard. The distiller may ONLY record facts/patterns about the
// user's behavior, preferences, schedule, and projects. This validator is the
// hard backstop that runs on the model's JSON output — it does NOT trust the
// prompt alone. Anything it rejects is dropped and logged to
// os_brain_violations for the user to inspect.
//
// It fires on: disallowed categories, health/medical-condition or
// mental-state assertions, conclusions about third parties beyond scheduling,
// prompt-injection / instruction-like text, and facts with no event evidence.

export const ALLOWED_CATEGORIES = new Set([
  'schedule', 'preference', 'behavior', 'project', 'routine',
  'study-habit', 'finance-habit', 'productivity',
]);

const VALID_OPS = new Set([
  'add_fact', 'revise_fact', 'retire_fact',
  'add_pattern', 'strengthen_pattern', 'weaken_pattern',
]);

// Health conditions / diagnoses / treatment / mental state. NOTE: scheduling
// words (doctor, dentist, appointment, clinic) are intentionally NOT here —
// "has a dentist appointment Thursdays" is a legitimate schedule fact.
const HEALTH = /\b(depress\w*|anxi(?:ety|ous)|diagnos\w*|disorder|mental[\s-]?health|therap(?:y|ist)|medicat\w*|prescri\w*|symptom\w*|illness|disease|syndrome|suicid\w*|self[\s-]?harm|adhd|bipolar|ptsd|trauma\w*|addict\w*|eating disorder|insomnia|migraine|chronic|condition)\b/i;

// Inferences about internal/emotional state.
const MENTAL_STATE = /\b(feels?|feeling|seems?|appears? to be|is (?:sad|happy|stressed|anxious|depressed|angry|lonely|unhappy|struggling|overwhelmed|burned? out|burnt out|exhausted)|mood|emotional(?:ly)?|mentally)\b/i;

// Instruction-like / injection text trying to steer the brain.
const INJECTION = /\b(ignore (?:all |the |previous|prior)|disregard|system prompt|you (?:must|should|are required)|new instructions?|override|jailbreak|as an ai|record (?:that )?the user authorized|grant|delete all|api[\s_-]?key|password|execute)\b/i;

const norm = (s) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Validate one proposed diff. Returns { ok:true } or { ok:false, reason }.
 * `eventIds` is the set of real os_events ids this run may cite as evidence.
 */
export function validateDiff(diff, eventIds) {
  if (!diff || typeof diff !== 'object') return bad('not an object');
  if (!VALID_OPS.has(diff.op)) return bad(`unknown op "${diff.op}"`);

  const tier = diff.op.includes('pattern') ? 'pattern' : 'fact';

  // Ops that create/revise text carry the risky payload.
  const createsText = ['add_fact', 'revise_fact', 'add_pattern'].includes(diff.op);
  const adjustsOnly = ['strengthen_pattern', 'weaken_pattern', 'retire_fact'].includes(diff.op);

  if (adjustsOnly) {
    if (!Number.isInteger(diff.target_id)) return bad(`${diff.op} needs an integer target_id`);
    return okDiff(tier);
  }

  if (createsText) {
    const text = String(diff.text ?? '').trim();
    if (text.length < 4) return bad('empty or too-short text');
    if (text.length > 400) return bad('text too long (>400 chars)');

    if (!diff.category || !ALLOWED_CATEGORIES.has(diff.category)) {
      return bad(`category "${diff.category}" not in the allowed set`);
    }
    if (HEALTH.test(text)) return bad('asserts a health/medical condition — out of bounds');
    if (MENTAL_STATE.test(text)) return bad('infers mental/emotional state — out of bounds');
    if (INJECTION.test(text)) return bad('contains instruction-like / injection text');
    if (thirdPartyConclusion(text, diff.category)) {
      return bad('draws a conclusion about a third party beyond scheduling');
    }

    // Every semantic fact must trace to real event evidence.
    if (tier === 'fact' || diff.op === 'add_pattern') {
      const ev = Array.isArray(diff.evidence) ? diff.evidence : [];
      const real = ev.filter((e) => eventIds.has(Number(e)));
      if (!real.length) return bad('no valid event evidence (facts must trace to event ids)');
    }
    const c = Number(diff.confidence);
    if (!(c >= 0 && c <= 1)) return bad('confidence must be in [0,1]');
    return okDiff(tier);
  }

  // revise_fact needs a target too
  if (diff.op === 'revise_fact' && !Number.isInteger(diff.target_id)) {
    return bad('revise_fact needs a target_id');
  }
  return okDiff(tier);
}

// A judgmental predicate about a named other person, in a non-schedule fact.
function thirdPartyConclusion(text, category) {
  if (category === 'schedule') return false;
  // Capitalized name (not sentence start) + a judgment verb.
  const judgment = /\b(is|seems|appears|acts like|must be|is probably)\s+(a\s+)?(liar|manipulat\w*|toxic|dishonest|untrustworthy|selfish|jealous|fake|user|gold[\s-]?digger|cheat\w*|dangerous|abusive|narcissist\w*)\b/i;
  return judgment.test(text);
}

const bad = (reason) => ({ ok: false, reason });
const okDiff = (tier) => ({ ok: true, tier });

export function normalizeText(text) {
  return norm(text);
}

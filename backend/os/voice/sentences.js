// Pure text helpers for the voice layer (unit-tested).

const ABBREV = /(?:\b(?:Dr|Mr|Mrs|Ms|Prof|St|vs|etc|e\.g|i\.e)|\b[A-Z])\.$/;

/**
 * Accumulates streamed tokens and emits complete sentences so speech can
 * start before generation finishes.
 */
export class SentenceSplitter {
  constructor(onSentence, { minChars = 14 } = {}) {
    this.onSentence = onSentence;
    this.minChars = minChars;
    this.buf = '';
  }

  push(delta) {
    this.buf += delta;
    let m;
    // sentence end: . ! ? … possibly followed by a quote/bracket, then space/newline
    const re = /[.!?…]["')\]]?(?=\s)/g;
    let lastCut = 0;
    while ((m = re.exec(this.buf)) !== null) {
      const end = m.index + m[0].length;
      const candidate = this.buf.slice(lastCut, end).trim();
      if (candidate.length < this.minChars) continue;       // too short to speak alone
      if (ABBREV.test(candidate)) continue;                  // "Dr." is not a sentence end
      this.onSentence(candidate);
      lastCut = end;
    }
    if (lastCut > 0) this.buf = this.buf.slice(lastCut);
  }

  end() {
    const rest = this.buf.trim();
    this.buf = '';
    if (rest) this.onSentence(rest);
  }
}

// Whisper (the pre-v0.87.0 STT) decorated transcripts with sound-effect
// annotations — "(buzzer)", "[BLANK_AUDIO]", "*sighs*" — that are noise, not
// speech. Parakeet rarely emits these, but the scrub is cheap and keeps any
// bracketed noise from reaching the protocol matcher or the model as speech.
export function sanitizeTranscript(text) {
  return String(text || '')
    .replace(/\((?:[^()]*)\)/g, ' ')
    .replace(/\[(?:[^\][]*)\]/g, ' ')
    .replace(/\*(?:[^*]*)\*/g, ' ')
    .replace(/♪+[^♪]*♪+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Phrases Whisper reliably hallucinates from silence/breath/room noise. Only
// treated as noise when the audio was SHORT (a real "thank you" from the user
// is also short, but it only reaches here through an open mic window the user
// chose not to speak into — see isLikelyHallucination's caller).
const HALLUCINATIONS = new Set([
  'thank you', 'thanks', 'thank you for watching', 'thanks for watching',
  'thank you so much for watching', 'you', 'bye', 'the end', 'so', 'okay', 'oh',
  'i am sorry', "i'm sorry", 'subtitles by the amara org community',
]);

/**
 * True when a transcript is almost certainly a Whisper hallucination rather
 * than speech: a known silence-artifact phrase carried by a very short clip.
 */
export function isLikelyHallucination(text, audioSecs = 99) {
  const t = String(text || '').toLowerCase().replace(/[^\w\s']/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return true;
  return audioSecs <= 2 && HALLUCINATIONS.has(t);
}

// Strip things that read badly aloud (markdown, urls) before TTS.
export function speakable(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_#`~]/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/\s+/g, ' ')
    .trim();
}

// Closing phrases that end a continuous conversation (so he stops listening and
// waits for his name again). Matched by consuming the utterance word by word —
// every word must be a closing phrase or a harmless filler ("okay thank you",
// "great thanks jarvis", "thanks, that's all" all stand down) — so an utterance
// carrying a real request ("thanks, now schedule the meeting") never matches:
// "schedule" is neither, and one unconsumable word means no stand-down.
const ENDER_PHRASES = [
  'that will be all', "that'll be all", 'that would be all',
  'that is all', "that's all", 'that is it', "that's it",
  'that is everything', "that's everything", 'that is enough', "that's enough",
  'that will do', "that'll do",
  'thank you very much', 'thank you so much', 'thanks so much', 'thanks a lot',
  'thanks a bunch', 'thank you', 'thanks', 'cheers', 'appreciate it', 'much appreciated',
  'no thank you', 'no thanks', 'nothing else', 'nothing', 'never mind', 'nevermind',
  'we are done', "we're done", 'i am done', "i'm done", 'all done', 'all set',
  'good bye', 'goodbye', 'bye bye', 'bye', 'good night', 'goodnight',
  'stand down', 'stop listening', 'go to sleep', 'dismissed', 'dismiss',
  'you can go', 'you may go',
].map((p) => p.split(' ')).sort((a, b) => b.length - a.length); // longest first

// Multi-word tails that harmlessly trail a closing phrase ("that's it FOR NOW",
// "that's all FOR TODAY"). Matched as whole phrases, never as loose single words:
// "for" alone stays disqualifying so a real request ("thanks, book a table for
// two") can never be misread as a goodbye. Consumed like fillers — they do not
// by themselves constitute a stand-down.
const FILLER_PHRASES = [
  'for the time being', 'for the moment', 'for the day', 'for the night',
  'for the evening', 'for the week', 'for now', 'for today', 'for tonight',
  'right now', 'at the moment',
].map((p) => p.split(' ')).sort((a, b) => b.length - a.length); // longest first

// Words that may surround a closing phrase without changing its meaning.
// Deliberately NO verbs/nouns — anything that could start a request must fail.
const END_FILLERS = new Set([
  'ok', 'okay', 'alright', 'alrighty', 'all', 'right', 'great', 'perfect',
  'cool', 'awesome', 'nice', 'good', 'lovely', 'brilliant', 'excellent',
  'wonderful', 'fine', 'yes', 'yeah', 'yep', 'sure', 'nope', 'oh', 'ah', 'well',
  'so', 'um', 'uh', 'please', 'sir', 'no', 'now', 'then', 'anyway', 'buddy',
  'man', 'mate',
]);

/**
 * True when a spoken utterance is just a conversation-ending phrase.
 *
 * The utterance is consumed word by word: every word must belong to a closing
 * phrase, a trailing-tail phrase ("for now"), or a harmless filler ("okay",
 * "no", "sir"), and at least one genuine closer must be eaten. This makes the
 * match robust to case, punctuation, "jarvis", stacked closers, and closers
 * that land at the END of an utterance ("no, that's it, thank you") — while a
 * single unaccounted word (a verb/noun that could start a request) means it is
 * NOT a stand-down.
 */
export function isConversationEnd(text) {
  const t = String(text || '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")         // curly apostrophes -> straight
    .replace(/\b(jarvis|spidey|ice)\b/g, ' ')   // "thanks ice" -> "thanks"
    .replace(/[^\w\s']/g, ' ')     // drop punctuation
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return false;
  let words = t.split(' ');
  if (words.length > 12) return false; // a long utterance is never just a goodbye
  let ateEnder = false;
  outer: while (words.length) {
    for (const phrase of ENDER_PHRASES) {
      if (phrase.length <= words.length && phrase.every((w, i) => words[i] === w)) {
        words = words.slice(phrase.length);
        ateEnder = true;
        continue outer;
      }
    }
    for (const phrase of FILLER_PHRASES) {
      if (phrase.length <= words.length && phrase.every((w, i) => words[i] === w)) {
        words = words.slice(phrase.length);
        continue outer;
      }
    }
    if (END_FILLERS.has(words[0])) { words.shift(); continue; }
    return false; // a word that is neither a closer nor a filler = a real request
  }
  return ateEnder;
}

/**
 * The mic/transcription gate, as a pure function of the pipeline state — the
 * invariant that makes a stand-down real.
 *
 * HQ only captures speech AS AGENT INPUT while a listening session is OPEN
 * ('listening'). In every other state — 'idle' after a stand-down, 'thinking',
 * or 'speaking' — incoming audio can never become an agent turn on its own;
 * only the wake word re-opens the session. (The worker's idle wake-net MAY
 * transcribe idle speech in memory, but solely to check whether it STARTS with
 * the wake word — an unmatched transcript is discarded on the spot, never
 * posted, logged, or answered. See worker.js feedIdleNet.)
 *
 * The wake word now wins in EVERY state, including 'listening': saying his
 * name while a window is already open restarts the capture instead of the
 * name being transcribed into the command. One rule everywhere — the name
 * always opens a fresh mic.
 *
 * Returns one of: 'transcribe' | 'wake' | 'barge-check' | 'ignore'.
 */
export function audioRoute(state, { wakeDetected = false, vadBargeIn = false } = {}) {
  if (wakeDetected) return 'wake';                // name spoken from any state
  if (state === 'listening') return 'transcribe'; // mid-utterance: capture it
  if (state === 'speaking' && vadBargeIn) return 'barge-check';
  return 'ignore'; // idle/thinking/speaking + no wake => stays gated off
}

// ---- wake-word text matching -------------------------------------------------
// The KWS model hears the wake word acoustically; these helpers recognize it in
// TRANSCRIBED text. Two uses: stripping a leading "Spidey," off a command so the
// protocol matcher and the model see clean speech, and the worker's idle
// wake-net (an utterance that STARTS with the name is a wake the KWS missed).

// Common STT mishearings, per wake word — TWO TIERS, because the transcript
// check runs in two very different trust contexts:
//
//   strict — the word alone is the evidence (the idle wake-net, where a match
//     ACTIVATES her from cold). Only strings that are essentially never real
//     sentence-openers belong here. "eyes"/"ace"/"iced" were in this list and
//     are ordinary English words — the 2026-08-08 event log shows hours of
//     ambient media (videos, other people's conversations) waking her and
//     being answered as commands. They must never wake her on text alone.
//   loose — a second detector already fired (the acoustic keyword spotter) and
//     the transcript is only CONFIRMING it. Two independent models agreeing
//     is strong evidence, so the common ways Parakeet renders a spoken "ice"
//     ("eyes", "ace", "iced") are accepted here — but never "i"/"is", which
//     open half of all spoken sentences.
const WAKE_MISHEARINGS = {
  // 3-letter name: the 1-edit fuzzy path below is disabled (see
  // matchesWakeWord), and "nice"/"rice"/"price" must NEVER wake her.
  ice: ['icy', 'ise'],
  spidey: ['spidy', 'spiddy', 'spidee', 'spiday', 'speedy', 'spready', 'spider', 'spide', 'spidney', 'spitey'],
  jarvis: ['jarvus', 'jarves', 'jervis', 'javis', 'jarbis'],
};
const WAKE_MISHEARINGS_LOOSE = {
  ice: ['icy', 'ise', 'ace', 'eyes', 'iced'],
  spidey: WAKE_MISHEARINGS.spidey,
  jarvis: WAKE_MISHEARINGS.jarvis,
};

// Edit distance ≤ 1 (one substitution, insertion, or deletion) — cheap enough
// to run per word, and catches the one-letter slips the explicit list misses.
function withinOneEdit(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (la === lb) { i++; j++; }        // substitution
    else if (la > lb) { i++; }          // deletion from a
    else { j++; }                       // insertion into a
  }
  return edits + (la - i) + (lb - j) <= 1;
}

const normWord = (w) => String(w || '').toLowerCase().replace(/[^a-z']/g, '').replace(/'s$/, '');

/**
 * True when a transcribed word is (a plausible mishearing of) the wake word.
 * `loose` widens the accepted mishearings and is ONLY for confirming a wake
 * another detector already heard acoustically — never for text-only waking.
 */
export function matchesWakeWord(word, wake = 'spidey', { loose = false } = {}) {
  const w = normWord(word);
  const target = normWord(wake);
  if (!w || !target) return false;
  if (w === target) return true;
  const list = (loose ? WAKE_MISHEARINGS_LOOSE : WAKE_MISHEARINGS)[target] || [];
  if (list.includes(w)) return true;
  return target.length >= 4 && withinOneEdit(w, target);
}

// Conversational openers that may precede the name ("hey Spidey", "what's up
// Spidey", "good morning Spidey") without changing what the utterance is.
// Consumed only when the name actually follows, and EVERY token before the
// name must come from this set — that prefix rule is the whole safety story,
// so what is EXCLUDED matters more than what is included.
//
// The set was built 2026-08-11 (user: "any introductory word to a conversation
// that involves his name needs to be recognizable") by generating candidates
// across three registers and adversarially vetting every token through three
// lenses (ambient false-wake, STT-mishearing interplay, is-it-really-vocative).
// Words REJECTED there must not creep back in; the killers, with the sentence
// that indicts them:
//   there, it, how — normWord strips 's, so "There's Spidey!" / "It's Spidey!"
//     / "How's Spidey doing?" normalize to opener+name: archetypal third-person
//     exclamations (TV audio especially, given Spider-Man content).
//   yeah/yep/yup/yea, no/nah, right — reply particles before statements ABOUT
//     him: "Yeah, Spidey can do that", "No, Spidey said Tuesday".
//   well, now, actually, look, listen, anyway(s) — discourse markers that open
//     third-person narration: "Now Spidey will read the news" (demo speech!),
//     "Well, Spidey said…", "Look, Spidey found all these cameras".
//   hmm/hm/mm — contemplation before a statement, not an address: "Hmm,
//     Spidey might know".
// NOTE the sibling rule in normWord: a trailing 's is stripped, so "what's up"
// arrives here as ["what", "up"] — that is why "what" (not "what's") is listed.
const WAKE_OPENERS = new Set([
  // attention + fillers
  'hey', 'hi', 'yo', 'ok', 'okay', 'oh', 'um', 'uh', 'so', 'ah', 'er', 'erm', 'uhm', 'ahem',
  // greetings, formal to slang
  'hello', 'hullo', 'ello', 'yello', 'hiya', 'heya', 'heyo', 'howdy', 'greetings',
  'salutations', 'aloha', 'ahoy', 'hola', 'gday', "g'day", 'wagwan',
  'sup', 'wassup', 'whassup', 'wussup', 'wazzup', 'whaddup', 'whatup',
  // "what's up Spidey" / "what's good Spidey" decompose to these
  'what', 'whats', 'up',
  // casual acknowledgments used vocatively ("alright Spidey, let's go")
  'alright', 'alrighty', 'aight', 'ayy', 'ay', 'aye', 'ey', 'ayo', 'eyo', 'oi',
  // time-of-day greetings
  'good', 'morning', 'mornin', 'afternoon', 'evening', 'evenin', 'night', 'goodnight', 'day',
  // politeness and address
  'excuse', 'me', 'pardon', 'sorry', 'apologies', 'please', 'thanks', 'mister',
]);

// Saying just the NAME must wake him. A two-word phrase is configured ("hey
// spidey") because that is what the gauntlet measured, but requiring both words
// meant a plain "Spidey?" did nothing at all — the 2026-08-11 event log shows
// zero wakes across a whole evening of trying, and os.toml already claimed the
// bare name worked. It does now.
//
// The bare form is a per-name ALLOWLIST, never a general rule, because this is
// exactly where the old name died: bare "ice" is a sound sitting inside
// nice/price/advice/"I see", and it woke her about once per 30 ambient
// sentences (2026-08-08). So a name only earns a bare line if it is not
// something English speech produces by accident.
//
// Note what is deliberately ABSENT: "spider" and "speedy". They are accepted as
// mishearings of the two-word phrase (a lead-in still guards them), but alone
// they are ordinary words — "Spider-Man is on tonight" must not wake him.
const BARE_WAKE_FORMS = {
  spidey: ['spidey', 'spidy', 'spiddy', 'spidee', 'spiday', 'spide', 'spitey', 'spidney'],
  jarvis: ['jarvis', 'jarvus', 'jarves', 'jervis', 'javis', 'jarbis'],
};

/**
 * May this name wake him on its own? The keyword spotter asks too (keywords.js),
 * so the acoustic and text halves stay in step: writing a bare keyword line for
 * a name this rejects would just mint spotter hits that verification always
 * throws away.
 */
export function isBareWakeSafe(name) {
  return Object.hasOwn(BARE_WAKE_FORMS, normWord(name));
}

/**
 * The word-sequences that count as a wake, as arrays of per-word predicates:
 * the configured phrase first, then the bare name when that name is safe alone.
 * Tried in order, so the longer phrase always wins where both could match.
 */
function wakeCandidates(wake, loose) {
  const words = String(wake).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const seqs = [words.map((w) => (tok) => matchesWakeWord(tok, w, { loose }))];
  const bare = BARE_WAKE_FORMS[words[words.length - 1]];
  if (words.length > 1 && bare) seqs.push([(tok) => bare.includes(normWord(tok))]);
  return seqs;
}

/**
 * Does this transcript START with the wake word (after optional lead-ins)?
 * Returns { matched, rest } — `rest` is the command with the name (and its
 * punctuation) removed, original casing preserved. Never matches the name
 * mid-sentence: "add spidey to my notes" is a command, not a wake.
 */
export function matchWakePrefix(text, wake = 'spidey', { loose = false } = {}) {
  let s = String(text || '').trim();
  const candidates = wakeCandidates(wake, loose);
  if (!candidates.length) return { matched: false, rest: s };
  const TOKEN = /^([A-Za-z']+)[,.!?;:]*\s*/;

  // Consume one complete wake sequence at the head of `str`, or return null.
  // A multi-word phrase must match ALL of its words — the first word alone
  // ("hey there buddy") is NOT a wake — so each candidate is tried
  // tentatively and an incomplete tail consumes nothing.
  const consume = (str) => {
    for (const seq of candidates) {
      let rest = str;
      let ok = true;
      for (const isWord of seq) {
        const t = rest.match(TOKEN);
        if (t && isWord(t[1])) rest = rest.slice(t[0].length);
        else { ok = false; break; }
      }
      if (ok) return rest;
    }
    return null;
  };

  let matched = false;
  for (let guard = 0; guard < 4; guard++) {
    const m = s.match(TOKEN);
    if (!m) break;
    const after = consume(s);
    if (after !== null) {
      s = after;
      matched = true;
      continue; // tolerate a doubled name ("Spidey. Spidey, do X")
    }
    if (!matched && WAKE_OPENERS.has(normWord(m[1]))) {
      // Consume openers ONLY when the name actually follows them. Natural
      // speech stacks them ("okay so, hey what's up Spidey…"), so a short run
      // is scanned — but nothing is consumed unless the name is at the end of
      // that run, so "hey there buddy" still matches nothing. The budget (1
      // opener consumed above the loop + up to 4 in it) admits four-word
      // greetings like "oh hey good morning Spidey" and no more.
      let rest = s.slice(m[0].length);
      let ok = false;
      for (let lead = 0; lead < 4; lead++) {
        const hit = consume(rest);
        if (hit !== null) { rest = hit; ok = true; break; }
        const n = rest.match(TOKEN);
        if (!n || !WAKE_OPENERS.has(normWord(n[1]))) break;
        rest = rest.slice(n[0].length);
      }
      if (ok) { s = rest; matched = true; continue; }
    }
    break;
  }
  return { matched, rest: s.trim() };
}

/**
 * Does this transcript CONTAIN the wake phrase as an adjacent word sequence,
 * anywhere in it? Strictly weaker than matchWakePrefix, and used in exactly
 * one place: confirming a wake the keyword spotter ALREADY detected
 * acoustically (worker.js verifiedKwsWake).
 *
 * Why position must not matter there: the pre-roll is a rolling ~1.2s window
 * ending at the spotter's verdict, so it routinely opens with the tail of
 * whatever came before — room noise, a TV, the user's own previous words.
 * Requiring the phrase to LEAD that window rejected genuine wakes in a noisy
 * room (observed live 2026-08-09: three rejections in the 36s before a wake
 * that finally worked). Requiring only that the words appear ADJACENTLY still
 * blocks ambient speech, which does not contain "hey ice" in sequence.
 *
 * The idle wake-net deliberately keeps the stricter PREFIX rule — there the
 * transcript is the ONLY evidence, so "…and then hey Spidey said" must not wake.
 */
export function containsWakePhrase(text, wake = 'spidey', { loose = false } = {}) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  // The bare name counts here too, or the bare-name keyword line added in
  // keywords.js could never survive two-stage verification: the spotter would
  // hear "Spidey", the STT pass would demand "hey spidey", and every one of
  // those wakes would be rejected.
  const candidates = wakeCandidates(wake, loose);
  if (!candidates.length) return false;
  for (const seq of candidates) {
    if (words.length < seq.length) continue;
    for (let i = 0; i + seq.length <= words.length; i++) {
      let all = true;
      for (let j = 0; j < seq.length; j++) {
        if (!seq[j](words[i + j])) { all = false; break; }
      }
      if (!all) continue;
      // The multi-word PHRASE is position-free on adjacency alone: two words
      // in sequence is strong evidence, and the pre-roll routinely opens on
      // the tail of prior noise (see the function comment).
      //
      // The BARE name is one common-ish sound, so adjacency alone is nothing —
      // the name inside ANY sentence would confirm, and third-person speech
      // is full of it ("It's Spidey!", "the Spidey feature", TV audio). For a
      // bare hit the token right before the name must be a conversational
      // opener — the same discipline matchWakePrefix applies, relaxed to one
      // token because the pre-roll is a fragment. Measured live 2026-08-11:
      // the user's own dictation "…the Spidey feature…" woke him through
      // exactly this hole.
      //
      // A WINDOW-INITIAL name (no preceding token) is also accepted, but only
      // with at most one trailing token. The spotter's verdict lags the name
      // by a beat, so a genuine "Spidey." / "Spidey, what…" window reads
      // "spidey" or "spidey what" — while a third-person clause whose telltale
      // opener scrolled OUT of the ~1.2s window reads "spidey can do that"
      // (gauntlet-caught: "Yeah, Spidey can do that." in af_heart woke as a
      // tail-truncated "spidey can do…"). Longer one-breath commands the
      // trailing cap rejects here are still caught by the idle wake-net,
      // which sees the WHOLE utterance and its opener.
      if (seq.length > 1) return true;
      if (i === 0 && words.length - seq.length <= 1) return true;
      if (i > 0 && WAKE_OPENERS.has(normWord(words[i - 1]))) return true;
    }
  }
  return false;
}

/**
 * Remove a leading wake word ("Spidey, do X" → "do X"); text unchanged
 * otherwise. Runs LOOSE mishearing matching on purpose: this only ever touches
 * an utterance that was already captured through a wake (the mic was open), so
 * a leading "Eyes," that Parakeet made of the spoken name should be stripped —
 * it would otherwise break the protocol matcher's verb-first anchor.
 */
export function stripWakeWord(text, wake = 'spidey') {
  const { matched, rest } = matchWakePrefix(text, wake, { loose: true });
  return matched ? rest : String(text || '').trim();
}

/**
 * Split an overlong FIRST sentence into two chunks at a clause boundary so
 * synthesis of the opening words starts sooner. Kokoro synthesizes a whole
 * sentence before any audio ships — a 109-char first sentence was measured to
 * cost 2.7s of silence, while a ~60-char head costs about half that and the
 * tail synthesizes during playback. Returns 1–2 chunks; never splits below
 * `min` chars (tiny fragments sound clipped).
 */
export function splitLongFirstSentence(sentence, { softMax = 60, min = 24 } = {}) {
  const s = String(sentence || '').trim();
  if (!s) return [];
  if (s.length <= softMax + 20) return [s]; // not worth the prosody seam
  let cut = -1;
  // Prefer a clause boundary (comma/semicolon/dash), searching within the window.
  const clause = /[,;:—–]\s+/g;
  let m;
  while ((m = clause.exec(s)) !== null) {
    if (m.index + 1 > softMax) break;
    if (m.index + 1 >= min) cut = m.index + 1; // keep the punctuation on the head
  }
  if (cut === -1) {
    // Fall back to the last word boundary inside the window.
    const space = s.lastIndexOf(' ', softMax);
    if (space >= min) cut = space;
  }
  if (cut === -1) return [s];
  const head = s.slice(0, cut).trim();
  const tail = s.slice(cut).trim();
  return tail ? [head, tail] : [head];
}

/**
 * True when an utterance is a real sentence (4+ words) rather than a fragment.
 * Used by the confirmation readback: a substantive reply that isn't a yes/no
 * means the user is conversing, not confirming — it must be answered, never
 * met with another "say yes or no" re-prompt.
 */
export function isSubstantiveReply(text) {
  const words = String(text || '').toLowerCase().replace(/[^\w\s']/g, ' ').split(/\s+/).filter(Boolean);
  return words.length >= 4;
}

/**
 * Should the mic auto-reopen after a spoken reply? Two modes keep it open:
 *   • conversationMode — once a session is woken by the wake word, HQ stays in
 *     continuous conversation so follow-ups need no repeated wake word. The
 *     session ends on a closing phrase (isConversationEnd) or when a listen
 *     window lapses with no speech (the inactivity timeout) — both return to
 *     fully silent wake-word idle, handled by the orchestrator.
 *   • allEars — the explicitly-armed always-listening protocol; the user arms
 *     it and must deactivate it, and it never sleeps on inactivity.
 * Plain mode (neither on) closes the live mic the moment a turn completes and
 * the next request re-activates HQ by name. Genuine pending follow-ups (a
 * confirmation readback, the Deadman window) open their own listen window
 * directly and never route through here.
 */
export function shouldRelisten({ allEars, conversationMode }) {
  return Boolean(allEars || conversationMode);
}

/**
 * Did the reply END on a question to the user? That is the one signal, in plain
 * (non-conversation) mode, that she is actually waiting for an answer — "want
 * me to go deeper on any of those?" — and it earns a single bounded follow-up
 * window instead of the mic closing on her own question (see voice/index.js).
 * Only the closing sentence counts; a question mark earlier in the reply is
 * rhetorical or quoted, not an invitation to answer.
 */
export function endsWithQuestion(text) {
  const t = String(text || '').trim().replace(/[)\]"'”’\s]+$/, '');
  return t.endsWith('?');
}

/** Voice yes/no for confirmation readbacks. Returns 'yes' | 'no' | null. */
export function parseConfirmation(text) {
  const t = (text || '').toLowerCase();
  if (/\b(yes|yeah|yep|yup|confirm|confirmed|do it|go ahead|approve|approved|sure|affirmative|please do)\b/.test(t)) {
    return 'yes';
  }
  if (/\b(no|nope|nah|cancel|cancelled|never\s?mind|don'?t|stop|abort|negative|reject)\b/.test(t)) {
    return 'no';
  }
  return null;
}

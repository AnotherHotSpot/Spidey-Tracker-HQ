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

// Whisper decorates transcripts with sound-effect annotations — "(buzzer)",
// "[BLANK_AUDIO]", "*sighs*" — that are noise, not speech. Strip them so they
// never reach the protocol matcher or the model as if the user said them.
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
    .replace(/\bjarvis\b/g, ' ')   // "thanks jarvis" -> "thanks"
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
 * HQ only captures and transcribes speech while a listening session is OPEN
 * ('listening'). In every other state — 'idle' after a stand-down, 'thinking',
 * or 'speaking' — incoming audio is scored ONLY for the wake word, never
 * transcribed and never turned into an agent turn. So once a closing phrase
 * closes the session to 'idle', non-wake speech cannot trigger a response; only
 * the wake word ('wake') re-opens listening. Barge-in interrupts speech only.
 *
 * Returns one of: 'transcribe' | 'wake' | 'barge-check' | 'ignore'.
 */
export function audioRoute(state, { wakeDetected = false, vadBargeIn = false } = {}) {
  if (state === 'listening') return 'transcribe'; // mid-utterance: capture it
  if (wakeDetected) return 'wake';                // name spoken from any state
  if (state === 'speaking' && vadBargeIn) return 'barge-check';
  return 'ignore'; // idle/thinking/speaking + no wake => stays gated off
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

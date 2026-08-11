// Wake-phrase → sherpa-onnx keywords file. The KWS model wants the phrase as
// space-separated BPE pieces from its tokens.txt (e.g. "▁HE Y ▁JAR VIS").
// We greedy-longest-match against the vocabulary — for short wake phrases
// this matches sentencepiece output, and the loopback test proves it hears.
import { readFileSync, writeFileSync } from 'node:fs';

const WORD_START = '▁'; // ▁

export function loadVocab(tokensPath) {
  const vocab = new Set();
  for (const line of readFileSync(tokensPath, 'utf8').split('\n')) {
    const piece = line.trim().split(/\s+/)[0];
    if (piece) vocab.add(piece);
  }
  return vocab;
}

// Greedy longest-match BPE encoding of one UPPERCASE word.
function encodeWord(word, vocab) {
  const pieces = [];
  let rest = word;
  let atStart = true;
  while (rest.length) {
    let matched = null;
    for (let len = rest.length; len >= 1; len--) {
      const candidate = (atStart ? WORD_START : '') + rest.slice(0, len);
      if (vocab.has(candidate)) { matched = { piece: candidate, len }; break; }
    }
    // Word-start piece missing entirely (rare): fall back to continuation pieces.
    if (!matched && atStart) {
      for (let len = rest.length; len >= 1; len--) {
        if (vocab.has(rest.slice(0, len))) { matched = { piece: rest.slice(0, len), len }; break; }
      }
    }
    if (!matched) throw new Error(`Cannot encode "${word}" — no piece for "${rest[0]}"`);
    pieces.push(matched.piece);
    rest = rest.slice(matched.len);
    atStart = false;
  }
  return pieces;
}

export function encodePhrase(phrase, vocab) {
  const words = phrase.toUpperCase().replace(/[^A-Z' ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) throw new Error('Empty wake phrase');
  return words.flatMap((w) => encodeWord(w, vocab));
}

// Acoustic near-neighbors written as EXTRA keyword lines, all reporting the
// same @DISPLAY. "spidey" encodes as ▁SP ID E Y — two single-letter tail
// pieces, a weak decoding path for the 3.3M gigaspeech spotter — so similar
// realizations the model knows better ("spider", "speedy") are spotted too,
// and a "hey"-prefixed form gives fast speakers a longer, easier target.
// Recall-only: every line still needs its own acoustic hit above threshold.
const ACOUSTIC_VARIANTS = {
  // "ice" is ONE syllable (▁I CE) — the "hey ice" line gives the spotter a
  // longer, easier target for fast speakers; "icy" covers a drawn-out "i-i-ce".
  ice: ['hey ice', 'icy'],
  spidey: ['spider', 'speedy', 'hey spidey'],
  jarvis: ['hey jarvis'],
};

/**
 * Write the keywords file for the configured wake phrase (plus its acoustic
 * variants — several lines, one display). Line format: BPE pieces, then
 * ":boost" and "#threshold" modifiers and the "@DISPLAY" form (matches the
 * model's bundled keywords.txt convention).
 */
export function writeKeywordsFile({ phrase, tokensPath, outPath, boost = 2.0, threshold = 0.2 }) {
  const vocab = loadVocab(tokensPath);
  const pieces = encodePhrase(phrase, vocab);
  // The keywords line is whitespace-split — the @display form must not
  // contain spaces or its tail is parsed as (nonexistent) tokens.
  const display = phrase.toUpperCase().replace(/\s+/g, '_');
  const lines = [`${pieces.join(' ')} :${boost.toFixed(1)} #${threshold} @${display}`];
  for (const variant of ACOUSTIC_VARIANTS[phrase.toLowerCase().trim()] || []) {
    try {
      const vp = encodePhrase(variant, vocab);
      lines.push(`${vp.join(' ')} :${boost.toFixed(1)} #${threshold} @${display}`);
    } catch { /* a variant the vocab cannot encode is simply skipped */ }
  }
  writeFileSync(outPath, lines.join('\n') + '\n');
  return { pieces, line: lines[0], lines };
}

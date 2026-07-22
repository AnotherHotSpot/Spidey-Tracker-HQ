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

/**
 * Write the keywords file for the configured wake phrase.
 * Line format: BPE pieces, then ":boost" and "#threshold" modifiers and the
 * "@DISPLAY" form (matches the model's bundled keywords.txt convention).
 */
export function writeKeywordsFile({ phrase, tokensPath, outPath, boost = 2.0, threshold = 0.2 }) {
  const vocab = loadVocab(tokensPath);
  const pieces = encodePhrase(phrase, vocab);
  // The keywords line is whitespace-split — the @display form must not
  // contain spaces or its tail is parsed as (nonexistent) tokens.
  const display = phrase.toUpperCase().replace(/\s+/g, '_');
  const line = `${pieces.join(' ')} :${boost.toFixed(1)} #${threshold} @${display}`;
  writeFileSync(outPath, line + '\n');
  return { pieces, line };
}

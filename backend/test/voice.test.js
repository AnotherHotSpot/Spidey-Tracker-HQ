// Voice-layer pure logic: wake-phrase BPE encoding, sentence streaming,
// confirmation parsing, speakable cleanup. The full audio pipeline is proven
// by `npm run os:voice-test` (needs the downloaded models).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodePhrase, writeKeywordsFile } from '../os/voice/keywords.js';
import { SentenceSplitter, speakable, parseConfirmation, isSubstantiveReply, shouldRelisten, endsWithQuestion, isConversationEnd, audioRoute, sanitizeTranscript, isLikelyHallucination, matchesWakeWord, matchWakePrefix, containsWakePhrase, stripWakeWord, splitLongFirstSentence } from '../os/voice/sentences.js';
import { matchProtocolCommand } from '../os/protocols.js';
import { pcmToWav, synthesize } from '../os/voice/index.js';

const W = '▁'; // ▁ word-start marker

test('encodePhrase greedy-matches BPE pieces (word start vs continuation)', () => {
  const vocab = new Set([`${W}HE`, 'Y', `${W}JA`, 'R', 'VI', 'S', `${W}HEY`, `${W}COMPUTER`]);
  // longest word-start piece wins: ▁HEY, then JARVIS = ▁JA R VI S
  assert.deepEqual(encodePhrase('hey jarvis', vocab), [`${W}HEY`, `${W}JA`, 'R', 'VI', 'S']);
  assert.deepEqual(encodePhrase('Computer!', vocab), [`${W}COMPUTER`]);
  assert.throws(() => encodePhrase('zzz', vocab), /Cannot encode/);
});

test('SentenceSplitter emits complete sentences as tokens stream', () => {
  const out = [];
  const s = new SentenceSplitter((x) => out.push(x));
  s.push('Your next class is Vector Calculus at one p');
  s.push('m. After that, the dentist at two. Anything');
  s.push(' else, sir?');
  s.end();
  assert.equal(out.length, 3);
  assert.match(out[0], /Vector Calculus/);
  assert.match(out[1], /dentist at two\.$/);
  assert.equal(out[2], 'Anything else, sir?');
});

test('SentenceSplitter does not split on abbreviations or tiny fragments', () => {
  const out = [];
  const s = new SentenceSplitter((x) => out.push(x));
  s.push('Emailing Dr. Modell about the Lab 3 writeup is due today. Yes. Really.');
  s.end();
  // "Dr." must not split; "Yes." is too short alone and rides along.
  assert.match(out[0], /^Emailing Dr\. Modell .* due today\.$/);
  assert.equal(out.join(' ').includes('Yes. Really.'), true);
});

test('speakable strips markdown and urls', () => {
  assert.equal(
    speakable('**Bold** and [a doc](https://x.y/z) at https://foo.bar/baz'),
    'Bold and a doc at a link'
  );
});

test('pcmToWav wraps 16-bit mono PCM in a valid RIFF header', () => {
  const pcm = Buffer.alloc(32000); // 1s @ 16k
  const wav = pcmToWav(pcm, 16000);
  assert.equal(wav.length, 44 + 32000);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), 36 + 32000);
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1);        // PCM
  assert.equal(wav.readUInt16LE(22), 1);        // mono
  assert.equal(wav.readUInt32LE(24), 16000);    // sample rate
  assert.equal(wav.readUInt32LE(28), 32000);    // byte rate
  assert.equal(wav.readUInt32LE(40), 32000);    // data size
});

test('synthesize resolves null when the voice pipeline is not running', async () => {
  // Tests never start the worker, so the one-shot TTS path must degrade to
  // null (the route turns that into a 503) instead of hanging.
  assert.equal(await synthesize('hello'), null);
  assert.equal(await synthesize(''), null);
});

test('shouldRelisten: a live conversation or All Ears keeps the mic open; plain mode returns to wake-word idle', () => {
  // Conversation mode keeps the mic open turn-to-turn after the wake word woke
  // the session, so follow-ups need no repeated wake word (the session ends on a
  // closing phrase or an inactivity timeout, handled by the orchestrator).
  assert.equal(shouldRelisten({ allEars: false, conversationMode: true }), true);
  // Plain mode (no conversation, no All Ears) closes the live mic after a turn.
  assert.equal(shouldRelisten({ allEars: false, conversationMode: false }), false);
  assert.equal(shouldRelisten({ allEars: false }), false);
  // All Ears is an explicit user-armed mode — it alone keeps the mic open.
  assert.equal(shouldRelisten({ allEars: true, conversationMode: false }), true);
  assert.equal(shouldRelisten({ allEars: true }), true);
});

// In plain mode the mic closes when a turn ends, so a reply that ENDS on a
// question would be asked to a shut microphone. endsWithQuestion is the gate
// that earns those replies one bounded follow-up window (voice/index.js).
test('endsWithQuestion: only a CLOSING question reopens the mic', () => {
  assert.equal(endsWithQuestion('Want me to go deeper on any of those?'), true);
  assert.equal(endsWithQuestion('Quake in Colombia. Vaccine order signed. Go deeper on either? '), true);
  assert.equal(endsWithQuestion('She asked "want more?"'), true); // trailing quotes don't hide it
  // A question mid-reply is rhetorical or quoted — the reply still ended on a
  // statement, so she is not waiting for anything.
  assert.equal(endsWithQuestion('You asked what is next? Nothing until Tuesday.'), false);
  assert.equal(endsWithQuestion('Task created, sir.'), false);
  assert.equal(endsWithQuestion(''), false);
  assert.equal(endsWithQuestion(null), false);
  assert.equal(endsWithQuestion(undefined), false);
});

test('isConversationEnd: a terminal closing phrase stands down, mid-sentence thanks does not', () => {
  // Standalone closing phrases end the session (case-insensitive, punctuation- and
  // "jarvis"-tolerant).
  assert.equal(isConversationEnd('thank you'), true);
  assert.equal(isConversationEnd('Thank you.'), true);
  assert.equal(isConversationEnd('Thanks!'), true);
  assert.equal(isConversationEnd('thank you very much'), true);
  assert.equal(isConversationEnd('Thanks, Jarvis.'), true);
  assert.equal(isConversationEnd("that's all"), true);
  assert.equal(isConversationEnd('goodbye'), true);
  // Natural variants: filler words and stacked closers still stand down.
  assert.equal(isConversationEnd('Okay, thank you.'), true);
  assert.equal(isConversationEnd('Thank you so much!'), true);
  assert.equal(isConversationEnd('Thanks so much.'), true);
  assert.equal(isConversationEnd('Great, thanks Jarvis.'), true);
  assert.equal(isConversationEnd("Alright, thanks. That's all."), true);
  assert.equal(isConversationEnd('Perfect. Thank you, goodbye.'), true);
  assert.equal(isConversationEnd('No thank you.'), true);
  assert.equal(isConversationEnd('Thank you, sir.'), true);
  assert.equal(isConversationEnd('stop listening'), true);
  assert.equal(isConversationEnd('go to sleep, Jarvis'), true);
  // A closer that lands at the END of an utterance still stands down.
  assert.equal(isConversationEnd("No, that's it, thank you."), true);
  assert.equal(isConversationEnd("Nope, that's it."), true);
  // A closer with a harmless trailing tail ("for now", "for today") stands down.
  assert.equal(isConversationEnd("That's it for now."), true);
  assert.equal(isConversationEnd("That's all for today, thanks."), true);
  assert.equal(isConversationEnd("That'll be all for now, Jarvis."), true);
  assert.equal(isConversationEnd("That's everything for the day."), true);
  assert.equal(isConversationEnd('Cheers.'), true);
  // A thank-you that only OPENS the turn must NOT end the session.
  assert.equal(isConversationEnd('thank you for that, now schedule the meeting'), false);
  assert.equal(isConversationEnd('thanks, what is on my calendar tomorrow?'), false);
  assert.equal(isConversationEnd('set a reminder to thank the team'), false);
  assert.equal(isConversationEnd('thanks, can you also check the weather'), false);
  // "for" is only a tail as a whole phrase — a real request using it stays live.
  assert.equal(isConversationEnd('thanks, book a table for two'), false);
  assert.equal(isConversationEnd('that reminds me, add milk for the recipe'), false);
  // Pure filler / bare tail with no closing phrase is not a goodbye.
  assert.equal(isConversationEnd('okay great'), false);
  assert.equal(isConversationEnd('all right'), false);
  assert.equal(isConversationEnd('for now'), false);
  assert.equal(isConversationEnd(''), false);
});

test('stand-down closes the listening session: only the wake word re-opens it', () => {
  // (1) A closing phrase is recognised as the end of the conversation. The
  // orchestrator turns this into a stand-down (no relisten scheduled), so the
  // worker returns to 'idle' — see index.js handleTranscript.
  assert.equal(isConversationEnd('Thank you, that will be all.'), true);

  // (2) After stand-down the pipeline is 'idle'. Non-wake speech reaching the
  // worker is gated OFF: it is scored only for the wake word, never transcribed,
  // so it can never trigger an agent turn.
  assert.equal(audioRoute('idle', { wakeDetected: false }), 'ignore');
  assert.equal(audioRoute('idle', { wakeDetected: false, vadBargeIn: true }), 'ignore');
  // 'thinking'/'speaking' are likewise gated for non-wake speech (barge-in only
  // interrupts active speech, it does not open a fresh transcription).
  assert.equal(audioRoute('thinking', { wakeDetected: false }), 'ignore');
  assert.equal(audioRoute('speaking', { wakeDetected: false, vadBargeIn: false }), 'ignore');
  assert.equal(audioRoute('speaking', { wakeDetected: false, vadBargeIn: true }), 'barge-check');

  // (3) The wake word re-activates from idle: it always routes to 'wake', which
  // re-opens the listening window for the next request.
  assert.equal(audioRoute('idle', { wakeDetected: true }), 'wake');
  assert.equal(audioRoute('thinking', { wakeDetected: true }), 'wake');
  assert.equal(audioRoute('speaking', { wakeDetected: true }), 'wake');

  // While a window is genuinely open, audio is transcribed (the only state that
  // captures speech) — this is what a stand-down shuts off.
  assert.equal(audioRoute('listening', { wakeDetected: false }), 'transcribe');
});

test('isSubstantiveReply separates real sentences from fragments (confirmation-loop escape)', () => {
  assert.equal(isSubstantiveReply('actually make it 25 minutes instead'), true);
  assert.equal(isSubstantiveReply('what is on my calendar tomorrow?'), true);
  assert.equal(isSubstantiveReply('uh'), false);
  assert.equal(isSubstantiveReply('what?'), false);
  assert.equal(isSubstantiveReply(''), false);
});

test('parseConfirmation hears yes, no, and neither', () => {
  assert.equal(parseConfirmation('Yes, do it.'), 'yes');
  assert.equal(parseConfirmation('go ahead please'), 'yes');
  assert.equal(parseConfirmation('No, cancel that.'), 'no');
  assert.equal(parseConfirmation('never mind'), 'no');
  assert.equal(parseConfirmation('what was it again?'), null);
  // "no" must win over an embedded "confirm" when both appear
  assert.equal(parseConfirmation('yes'), 'yes');
  assert.equal(parseConfirmation("don't"), 'no');
});

test('sanitizeTranscript strips Whisper sound-effect annotations', () => {
  assert.equal(
    sanitizeTranscript('Set a reminder to study for my exam. (buzzer)'),
    'Set a reminder to study for my exam.');
  assert.equal(sanitizeTranscript('[BLANK_AUDIO]'), '');
  assert.equal(sanitizeTranscript('*sighs* okay, what is next?'), 'okay, what is next?');
  assert.equal(sanitizeTranscript('♪ music playing ♪'), '');
  assert.equal(sanitizeTranscript('  plain speech stays  '), 'plain speech stays');
});

test('isLikelyHallucination flags silence artifacts, not real speech', () => {
  assert.equal(isLikelyHallucination('Thank you.', 0.8), true);
  assert.equal(isLikelyHallucination('Thanks for watching!', 1.4), true);
  assert.equal(isLikelyHallucination('you', 0.5), true);
  assert.equal(isLikelyHallucination('', 3), true);
  // a real (longer) utterance or longer audio is never dropped
  assert.equal(isLikelyHallucination('Thank you for the update, now schedule it', 2.8), false);
  assert.equal(isLikelyHallucination('Thank you.', 3.5), false);
  assert.equal(isLikelyHallucination('confirm', 0.6), false);
});

// ---- v0.99.0 listening overhaul ---------------------------------------------

test('audioRoute: the wake word wins in EVERY state, including listening', () => {
  // Saying his name mid-window restarts the capture instead of the name being
  // transcribed into the command (one rule everywhere: the name opens a fresh mic).
  assert.equal(audioRoute('listening', { wakeDetected: true }), 'wake');
  assert.equal(audioRoute('speaking', { wakeDetected: true, vadBargeIn: true }), 'wake');
});

test('matchesWakeWord accepts the logged STT mishearings and 1-edit slips', () => {
  for (const w of ['Spidey', 'spidey', 'SPIDEY', "Spidey's", 'Spready', 'Speedy', 'Spider', 'Spidy', 'Spidee']) {
    assert.equal(matchesWakeWord(w, 'spidey'), true, w);
  }
  for (const w of ['spending', 'spy', 'friday', 'speaker', '', 'the']) {
    assert.equal(matchesWakeWord(w, 'spidey'), false, w);
  }
});

test('matchWakePrefix: leading name (with lead-ins) matches; mid-sentence never does', () => {
  assert.deepEqual(matchWakePrefix('Spidey, enter into content mode protocol.', 'spidey'),
    { matched: true, rest: 'enter into content mode protocol.' });
  assert.deepEqual(matchWakePrefix('Hey Spidey what time is it', 'spidey'),
    { matched: true, rest: 'what time is it' });
  assert.deepEqual(matchWakePrefix('Spready. Tell me about the day.', 'spidey'),
    { matched: true, rest: 'Tell me about the day.' });
  assert.equal(matchWakePrefix('Spidey', 'spidey').matched, true);
  assert.equal(matchWakePrefix('Spidey', 'spidey').rest, '');
  // the name mid-sentence is a command about him, not a wake
  assert.equal(matchWakePrefix('add spidey to my notes', 'spidey').matched, false);
  assert.equal(matchWakePrefix('what do you think', 'spidey').matched, false);
  // a lead-in alone (no name after) is not consumed
  assert.equal(matchWakePrefix('hey there buddy', 'spidey').matched, false);
});

test('stripWakeWord cleans commands so the protocol matcher sees the verb first', () => {
  assert.equal(stripWakeWord('Spidey, enter into content mode protocol.', 'spidey'),
    'enter into content mode protocol.');
  assert.equal(stripWakeWord('Spidey. Spidey, activate study protocol', 'spidey'),
    'activate study protocol');
  assert.equal(stripWakeWord('schedule a meeting for spidey', 'spidey'),
    'schedule a meeting for spidey'); // untouched — name not leading
  // end-to-end with the protocol matcher: this exact utterance went to the LLM
  // (10.5s, killed) because the leading name broke the verb-first anchor
  const cmd = matchProtocolCommand(stripWakeWord('Spidey, enter into content mode protocol.', 'spidey'));
  assert.deepEqual(cmd, { action: 'activate', protocol: 'content' });
});

test('splitLongFirstSentence: overlong openers split at a clause boundary', () => {
  // short sentences pass through whole
  assert.deepEqual(splitLongFirstSentence('Very good, sir.'), ['Very good, sir.']);
  // a long opener splits at the last clause boundary inside the window
  const long = 'Good afternoon sir, the weather in the city is twenty degrees and sunny, with a light breeze from the west.';
  const chunks = splitLongFirstSentence(long);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].length <= 80, chunks[0]);
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), long);
  // no punctuation: falls back to a word boundary, never mid-word
  const plain = 'this opener is deliberately written without any punctuation at all so the splitter must use a word boundary';
  const p = splitLongFirstSentence(plain);
  assert.equal(p.length, 2);
  assert.ok(plain.startsWith(p[0] + ' '));
});

test('writeKeywordsFile writes the phrase plus acoustic variants, one display', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-kws-'));
  const tokens = path.join(dir, 'tokens.txt');
  // minimal vocab able to encode spidey/spider/speedy/hey
  const pieces = ['▁SP', 'ID', 'E', 'Y', 'ER', '▁HE', '▁S', 'P', 'D', '▁SPEE', 'DY', '▁HEY'];
  writeFileSync(tokens, pieces.map((p, i) => `${p} ${i}`).join('\n'));
  const out = path.join(dir, 'keywords.txt');
  const res = writeKeywordsFile({ phrase: 'spidey', tokensPath: tokens, outPath: out, threshold: 0.15 });
  const lines = readFileSync(out, 'utf8').trim().split('\n');
  assert.ok(lines.length >= 3, `expected variant lines, got:\n${lines.join('\n')}`);
  for (const line of lines) assert.ok(line.endsWith('@SPIDEY'), line);
  assert.equal(res.lines.length, lines.length);

  // The regression that actually shipped: the table is keyed by NAME, but the
  // configured value is the PHRASE. Looking up only the phrase found nothing,
  // so from v1.1.0 until 2026-08-11 the live file held ONE line — the weak
  // ▁SP ID E Y target with none of its recall helpers, and no bare-name line
  // at all. Resolve by phrase AND by final word.
  const phraseOut = path.join(dir, 'keywords-phrase.txt');
  const phrase = writeKeywordsFile({ phrase: 'hey spidey', tokensPath: tokens, outPath: phraseOut, threshold: 0.15 });
  for (const line of phrase.lines) assert.ok(line.endsWith('@HEY_SPIDEY'), line);
  const encoded = phrase.lines.map((l) => l.split(' :')[0]);
  assert.ok(encoded.includes('▁HEY ▁SP ID E Y'), `full phrase missing:\n${encoded.join('\n')}`);
  assert.ok(encoded.includes('▁SP ID E Y'), `bare-name line missing:\n${encoded.join('\n')}`);
  assert.ok(encoded.length >= 4, `expected variants for the phrase, got:\n${encoded.join('\n')}`);

  // A bare-unsafe name gets the phrase and its variants but NO bare line.
  const iceTokens = path.join(dir, 'tokens-ice.txt');
  writeFileSync(iceTokens, ['▁I', 'CE', 'C', 'Y', '▁HEY'].map((p, i) => `${p} ${i}`).join('\n'));
  const ice = writeKeywordsFile({ phrase: 'hey ice', tokensPath: iceTokens, outPath: path.join(dir, 'kw-ice.txt'), threshold: 0.15 });
  const iceEncoded = ice.lines.map((l) => l.split(' :')[0]);
  assert.ok(!iceEncoded.includes('▁I CE'), `bare "ice" must never get its own line:\n${iceEncoded.join('\n')}`);

  rmSync(dir, { recursive: true, force: true });
});

test('wake word "ice": strict tier is exact + icy only — never eyes/ace/nice', () => {
  for (const w of ['Ice', 'ice', 'ICE', 'icy']) {
    assert.equal(matchesWakeWord(w, 'ice'), true, w);
  }
  // Ordinary English words must NEVER wake her on transcript evidence alone —
  // "eyes"/"ace"/"iced" open real sentences (the 2026-08-08 ambient-media
  // incident), and a 3-letter name disables the 1-edit fuzzy path.
  for (const w of ['Ace', 'eyes', 'iced', 'nice', 'rice', 'price', 'twice', 'dice', 'i', 'is', 'in', 'it']) {
    assert.equal(matchesWakeWord(w, 'ice'), false, w);
  }
  // The LOOSE tier accepts those mishearings — but only as CONFIRMATION of an
  // acoustic KWS hit (worker.js verifiedKwsWake / stripWakeWord), never as a
  // text-only wake. "i"/"is" stay out even here: they open half of speech.
  for (const w of ['Ace', 'eyes', 'iced', 'icy', 'ice']) {
    assert.equal(matchesWakeWord(w, 'ice', { loose: true }), true, w);
  }
  for (const w of ['i', 'is', 'nice', 'price']) {
    assert.equal(matchesWakeWord(w, 'ice', { loose: true }), false, w);
  }
});

test('the live wake phrase is "hey spidey": both words required, ordinary speech never wakes', () => {
  // The agent was renamed Ice -> Spidey; the two-word shape is kept from the
  // 2026-08-08 measurement (see wake-gauntlet.mjs), which showed a bare short
  // name is BOTH less safe and less reliable than a lead-in + name.
  const W = 'hey spidey';
  assert.equal(matchWakePrefix('Hey Spidey, what is on my calendar?', W).matched, true);
  assert.equal(stripWakeWord('Hey Spidey, activate study protocol', W), 'activate study protocol');
  // Known Parakeet renderings of the name still wake him (WAKE_MISHEARINGS).
  for (const s of ['hey spidy, what time is it', 'Hey Spider, what time is it']) {
    assert.equal(matchWakePrefix(s, W).matched, true, s);
  }
  for (const s of [
    'Ace was on TV last night.',        // woke the old "ice" name
    'Eyes on the road, buddy.',         // woke the old "ice" name
    'Ice, what time is it?',            // the previous name is not the wake now
    'That is a really nice price.',
    'Hey, did you see the game?',
    'I see what you mean.',
  ]) {
    assert.equal(matchWakePrefix(s, W).matched, false, s);
  }
});

test('the BARE name wakes him — saying "Spidey" is how people actually address him', () => {
  // Regression: from the v1.1.0 rename until 2026-08-11 the configured phrase
  // "hey spidey" required BOTH words, so a plain "Spidey?" matched nothing and
  // the event log recorded zero wakes across a whole evening — while os.toml
  // claimed the bare name worked. Both halves of the fix are pinned here.
  const W = 'hey spidey';
  for (const s of ['Spidey', 'Spidey, what time is it?', 'spidy what time is it', 'Spidey. Spidey, do X']) {
    assert.equal(matchWakePrefix(s, W).matched, true, s);
  }
  assert.equal(stripWakeWord('Spidey, activate study protocol', W), 'activate study protocol');
  // The bare path is a tight allowlist: "spider"/"speedy" are real English and
  // are accepted ONLY behind a lead-in, so Spider-Man talk stays silent.
  for (const s of ['Spider-Man is on tonight', 'Speedy delivery please', 'the spider is huge']) {
    assert.equal(matchWakePrefix(s, W).matched, false, s);
  }
  assert.equal(matchWakePrefix('Hey Spider, what time is it', W).matched, true);
  // …and the bare name must survive two-stage verification, or every wake the
  // new bare keyword line spots would be rejected. But UNLIKE the two-word
  // phrase, a bare hit is confirmed only when the name opens the window or
  // follows a conversational opener — position-free adjacency alone would let
  // every third-person mention wake him (measured live 2026-08-11: the user's
  // dictation "…the Spidey feature…" did exactly that).
  assert.equal(containsWakePhrase('Spidey', W, { loose: true }), true);
  assert.equal(containsWakePhrase('spidey what', W, { loose: true }), true); // one-breath command, verify ran mid-word
  assert.equal(containsWakePhrase('uh Spidey', W, { loose: true }), true);
  assert.equal(containsWakePhrase("what's up spidey", W, { loose: true }), true);
  assert.equal(containsWakePhrase("it's spidey", W, { loose: true }), false);
  assert.equal(containsWakePhrase('the spidey feature is broken', W, { loose: true }), false);
  assert.equal(containsWakePhrase('mumble spidey', W, { loose: true }), false);
  // Window-initial with 2+ trailing tokens = a third-person clause whose
  // opener scrolled out of the pre-roll. Gauntlet-caught live: "Yeah, Spidey
  // can do that." woke as a tail-truncated "spidey can do…" in af_heart.
  assert.equal(containsWakePhrase('spidey can do that', W, { loose: true }), false);
  // The PHRASE stays position-free: junk before "hey spidey" must not block it.
  assert.equal(containsWakePhrase('the door slammed hey spidey', W, { loose: true }), true);
});

test('conversational openers: any greeting run ending in his name wakes him', () => {
  // User directive 2026-08-11: "any introductory word to a conversation that
  // involves his name needs to be recognizable" — WAKE_OPENERS was built by
  // generating candidates across three registers and adversarially vetting
  // every token (ambient false-wake / STT interplay / is-it-really-vocative).
  const W = 'hey spidey';
  for (const s of [
    "Hey, what's up, Spidey?",
    "What's up Spidey",
    "What's good Spidey",
    'Good morning Spidey',
    'Sup Spidey',
    'Wassup Spidey',
    'Howdy Spidey',
    'Excuse me, Spidey, what time is it',
    "Alright Spidey, let's go",
    'Oh hey good morning Spidey',   // four openers — the budget's ceiling
    'Hello Spidey, read the news',
    'Yo yo Spidey',
  ]) {
    assert.equal(matchWakePrefix(s, W).matched, true, s);
  }
  assert.equal(stripWakeWord("Hey what's up Spidey, what's the weather", W), "what's the weather");
});

test('vet-rejected openers stay rejected: third-person narration never wakes', () => {
  // Each of these is the indicting sentence from the 2026-08-11 adversarial
  // vet. The killers: normWord strips a trailing 's, so "There's/It's/How's
  // Spidey" would normalize to opener+name if those words were admitted; and
  // reply particles / discourse markers ("yeah", "no", "well", "now", "look",
  // "listen", "actually", "hmm") open statements ABOUT him, not TO him.
  const W = 'hey spidey';
  for (const s of [
    "It's Spidey!",                        // TV audio, third person
    "There's Spidey on the screen",
    "How's Spidey doing?",
    'Well, Spidey said no',
    'Yeah, Spidey can do that',
    'No, Spidey said Tuesday',
    'Now Spidey will read the news',       // demo narration
    'Actually Spidey handles that',
    'Look, Spidey found all these cameras',
    'Listen, Spidey records everything',
    'Hmm, Spidey might know',
  ]) {
    assert.equal(matchWakePrefix(s, W).matched, false, s);
  }
});

test('a bare-unsafe name gets NO bare line, in either half', () => {
  // "ice" is embedded in nice/price/advice/"I see" — it never earns a bare
  // wake. Text and acoustics must agree, so the spotter is not handed a line
  // whose hits verification would always throw away.
  assert.equal(matchWakePrefix('Ice, what time is it?', 'hey ice').matched, false);
  assert.equal(matchWakePrefix('Hey Ice, what time is it?', 'hey ice').matched, true);
});

test('the shipped config actually uses the wake phrase the tests above pin', async () => {
  // Guards against the config and the test drifting apart on the next rename.
  const { getOsConfig } = await import('../os/config.js');
  assert.equal(getOsConfig().voice.wake_word, 'hey spidey');
});

test('containsWakePhrase: position-free, but still needs the words ADJACENT', () => {
  // Confirming a wake the SPOTTER already heard: the pre-roll window often
  // opens mid-noise, so leading junk must not disqualify a real wake (live
  // rejections 2026-08-09). Ambient speech still cannot pass.
  const W = 'hey ice';
  for (const s of [
    'hey ice',
    'uh hey ice what time is it',
    'the door slammed hey ice',      // pre-roll opened on prior room noise
    'mumble mumble Hey Ice,',
  ]) {
    assert.equal(containsWakePhrase(s, W, { loose: true }), true, s);
  }
  for (const s of [
    'Ace was on TV last night',
    'Eyes on the road buddy',
    'hey did you see the game',      // lead-in without the name
    'the ice cream is melting',      // name without the lead-in
    'hey, I see what you did there',
    'hey there, that is a nice price',
  ]) {
    assert.equal(containsWakePhrase(s, W, { loose: true }), false, s);
  }
  // The idle wake-net keeps PREFIX semantics — mid-sentence never wakes cold.
  assert.equal(matchWakePrefix('the door slammed hey ice', W).matched, false);
});

test('lead-ins may stack before the name, but only when the name actually follows', () => {
  assert.equal(matchWakePrefix('okay so hey ice, what time is it', 'hey ice').matched, true);
  assert.equal(matchWakePrefix('um, hey ice', 'hey ice').matched, true);
  // A run of lead-ins with no name behind it consumes nothing.
  assert.equal(matchWakePrefix('okay so well then, call my mother', 'hey ice').matched, false);
  assert.equal(matchWakePrefix('oh um ah so yeah whatever', 'hey ice').matched, false);
});

test('multi-word wake phrase requires EVERY word — "hey ice" never fires on bare "hey"', () => {
  assert.deepEqual(matchWakePrefix('Hey Ice, what time is it', 'hey ice'),
    { matched: true, rest: 'what time is it' });
  // The first word alone must not wake: before the fix, "hey" matching
  // wakeWords[0] set matched=true and ANY "hey ..." sentence woke her.
  assert.equal(matchWakePrefix('Hey there buddy', 'hey ice').matched, false);
  assert.equal(matchWakePrefix('Hey, can you grab that', 'hey ice').matched, false);
  assert.equal(matchWakePrefix('hey', 'hey ice').matched, false);
});

test('matchWakePrefix with "ice": leading name wakes, embedded/nice never does', () => {
  assert.deepEqual(matchWakePrefix('Ice, what is on my calendar?', 'ice'),
    { matched: true, rest: 'what is on my calendar?' });
  assert.deepEqual(matchWakePrefix('Hey Ice what time is it', 'ice'),
    { matched: true, rest: 'what time is it' });
  assert.equal(matchWakePrefix('Ice', 'ice').matched, true);
  assert.equal(matchWakePrefix('Nice, thanks a lot', 'ice').matched, false);
  assert.equal(matchWakePrefix('The price of eggs went up', 'ice').matched, false);
  assert.equal(matchWakePrefix('add ice to the shopping list', 'ice').matched, false);
  assert.equal(stripWakeWord('Ice, activate study protocol', 'ice'), 'activate study protocol');
  const cmd = matchProtocolCommand(stripWakeWord('Ice, activate study protocol', 'ice'));
  assert.deepEqual(cmd, { action: 'activate', protocol: 'study' });
});

test('isConversationEnd tolerates the new name ("thanks Ice")', () => {
  assert.equal(isConversationEnd('Thanks, Ice.'), true);
  assert.equal(isConversationEnd('Okay thank you Ice'), true);
});

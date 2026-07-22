// Voice-layer pure logic: wake-phrase BPE encoding, sentence streaming,
// confirmation parsing, speakable cleanup. The full audio pipeline is proven
// by `npm run os:voice-test` (needs the downloaded models).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePhrase } from '../os/voice/keywords.js';
import { SentenceSplitter, speakable, parseConfirmation, isSubstantiveReply, shouldRelisten, isConversationEnd, audioRoute, sanitizeTranscript, isLikelyHallucination } from '../os/voice/sentences.js';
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

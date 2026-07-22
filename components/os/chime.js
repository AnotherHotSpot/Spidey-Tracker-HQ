// Study Mode chimes — synthesized with Web Audio so no asset file is needed
// (the Electron shell allows autoplay, so these fire without a user gesture).
// Jarvis speaks the phase announcement when voice is live; this is the always-on
// audible cue for everyone else.
//
//   break / long_break → descending "ding-dong" (put the pen down)
//   focus              → ascending two-note (back to work)
//   done               → little rising arpeggio (session complete)

let ctx = null;
let lastPlayed = 0; // several useProtocols sockets receive the same broadcast;
                    // a short module-level window keeps it to one audible chime

function tone(when, freq, dur, gainPeak) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(gainPeak, when + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + dur);
}

// C5 523.25 · E5 659.25 · G5 783.99
const PATTERNS = {
  break: [[659.25, 0], [523.25, 0.28]],
  long_break: [[659.25, 0], [523.25, 0.28]],
  focus: [[523.25, 0], [659.25, 0.28]],
  done: [[523.25, 0], [659.25, 0.22], [783.99, 0.44]],
};

export function studyChime(kind) {
  const now = Date.now();
  if (now - lastPlayed < 1500) return;
  lastPlayed = now;
  const notes = PATTERNS[kind] || PATTERNS.break;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime + 0.05;
    for (const [freq, at] of notes) tone(t0 + at, freq, 0.9, 0.25);
  } catch { /* no audio device / context refused — the visual state still updates */ }
}

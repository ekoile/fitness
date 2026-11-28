// Metronome engine. The schedule runs on the regular clock, so the countdown and the
// on-screen phases always move. Clicks are mapped onto the Web Audio clock and scheduled
// ahead so the beat stays steady even if the screen is busy re-drawing.
import * as audio from './audio.js';
import { tempoBeatsInRep, tempoPlan, tempoPlanPosition, cycleStart, cycleInfo } from './logic.js';

const LOOKAHEAD = 0.2; // seconds of audio scheduled in advance
const LATE = 0.1; // a click more than this late is skipped rather than played
const RESYNC = 0.05; // re-map clocks if they drift apart by more than this
let st = null;
let pumpTimer = null;
let nodes = [];

// Sounds: lowering = low tone, lifting = high tone, pauses = middle tone,
// remaining seconds inside a phase = soft click. A rep on the right side starts with a
// quick double blip instead of one long one, so you can hear which side you are on.
const PHASE_TONE = [523, 698, 880, 698];

const wallNow = () => performance.now() / 1000;

function play(freq, ms, t, vol) {
  const o = audio.beepAt(freq, ms, t, vol);
  if (o) {
    nodes.push({ o, t });
    o.onended = () => { nodes = nodes.filter((n) => n.o !== o); };
  }
}

function beatTime(n) {
  if (st.mode === 'beat') return st.t0 + (n * 60) / st.bpm;
  const per = st.beats.length;
  return st.t0 + cycleStart(st.plan, Math.floor(n / per)) + st.beats[n % per].offset;
}

// Offset from regular-clock seconds to audio-clock seconds, or null while the audio
// clock is not running (iOS may pause it; the schedule keeps going without sound).
function audioOffset(ctx) {
  if (!ctx || ctx.state !== 'running') return null;
  const off = ctx.currentTime - wallNow();
  if (st.offset == null || Math.abs(off - st.offset) > RESYNC) st.offset = off;
  return st.offset;
}

// Plays a sound at regular-clock time `wt` if the audio clock is running and it is not too late.
function playAt(ctx, off, freq, ms, wt, vol) {
  if (off == null) return;
  const t = wt + off;
  if (t < ctx.currentTime - LATE) return;
  play(freq, ms, Math.max(t, ctx.currentTime), vol);
}

function pump() {
  if (!st) return;
  const ctx = audio.context();
  const off = audioOffset(ctx);
  const horizon = wallNow() + LOOKAHEAD;
  // Lead-in: a quiet tick each second so you know it is counting down.
  while (st.leadNext < st.lead) {
    const i = st.leadNext;
    const t = st.leadStart + i;
    if (t > horizon) return;
    const last3 = i >= st.lead - 3;
    playAt(ctx, off, last3 ? 660 : 440, 90, t, last3 ? 0.25 : 0.12);
    st.leadNext++;
  }
  // One-off cues (switching sides), already sorted by time.
  while (st.cues.length && st.cues[0].t <= horizon) {
    const c = st.cues.shift();
    playAt(ctx, off, c.freq, c.ms, c.t, c.vol);
  }
  while (!st.endAt) {
    const n = st.next;
    if (st.mode === 'tempo' && st.plan.cycles && Math.floor(n / st.beats.length) >= st.plan.cycles) {
      st.endAt = st.t0 + st.plan.total;
      break;
    }
    const t = beatTime(n);
    if (t > horizon) break;
    if (st.mode === 'beat') {
      playAt(ctx, off, 1000, 50, t, 0.3);
    } else {
      const k = n % st.beats.length;
      const b = st.beats[k];
      if (k === 0 && cycleInfo(st.plan, Math.floor(n / st.beats.length)).side === 1) {
        const f = PHASE_TONE[b.phase];
        playAt(ctx, off, f, 60, t, 0.38);
        playAt(ctx, off, f, 60, t + 0.11, 0.38);
      } else if (b.first) playAt(ctx, off, PHASE_TONE[b.phase], b.phase === 0 && b.offset === 0 ? 150 : 110, t, b.offset === 0 ? 0.38 : 0.28);
      else playAt(ctx, off, 1500, 30, t, 0.14);
    }
    st.next++;
  }
  if (st.endAt && !st.endPlayed && st.endAt <= horizon) {
    st.endPlayed = true;
    playAt(ctx, off, 880, 160, st.endAt, 0.3);
    playAt(ctx, off, 880, 160, st.endAt + 0.22, 0.3);
    playAt(ctx, off, 1175, 380, st.endAt + 0.44, 0.3);
  }
}

// Unilateral side switch: a two-note chime when the first side is done, then a quiet
// tick each second of the pause (louder for the last 3), like the start delay.
function switchCues(plan, t0) {
  if (!plan.split) return [];
  const at = t0 + plan.target * plan.repLen;
  const cues = [
    { t: at, freq: 880, ms: 160, vol: 0.3 },
    { t: at + 0.2, freq: 1175, ms: 220, vol: 0.3 },
  ];
  for (let i = 1; i < plan.gap; i++) {
    const last3 = i >= plan.gap - 3;
    cues.push({ t: at + i, freq: last3 ? 660 : 440, ms: 90, vol: last3 ? 0.25 : 0.12 });
  }
  return cues;
}

// opts: { mode: 'tempo'|'beat', secs: [4 numbers], bpm, leadIn (sec), targetReps (0 = keep going),
//         sides: 'bilateral'|'unilateral'|'alternating', switchGap (sec between sides, unilateral) }
// targetReps counts per side.
// Call from a tap, so iOS lets the sound start.
export function start(opts) {
  stop();
  const ctx = audio.revive();
  if (!ctx) return false;
  const now = wallNow();
  const lead = Math.max(0, Math.round(opts.leadIn || 0));
  const tempo = opts.mode === 'tempo';
  const plan = tempo ? tempoPlan(opts.secs, { sides: opts.sides, targetReps: opts.targetReps || 0, switchGap: opts.switchGap }) : null;
  st = {
    mode: opts.mode,
    bpm: Math.min(240, Math.max(20, opts.bpm || 60)),
    secs: opts.secs,
    beats: tempo ? tempoBeatsInRep(opts.secs) : null,
    plan,
    cues: tempo ? switchCues(plan, now + lead) : [],
    lead,
    leadNext: 0,
    leadStart: now,
    t0: now + lead,
    next: 0,
    endAt: null,
    endPlayed: false,
    offset: null,
  };
  pump();
  pumpTimer = setInterval(pump, 25);
  return true;
}

export function stop() {
  clearInterval(pumpTimer);
  pumpTimer = null;
  const ctx = audio.context();
  const now = ctx ? ctx.currentTime : 0;
  // Silence clicks that were already scheduled for the next fraction of a second.
  for (const n of nodes) {
    if (n.t > now) {
      try { n.o.stop(); } catch {}
    }
  }
  nodes = [];
  st = null;
}

export function isRunning() {
  return !!st;
}

// Snapshot for the screen: lead-in countdown, or rep / phase progress.
export function status() {
  if (!st) return null;
  const now = wallNow();
  if (now < st.t0) return { stage: 'lead', leadRemaining: Math.ceil(st.t0 - now) };
  const elapsed = now - st.t0;
  const sided = st.plan && st.plan.sides !== 'bilateral';
  if (st.endAt && now >= st.endAt) return { stage: 'done', rep: st.plan.target, sided };
  if (st.mode === 'beat') {
    return { stage: 'run', mode: 'beat', beat: Math.floor((elapsed * st.bpm) / 60) + 1, bpm: st.bpm };
  }
  const pos = tempoPlanPosition(st.plan, elapsed);
  // 'done' from the timeline only shows in the instant before the end sound is scheduled.
  if (pos.stage === 'done') return { stage: 'done', rep: st.plan.target, sided };
  const base = { mode: 'tempo', sides: st.plan.sides, sided, targetReps: st.plan.target };
  if (pos.stage === 'switch') return { ...base, ...pos, switchLength: st.plan.gap };
  return { ...base, ...pos, phaseLength: st.secs[pos.phase] };
}

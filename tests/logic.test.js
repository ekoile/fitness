import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';

const settings = {
  unit: 'lb',
  roundIncrement: 5,
  deload: { weightPct: 10, repsPct: 0, setsPct: 50, durationPct: 0 },
  warmupScheme: [{ pct: 40, reps: 5 }, { pct: 60, reps: 3 }, { pct: 80, reps: 1 }],
  warmupRestSec: 60,
};
const bench = {
  id: 'b', name: 'Bench Press', trackWeight: true, trackReps: true, trackTime: false,
  sets: 4, reps: 6, weight: 155, duration: 0, restSec: 180, warmup: { mode: 'default' }, deloadOverride: null,
};

test('roundTo rounds to loadable increments', () => {
  assert.equal(L.roundTo(139.5, 5), 140);
  assert.equal(L.roundTo(61.4, 2.5), 62.5);
  assert.equal(L.roundTo(61.2, 2.5), 60);
  assert.equal(L.roundTo(61.234, 0), 61.23);
});

test('cycle week wraps 1→4→1 and week 4 is deload', () => {
  const start = new Date(2026, 8, 7); // Monday Sep 7 2026
  const at = (days) => L.cycleWeek(start, new Date(2026, 8, 7 + days), 1);
  assert.equal(at(0), 1);
  assert.equal(at(6), 1);
  assert.equal(at(7), 2);
  assert.equal(at(21), 4);
  assert.equal(at(27), 4);
  assert.equal(at(28), 1); // restarts automatically
  assert.equal(at(-1), 4); // before the start date
  assert.ok(L.isDeloadWeek(4));
  assert.ok(!L.isDeloadWeek(3));
});

test('cycleStartForWeek puts today in the chosen week', () => {
  const today = new Date(2026, 9, 3);
  for (const w of [1, 2, 3, 4]) {
    assert.equal(L.cycleWeek(L.cycleStartForWeek(w, today, 1), today, 1), w);
    assert.equal(L.cycleWeek(L.cycleStartForWeek(w, today, 0), today, 0), w);
  }
});

test('deload reduces by percentages; normal weeks unchanged', () => {
  assert.deepEqual(L.plannedTargets(bench, settings, false), { sets: 4, reps: 6, weight: 155, duration: 0 });
  assert.deepEqual(L.plannedTargets(bench, settings, true), { sets: 2, reps: 6, weight: 140, duration: 0 });
});

test('per-exercise deload override wins', () => {
  const ex = { ...bench, deloadOverride: { weightPct: 40, repsPct: 50, setsPct: 0, durationPct: 0 } };
  assert.deepEqual(L.plannedTargets(ex, settings, true), { sets: 4, reps: 3, weight: 95, duration: 0 });
});

test('deload never drops below one set / one rep', () => {
  const ex = { ...bench, sets: 1, reps: 1, deloadOverride: { weightPct: 0, repsPct: 90, setsPct: 90, durationPct: 0 } };
  const t = L.plannedTargets(ex, settings, true);
  assert.equal(t.sets, 1);
  assert.equal(t.reps, 1);
});

test('timed exercises deload duration rounded to 5s', () => {
  const plank = { ...bench, trackWeight: false, trackReps: false, trackTime: true, weight: 0, reps: 0, duration: 60, deloadOverride: { weightPct: 0, repsPct: 0, setsPct: 0, durationPct: 33 } };
  assert.equal(L.plannedTargets(plank, settings, true).duration, 40);
});

test('warm-ups follow default, custom and off schemes', () => {
  assert.deepEqual(L.warmupSets(bench, settings, 155).map((w) => [w.weight, w.reps]), [[60, 5], [95, 3], [125, 1]]);
  const custom = { ...bench, warmup: { mode: 'custom', scheme: [{ pct: 50, reps: 8 }] } };
  assert.deepEqual(L.warmupSets(custom, settings, 200).map((w) => w.weight), [100]);
  assert.deepEqual(L.warmupSets({ ...bench, warmup: { mode: 'off' } }, settings, 155), []);
  assert.deepEqual(L.warmupSets({ ...bench, trackWeight: false }, settings, 155), []);
});

test('session build: warm-ups use the deloaded working weight', () => {
  const day = { id: 'd', name: 'Push', exercises: [bench] };
  const s = L.buildSession(day, settings, { week: 4, deload: true });
  const sets = s.exercises[0].sets;
  assert.equal(sets.filter((x) => x.type === 'warmup').length, 3);
  assert.equal(sets.filter((x) => x.type === 'working').length, 2);
  assert.equal(sets[3].weight, 140);
  assert.equal(sets[2].weight, 110); // 80% of 140 = 112 → 110
  assert.equal(sets[0].restSec, 60);
  assert.equal(sets[3].restSec, 180);
});

test('weight + time exercise records both', () => {
  const carry = { ...bench, name: 'Farmer Carry', trackReps: false, trackTime: true, duration: 40, warmup: { mode: 'off' } };
  const ex = L.buildSessionExercise(carry, settings, false);
  assert.equal(ex.sets[0].weight, 155);
  assert.equal(ex.sets[0].duration, 40);
  assert.equal(ex.sets[0].reps, null);
});

test('rotation picks the next day after the last session', () => {
  const days = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(L.nextDayId(days, []), 'a');
  const sessions = [
    { dayId: 'a', startedAt: '2026-10-01T10:00:00Z' },
    { dayId: 'c', startedAt: '2026-10-02T10:00:00Z' },
  ];
  assert.equal(L.nextDayId(days, sessions), 'a');
  assert.equal(L.nextDayId(days, sessions.slice(0, 1)), 'b');
});

test('lastPerformance finds the most recent matching exercise', () => {
  const mk = (id, at, w) => ({ id, startedAt: at, exercises: [{ name: 'bench press', sets: [{ done: true, type: 'working', weight: w, reps: 5 }] }] });
  const sessions = [mk('1', '2026-09-01T10:00:00Z', 100), mk('2', '2026-09-05T10:00:00Z', 110)];
  assert.equal(L.lastPerformance(sessions, 'Bench Press').session.id, '2');
  assert.equal(L.lastPerformance(sessions, 'Bench Press', '2').session.id, '1');
});

test('duration parse/format', () => {
  assert.equal(L.formatDuration(90), '1:30');
  assert.equal(L.parseDuration('1:30'), 90);
  assert.equal(L.parseDuration('45'), 45);
  assert.equal(L.parseDuration(''), null);
});

test('CSV: one row per done set, escaped, warm-ups labelled', () => {
  const s = {
    id: 's', startedAt: new Date(2026, 9, 3, 7, 5).toISOString(), week: 4, deload: true, dayName: 'Push',
    notes: 'Felt "great", slept 8h',
    exercises: [{
      name: 'Bench Press', trackWeight: true, trackReps: true, trackTime: false, notes: '=bad formula\nline 2',
      sets: [
        { type: 'warmup', done: true, weight: 60, reps: 5, duration: null, restSec: 60, planned: { weight: 60, reps: 5 } },
        { type: 'working', done: true, weight: 140, reps: 6, duration: null, restSec: 180, planned: { weight: 140, reps: 6 } },
        { type: 'working', done: false, weight: 140, reps: 6, duration: null, restSec: 180, planned: { weight: 140, reps: 6 } },
      ],
    }],
  };
  const csv = L.sessionsToCsv([s], 'lb');
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], L.CSV_HEADERS.join(','));
  assert.equal(csv.match(/2026-10-03,07:05/g).length, 2);
  assert.ok(lines[1].startsWith('2026-10-03,07:05,4,Yes,Push,Bench Press,W1,Warm-up,60,lb,5,,60,5,,60,'));
  assert.ok(csv.includes('"\'=bad formula\nline 2"'));
  assert.ok(csv.includes('"Felt ""great"", slept 8h"'));
});

test('backup round trip and validation', () => {
  const state = { settings, program: { days: [] }, sessions: [{ id: 'x' }] };
  const back = L.parseBackup(JSON.stringify(L.makeBackup(state)));
  assert.equal(back.sessions.length, 1);
  assert.throws(() => L.parseBackup('{"hello":1}'), /not a LiftLog backup/);
  assert.throws(() => L.parseBackup('nope'), /not valid JSON/);
});

test('progress metrics use working sets only', () => {
  const ex = { sets: [
    { type: 'warmup', done: true, weight: 300, reps: 1 },
    { type: 'working', done: true, weight: 100, reps: 10 },
    { type: 'working', done: true, weight: 110, reps: 5 },
  ] };
  assert.equal(L.metricValue(ex, 'topWeight'), 110);
  assert.equal(L.metricValue(ex, 'volume'), 1550);
  assert.equal(L.metricValue(ex, 'e1rm'), 133.3);
  assert.equal(L.metricValue(ex, 'totalReps'), 15);
});

test('parseTempo accepts common notations', () => {
  assert.deepEqual(L.parseTempo('3-1-2-0'), { text: '3-1-2-0', secs: [3, 1, 2, 0] });
  assert.deepEqual(L.parseTempo('3120'), { text: '3-1-2-0', secs: [3, 1, 2, 0] });
  assert.deepEqual(L.parseTempo('4 0 x 1'), { text: '4-0-X-1', secs: [4, 0, 1, 1] });
  assert.deepEqual(L.parseTempo('3/1/1'), { text: '3-1-1-0', secs: [3, 1, 1, 0] });
  assert.equal(L.parseTempo(''), null);
  assert.equal(L.parseTempo('0-0-0-0'), null);
  assert.equal(L.parseTempo('fast'), null);
  assert.equal(L.parseTempo('1-2-3-4-5'), null);
});

test('tempo beats: one click per second, first of each phase marked, zero phases skipped', () => {
  const beats = L.tempoBeatsInRep([3, 0, 2, 1]);
  assert.deepEqual(beats.map((b) => [b.offset, b.phase, b.first]), [
    [0, 0, true], [1, 0, false], [2, 0, false], [3, 2, true], [4, 2, false], [5, 3, true],
  ]);
});

test('tempoPosition tracks rep and phase', () => {
  const secs = [3, 1, 2, 0];
  assert.deepEqual(L.tempoPosition(secs, 0.5), { rep: 0, phase: 0, phaseElapsed: 0.5, phaseRemaining: 2.5 });
  assert.equal(L.tempoPosition(secs, 3.2).phase, 1);
  assert.equal(L.tempoPosition(secs, 4.5).phase, 2);
  const p = L.tempoPosition(secs, 6.5);
  assert.equal(p.rep, 1);
  assert.equal(p.phase, 0);
});

test('tempo is copied into sessions, unchanged by deload, and exported to CSV', () => {
  const ex = { ...bench, tempo: '3-1-2-0' };
  const s = L.buildSession({ id: 'd', name: 'Push', exercises: [ex] }, settings, { week: 4, deload: true });
  assert.equal(s.exercises[0].tempo, '3-1-2-0');
  s.exercises[0].sets.forEach((x) => { x.done = true; });
  const csv = L.sessionsToCsv([s], 'lb');
  const [head, row] = csv.split('\r\n');
  const cols = head.split(',');
  assert.equal(row.split(',')[cols.indexOf('Tempo')], '3-1-2-0');
});

test('normalizeSides defaults unknown values to bilateral', () => {
  assert.equal(L.normalizeSides(undefined), 'bilateral');
  assert.equal(L.normalizeSides('nonsense'), 'bilateral');
  assert.equal(L.normalizeSides('alternating'), 'alternating');
  assert.equal(L.sidesLabel('unilateral'), 'Unilateral');
});

test('bilateral plan: one movement per rep, same as before', () => {
  const plan = L.tempoPlan([2, 0, 1, 0], { sides: 'bilateral', targetReps: 8 });
  assert.equal(plan.cycles, 8);
  assert.equal(plan.total, 24);
  const p = L.tempoPlanPosition(plan, 3.5);
  assert.equal(p.rep, 1);
  assert.equal(p.side, null);
  assert.equal(L.tempoPlanPosition(plan, 24).stage, 'done');
});

test('alternating plan: twice as many movements, counted per side', () => {
  const plan = L.tempoPlan([2, 0, 1, 0], { sides: 'alternating', targetReps: 8 });
  assert.equal(plan.cycles, 16); // 8 reps on each side
  assert.equal(plan.total, 48);
  const at = (t) => { const p = L.tempoPlanPosition(plan, t); return [p.stage, p.rep, p.side, p.completed]; };
  assert.deepEqual(at(0.5), ['run', 0, 0, 0]); // rep 1, left
  assert.deepEqual(at(3.5), ['run', 0, 1, 0]); // rep 1, right
  assert.deepEqual(at(6.5), ['run', 1, 0, 1]); // rep 2, left; one full rep done
  assert.deepEqual(at(47.5), ['run', 7, 1, 7]); // rep 8, right: the counter no longer stops halfway
  assert.equal(L.tempoPlanPosition(plan, 24).stage, 'run'); // the old halfway stop
  assert.equal(L.tempoPlanPosition(plan, 48).stage, 'done');
});

test('alternating with no rep target keeps alternating', () => {
  const plan = L.tempoPlan([1, 0, 1, 0], { sides: 'alternating' });
  assert.equal(plan.total, 0);
  const p = L.tempoPlanPosition(plan, 101);
  assert.equal(p.stage, 'run');
  assert.equal(p.side, 0); // movement 50 → left
  assert.equal(p.rep, 25);
});

test('unilateral plan: all reps on the left, a pause, then all on the right', () => {
  const plan = L.tempoPlan([2, 0, 1, 0], { sides: 'unilateral', targetReps: 3, switchGap: 5 });
  assert.equal(plan.cycles, 6);
  assert.equal(plan.total, 23); // 9s left + 5s switch + 9s right
  assert.equal(L.cycleStart(plan, 2), 6);
  assert.equal(L.cycleStart(plan, 3), 14); // right side starts after the pause
  const at = (t) => L.tempoPlanPosition(plan, t);
  assert.deepEqual([at(7).rep, at(7).side], [2, 0]);
  const sw = at(10);
  assert.equal(sw.stage, 'switch');
  assert.equal(sw.side, 1);
  assert.equal(sw.completed, 3);
  assert.equal(sw.switchRemaining, 4);
  assert.deepEqual([at(14.5).stage, at(14.5).rep, at(14.5).side, at(14.5).completed], ['run', 0, 1, 0]);
  assert.deepEqual([at(22.5).rep, at(22.5).side], [2, 1]);
  assert.equal(at(23).stage, 'done');
});

test('unilateral without a rep target just counts reps', () => {
  const plan = L.tempoPlan([2, 0, 1, 0], { sides: 'unilateral', switchGap: 5 });
  assert.equal(plan.split, false);
  const p = L.tempoPlanPosition(plan, 10);
  assert.deepEqual([p.stage, p.rep, p.side], ['run', 3, null]);
});

test('sides are copied into sessions and exported to CSV', () => {
  const ex = { ...bench, sides: 'alternating' };
  const s = L.buildSession({ id: 'd', name: 'Push', exercises: [ex, bench] }, settings, { week: 1, deload: false });
  assert.equal(s.exercises[0].sides, 'alternating');
  assert.equal(s.exercises[1].sides, 'bilateral');
  s.exercises.forEach((e) => e.sets.forEach((x) => { x.done = true; }));
  const lines = L.sessionsToCsv([s], 'lb').trim().split('\r\n');
  const col = lines[0].split(',').indexOf('Sides');
  assert.ok(col > 0);
  assert.equal(lines[1].split(',')[col], 'Alternating');
  assert.equal(lines.at(-1).split(',')[col], 'Bilateral');
});

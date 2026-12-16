import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exactClock, measurementAt, parseClock, plotPoints, visiblePoints, windowRange } from '../src/chart-data.ts';
import { activityLevel } from '../src/format.ts';
import { scrollIntent } from '../src/navigation.ts';
import { newPlan, stepCount, template, timedSeconds } from '../src/workout-model.ts';

test('exact elapsed-time windows and zoom are bounded to the recording', () => {
  assert.equal(parseClock('01:40:00'), 6000);
  assert.equal(parseClock('01:75:00'), null);
  assert.equal(exactClock(6000), '01:40:00');
  assert.deepEqual(windowRange(5900, 200, 7200), [5900, 6100]);
  assert.deepEqual(windowRange(-50, 100, 7200), [0, 100]);
  assert.deepEqual(windowRange(7190, 100, 7200), [7100, 7200]);
});

test('downsampling preserves a one-second spike, recording gaps and native values', () => {
  const points = Array.from({ length: 7201 }, (_, x) => ({ x, y: x === 6000 ? 190 : 130 }));
  points.splice(3000, 120);
  const raw = plotPoints({ id: 'hr', name: 'HR', unit: 'bpm', color: '', points }, 'activity');
  const sampled = visiblePoints(raw, [0, 7200], false, 300);
  assert(sampled.some(([x, y]) => x === 6000 && y === 190));
  assert(sampled.some(([, y]) => y === null));
  assert(sampled.length < 1400);
  assert.equal(measurementAt(raw, 6000), 190);
  assert.equal(measurementAt(raw, 3050), null);
});

test('hypnogram preserves measured stages and leaves gaps unfilled', () => {
  const points = [{ x: 0, y: 1 }, { x: 1200, y: 1 }, { x: 1200, y: 0, break: true }, { x: 1800, y: 3 }, { x: 3600, y: 3 }];
  const raw = plotPoints({ id: 'stage', name: 'Stage', unit: '', color: '', points, step: true }, 'sleep');
  assert.equal(measurementAt(raw, 600, true), 1);
  assert.equal(measurementAt(raw, 1500, true), null);
  assert.equal(measurementAt(raw, 1800, true), 3);
  assert.deepEqual(visiblePoints(raw, [0, 3600], true, 1), raw);
});

test('small and alternating scroll deltas do not toggle mobile navigation', () => {
  assert.deepEqual(scrollIntent(60, 75, 0), { effort: 15 });
  assert.deepEqual(scrollIntent(75, 72, 15), { effort: -3 });
  assert.deepEqual(scrollIntent(60, 76, 15), { effort: 0, hidden: true });
  assert.deepEqual(scrollIntent(76, 50, 0), { effort: 0, hidden: false });
  assert.deepEqual(scrollIntent(16, -3, 0), { effort: 0, hidden: false });
});

test('activity levels distinguish zero measured steps from missing data', () => {
  assert.deepEqual([null, 0, 2999, 3000, 7000, 10000].map(activityLevel), [0, 1, 1, 2, 3, 4]);
});

test('planner templates retain nested conditions and sport-specific defaults', () => {
  const interval = template(true);
  assert.equal(stepCount(interval), 5);
  assert.equal(timedSeconds(interval), null);
  assert.equal(timedSeconds(template(false)), 2400);
  assert.equal(newPlan('2026-01-01', 'swimming').workout?.pool_length, 25);
  assert.equal(newPlan('2026-01-01', 'training').workout?.steps[1].steps?.[0].duration.type, 'reps');
});

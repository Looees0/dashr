import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { MIN_SPIKE_SPACING } from '../src/cubePieces.ts';
import { generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import type { LevelPart } from '../src/levelParts.ts';
import {
  D_JUMP,
  GRAVITY,
  JUMP_VELOCITY,
  PHYSICS_DT,
  SCROLL_SPEED,
  T_AIR,
  EMPTY_WORLD,
  createPlayer,
  stepPlayer,
} from '../src/physics.ts';
import { seededRandom } from './synth.ts';

function analysisOf(events: BeatEvent[], duration: number, energy: (time: number) => number): AudioAnalysis {
  const sections = [];
  for (let start = 0; start < duration; start += 2) {
    sections.push({ start, end: Math.min(duration, start + 2), energy: energy(start) });
  }
  return { duration, events: events.sort((a, b) => a.time - b.time), sections };
}

/** A single cube part, for tests about the cube's own patterns. */
const cubeOnly = (duration: number, speed: LevelPart['speed'] = 1): LevelPart[] => [
  { start: 0, end: duration, mode: 'cube', speed },
];

const steady = (band: BeatEvent['band'], period: number, duration = 60): BeatEvent[] =>
  Array.from({ length: Math.floor(duration / period) }, (_, i) => ({ time: i * period, band, strength: 1 }));

function assertSpacing(level: Level): void {
  for (let i = 1; i < level.spikes.length; i++) {
    const gap = level.spikes[i].x - level.spikes[i - 1].x;
    assert.ok(gap >= 1.15 * D_JUMP - 1e-9, `spikes ${i - 1} and ${i} are ${gap} apart`);
  }
  for (const list of [level.blocks, level.roofs, level.pits]) {
    list.forEach(({ x0, x1 }, i) => {
      assert.ok(x1 > x0 && x1 < Infinity, `item ${i} spans ${x0} to ${x1}`);
      if (i > 0) assert.ok(x0 >= list[i - 1].x1 - 1e-9, `item ${i} overlaps`);
    });
  }
}

test('jump constants match the simulated jump', () => {
  assert.equal(T_AIR, (2 * JUMP_VELOCITY) / GRAVITY);
  assert.equal(D_JUMP, SCROLL_SPEED * T_AIR);
  const cube = createPlayer();
  let steps = 0;
  do stepPlayer(cube, ++steps * PHYSICS_DT * SCROLL_SPEED, steps === 1, EMPTY_WORLD);
  while (!cube.grounded);
  assert.ok(Math.abs(steps * PHYSICS_DT - T_AIR) <= PHYSICS_DT);
});

test('every move is made on a beat, and every spike is under the top of a jump', () => {
  for (const period of [0.5, 0.35, 0.2]) {
    const analysis = analysisOf([...steady('bass', period), ...steady('mid', 1.5 * period)], 60, () => 1);
    const level = generateLevel(analysis, cubeOnly(60));
    const beats = new Set(analysis.events.map((event) => event.time));
    // Two hits that nearly coincide count as one beat, at the time of the first.
    for (const { time } of level.route) assert.ok(beats.has(time), `${time} is not a beat`);
    const jumps = level.route.filter(({ kind }) => kind === 'spike').map(({ time }) => time * SCROLL_SPEED + D_JUMP / 2);
    assert.equal(level.spikes.length, jumps.length);
    level.spikes.forEach(({ x }, i) => assert.ok(Math.abs(x - jumps[i]) < 1e-9));
  }
});

test('bass denser than a jump climbs instead of making spike walls', () => {
  for (const period of [0.4, 0.3, 0.2, 0.11]) {
    const level = generateLevel(analysisOf(steady('bass', period), 60, () => 1), cubeOnly(60));
    assertSpacing(level);
    assert.ok(level.blocks.some((b) => b.top >= 3), `nothing high at ${period}s`);
    assert.ok(level.blocks.length > level.spikes.length);
  }
});

test('any beat pattern can be finished, even with sloppy timing', () => {
  let beats = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const random = seededRandom(seed);
    const duration = 20 + random() * 40;
    const meanGap = 0.1 + random() * 0.8;
    const events: BeatEvent[] = [];
    for (let time = 0; time < duration; time += 0.02 + random() * 2 * meanGap) {
      events.push({ time, band: random() < 0.5 ? 'bass' : 'mid', strength: 0.1 + 0.9 * random() });
    }
    const level = generateLevel(analysisOf(events, duration, () => random()));
    beats += level.beats.length;
    assertSpacing(level);
    assert.equal(simulateRoute(level, () => 0), null, `seed ${seed} fails with perfect timing`);
    for (let run = 0; run < 5; run++) {
      // One error per move, not a new one every step.
      const errors: number[] = [];
      const failure = simulateRoute(level, (i) => (errors[i] ??= (random() - 0.5) * 0.08));
      assert.equal(failure, null, `seed ${seed} fails at ${failure}s with +/-40 ms errors`);
    }
  }
  assert.ok(beats > 5000);
});

test('levels are deterministic', () => {
  const make = () => generateLevel(analysisOf([...steady('bass', 0.47), ...steady('mid', 0.71)], 60, () => 0.8));
  assert.deepEqual(make(), make());
});

test('spacing rule is 1.15 jumps', () => {
  assert.equal(MIN_SPIKE_SPACING, 1.15 * D_JUMP);
});

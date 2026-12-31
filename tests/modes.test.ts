import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import { GameEngine } from '../src/gameEngine.ts';
import { findPortalFailure, generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import type { LevelPart } from '../src/levelParts.ts';
import {
  CEILING,
  EMPTY_WORLD,
  PHYSICS_DT,
  SCROLL_SPEED,
  T_AIR,
  WAVE_RADIUS,
  createPlayer,
  modeAt,
  stepPlayer,
} from '../src/physics.ts';
import type { Mode, Obstacles, PlayerState } from '../src/physics.ts';
import { buildTimeline, positionAt, speedAt } from '../src/timeline.ts';
import { seededRandom } from './synth.ts';

/** Calm verses and loud choruses, with drums throughout. */
function song(duration: number, isLoud: (time: number) => boolean, beat = 0.47): AudioAnalysis {
  const sections = [];
  for (let start = 0; start < duration; start += 2) {
    sections.push({ start, end: Math.min(duration, start + 2), energy: isLoud(start) ? 1 : 0.4 });
  }
  const events: BeatEvent[] = [];
  for (let i = 0; i * beat < duration; i++) {
    events.push({ time: i * beat, band: i % 2 ? 'mid' : 'bass', strength: 1 });
    if (i % 4 === 3) events.push({ time: (i + 0.5) * beat, band: 'mid', strength: 0.8 });
  }
  return { duration, events, sections };
}
const verseChorus = () => song(120, (t) => (t >= 24 && t < 52) || (t >= 72 && t < 104));

/** Runs a player at 1x from x = 0 and returns its state at every step. */
function run(world: Partial<Obstacles>, seconds: number, isHeld: (time: number) => boolean, start = {}) {
  const player: PlayerState = { ...createPlayer(), ...start };
  const full = { ...EMPTY_WORLD, ...world };
  const states: PlayerState[] = [];
  for (let step = 1; step * PHYSICS_DT <= seconds; step++) {
    const time = step * PHYSICS_DT;
    stepPlayer(player, time * SCROLL_SPEED, isHeld(time), full);
    states.push({ ...player });
  }
  return states;
}
const flying = (mode: Mode, y: number) => [{ modes: [{ x: 0, mode }] }, { mode, y, grounded: false }] as const;

test('position is continuous across speed changes and a pure function of time', () => {
  const timeline = buildTimeline([
    { time: 0, speed: 10 },
    { time: 4, speed: 15 },
    { time: 6, speed: 20 },
  ]);
  assert.equal(positionAt(timeline, 4), 40);
  assert.equal(positionAt(timeline, 6), 70);
  assert.equal(positionAt(timeline, 7), 90);
  assert.equal(positionAt(timeline, -1), -10);
  assert.ok(Math.abs(positionAt(timeline, 4 - 1e-9) - 40) < 1e-6);
  assert.equal(speedAt(timeline, 5.9), 15);
});

test('portals sit on the drops, in the mode and speed of the part they open', () => {
  const analysis = verseChorus();
  const level = generateLevel(analysis);
  assert.deepEqual(level, generateLevel(analysis));
  for (const drop of [24, 52, 72, 104]) {
    const portal = level.portals.find(({ time }) => Math.abs(time - drop) < 0.5);
    assert.ok(portal, `no portal near ${drop}`);
    assert.equal(portal.x, positionAt(level.timeline, portal.time));
    assert.equal(modeAt(level.modes, portal.x), portal.mode);
    assert.equal(speedAt(level.timeline, portal.time), portal.speed * SCROLL_SPEED);
  }
  assert.deepEqual(new Set(level.parts.map((part) => part.mode)), new Set(['cube', 'ship', 'wave', 'ball']));
  assert.deepEqual(new Set(level.parts.map((part) => part.speed)), new Set([1, 1.5, 2]));
  assert.deepEqual([level.parts[0].mode, level.parts[0].speed], ['cube', 1]);
  assert.ok(level.pads.length > 0 && level.orbs.length > 0 && level.tunnels.length > 0);
  assert.ok(level.saws.length + level.pillars.length > 0);
  assert.ok(level.route.every(({ kind, time }) => time > 7 || (kind !== 'orb' && kind !== 'pad')));
});

test('parts cover the song without gaps, however it is built', () => {
  for (let seed = 1; seed <= 200; seed++) {
    // Easy has one mode fewer to choose from.
    const difficulty = seed % 2 ? 'easy' : 'normal';
    const random = seededRandom(seed);
    const duration = 5 + random() * 200;
    const levels = Array.from({ length: Math.ceil(duration / 2) }, () => random());
    const parts = planParts(song(duration, (t) => levels[Math.floor(t / 14)] > 0.5), DIFFICULTY_SETTINGS[difficulty]);
    assert.equal(parts[0].start, 0);
    assert.equal(parts.at(-1)?.end, duration);
    for (let i = 1; i < parts.length; i++) {
      assert.equal(parts[i].start, parts[i - 1].end);
      assert.ok(parts[i].end - parts[i].start > 3, `seed ${seed}: part ${i} is too short`);
      assert.notEqual(parts[i].mode, parts[i - 1].mode);
    }
  }
});

test('every mode, at every speed and in every order, can be finished from any portal entry', () => {
  const modes: Mode[] = ['cube', 'ship', 'wave', 'ball'];
  const speeds = [1, 1.5, 2] as const;
  for (let seed = 1; seed <= 60; seed++) {
    const random = seededRandom(seed);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const parts: LevelPart[] = [{ start: 0, end: 10, mode: 'cube', speed: 1 }];
    while (parts.length < 6) {
      const { end } = parts[parts.length - 1];
      parts.push({ start: end, end: end + 7 + random() * 6, mode: pick(modes), speed: pick(speeds) });
    }
    const analysis = song(parts[5].end, () => true, 0.25 + random() * 0.5);
    const level = generateLevel(analysis, parts);
    assert.ok(level.beats.length > 20, `seed ${seed} is nearly empty`);
    assert.equal(findPortalFailure(level), null);
    for (let attempt = 0; attempt < 5; attempt++) {
      const errors: number[] = [];
      const failure = simulateRoute(level, (i) => (errors[i] ??= (random() - 0.5) * 0.08));
      assert.equal(failure, null, `seed ${seed} fails at ${failure}`);
    }
  }
});

test('ground spikes keep 1.15 jumps apart at the speed they are met', () => {
  for (const speed of [1, 1.5, 2] as const) {
    const parts: LevelPart[] = [{ start: 0, end: 60, mode: 'cube', speed }];
    const { spikes } = generateLevel(song(60, () => true, 0.5), parts);
    assert.ok(spikes.length > 3);
    for (let i = 1; i < spikes.length; i++) {
      const gap = spikes[i].x - spikes[i - 1].x;
      assert.ok(gap >= 1.15 * T_AIR * speed * SCROLL_SPEED - 1e-6, `${speed}x: ${gap}`);
    }
  }
});

test('the wave flies at exactly 45 degrees and slides along the corridor', () => {
  const states = run(...withHold(flying('wave', 3.5), 0.3, () => true));
  const [a, b] = [states[10], states[60]];
  assert.ok(Math.abs(b.y - a.y - (b.x - a.x)) < 1e-9);
  const top = run(...withHold(flying('wave', 3.5), 2, () => true)).at(-1);
  assert.ok(top && !top.dead);
  assert.ok(Math.abs(top.y + 0.5 - (CEILING - WAVE_RADIUS)) < 1e-9);
});

test('the wave dies on a tunnel wall but not beside it', () => {
  const tunnels = [[{ x: 0, floor: 3, ceiling: 5 }, { x: 60, floor: 3, ceiling: 5 }]];
  const [world, start] = flying('wave', 3.5);
  const zigzag = run({ ...world, tunnels }, 2, (t) => t % 0.08 < 0.04, start);
  assert.equal(zigzag.at(-1)?.dead, false);
  const straight = run({ ...world, tunnels }, 2, () => true, start);
  const death = straight.find((state) => state.dead);
  assert.ok(death && Math.abs(death.y + 0.5 - (5 - WAVE_RADIUS)) < 0.06);
});

test('the ship accelerates smoothly, rests on surfaces, and dies on walls and saws', () => {
  const [world, start] = flying('ship', 3.5);
  const up = run(world, 0.2, () => true, start);
  for (let i = 1; i < up.length; i++) assert.ok(up[i].vy > up[i - 1].vy && up[i].vy - up[i - 1].vy < 0.2);
  assert.equal(run(world, 2, () => true, start).at(-1)?.y, CEILING - 1);
  assert.equal(run(world, 2, () => false, start).at(-1)?.y, 0);

  const pillars = [{ x0: 12, x1: 14, y0: 0, y1: 3 }];
  assert.equal(run({ ...world, pillars }, 2, () => false, start).at(-1)?.dead, true);
  assert.equal(run({ ...world, pillars }, 2, () => true, start).at(-1)?.dead, false);
  const saws = [{ x: 12, y: 0, r: 1 }];
  assert.equal(run({ ...world, saws }, 2, () => false, start).at(-1)?.dead, true);
});

test('a pad launches higher than a jump, by itself and only once', () => {
  const heights = run({ pads: [{ x: 5, y: 0 }] }, 2, () => false).map((state) => state.y);
  const jump = run({}, 0.5, (t) => t < 0.05).map((state) => state.y);
  assert.ok(Math.max(...heights) > 1.8 * Math.max(...jump));
  assert.equal(heights.at(-1), 0);
});

test('an orb needs a fresh press in mid-air', () => {
  const orbs = [{ x: 5 + 0.25 * SCROLL_SPEED, y: 2.5 }];
  const jumpAt = 5 / SCROLL_SPEED;
  const peak = (isHeld: (sinceJump: number) => boolean) =>
    run({ orbs }, jumpAt + 0.36, (t) => isHeld(t - jumpAt)).at(-1)?.y ?? 0;
  assert.ok(peak((t) => t > 0 && (t < 0.05 || t > 0.25)) > 2, 'a press at the orb jumps');
  assert.ok(peak((t) => t > 0 && (t < 0.05 || t > 0.08)) > 2, 'a slightly early press waits for the orb');
  assert.ok(peak((t) => t > 0) < 1, 'holding on from the ground does not');
  assert.ok(peak((t) => t > 0 && t < 0.05) < 1, 'no press, no jump');
});

test('the live game stays locked to the audio through speed and mode changes', () => {
  const level = generateLevel(verseChorus());
  // Without obstacles, so that nobody has to steer.
  const empty: Level = { ...level, ...EMPTY_WORLD, modes: level.modes };
  const music = { currentTime: 3, start: 0, play(when: number) { this.start = when; }, stop() {} };
  const engine = new GameEngine(empty, music);
  engine.start();
  const random = seededRandom(5);
  while (music.currentTime < 118) {
    music.currentTime += random() < 0.02 ? 0.6 : 0.004 + random() * 0.03; // Uneven, with hitches.
    engine.update();
    const view = engine.view();
    assert.equal(view.status, 'running');
    const time = music.currentTime - music.start;
    assert.equal(view.x, positionAt(level.timeline, time));
    const part = level.parts.find(({ end }) => time < end - PHYSICS_DT);
    if (part && time > part.start + PHYSICS_DT) assert.equal(view.mode, part.mode);
  }
});

test('the wave remembers every corner of its zigzag', () => {
  const [{ modes }] = flying('wave', 0);
  const level = { ...generateLevel(song(6, () => true)), ...EMPTY_WORLD, modes: [{ ...modes[0], x: 5 }] };
  const music = { currentTime: 0, play() {}, stop() {} };
  const engine = new GameEngine(level, music);
  engine.start();
  for (let frame = 0; frame < 150; frame++) {
    music.currentTime += 1 / 60;
    if (frame > 80) engine.setJumpHeld(Math.floor(frame / 12) % 2 === 0);
    engine.update();
  }
  const { corners } = engine.view();
  assert.ok(corners.length >= 4);
  for (let i = 2; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const slope = Math.abs((b.y - a.y) / (b.x - a.x));
    // Touching the ground can happen up to one physics step after the corner.
    const slack = 1e-6 + (2 * PHYSICS_DT * SCROLL_SPEED) / (b.x - a.x);
    assert.ok(slope < slack || Math.abs(slope - 1) < slack, `slope ${slope}`);
  }
});

function withHold(
  [world, start]: ReturnType<typeof flying>,
  seconds: number,
  isHeld: (time: number) => boolean,
): Parameters<typeof run> {
  return [world, seconds, isHeld, start];
}

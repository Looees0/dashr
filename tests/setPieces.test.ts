import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { planDecor } from '../src/decor.ts';
import { DIFFICULTIES, DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import { findPortalFailure, generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import type { LevelPart } from '../src/levelParts.ts';
import { CUBE_PIECES, MAX_PHRASE, MIN_PHRASE, SHIP_PIECES, WAVE_PIECES, splitPhrases } from '../src/phrases.ts';
import type { PieceKind } from '../src/phrases.ts';
import { PHYSICS_DT, createPlayer, stepPlayer } from '../src/physics.ts';
import { positionAt } from '../src/timeline.ts';
import { seededRandom } from './synth.ts';

/** A drum loop with off-beat snares and some fills, louder every other 20 seconds. */
function groove(bpm: number, duration = 100): AudioAnalysis {
  const eighth = 30 / bpm;
  const events: BeatEvent[] = [];
  for (let i = 0; 0.1 + i * eighth < duration; i++) {
    const time = 0.1 + i * eighth;
    const beat = i / 2;
    if (i % 2 === 0) events.push({ time, band: beat % 2 ? 'mid' : 'bass', strength: beat % 4 === 0 ? 1 : 0.85 });
    else if (i % 4 === 3 || i % 32 > 20) events.push({ time, band: 'mid', strength: 0.6 });
  }
  const sections = [];
  for (let start = 0; start < duration; start += 2) {
    sections.push({ start, end: Math.min(duration, start + 2), energy: Math.floor(start / 20) % 2 ? 1 : 0.45 });
  }
  return { duration, events, sections };
}

const TEMPOS = [84, 97, 110, 120, 128, 140, 155, 174];
const levels = DIFFICULTIES.flatMap((difficulty) =>
  TEMPOS.map((bpm) => {
    const analysis = groove(bpm);
    return { difficulty, bpm, level: generateLevel(analysis, planParts(analysis, DIFFICULTY_SETTINGS[difficulty]), DIFFICULTY_SETTINGS[difficulty]) };
  }),
);
const of = (difficulty: string) => levels.filter((entry) => entry.difficulty === difficulty).map(({ level }) => level);

for (const difficulty of DIFFICULTIES) {
  test(`${difficulty}: every level can be finished, with uneven timing too, from any portal entry`, () => {
    for (const { bpm, level } of levels.filter((entry) => entry.difficulty === difficulty)) {
      assert.equal(findPortalFailure(level), null);
      for (let run = 0; run < 12; run++) {
        const random = seededRandom(run * 31 + bpm);
        const errors: number[] = [];
        const failure = simulateRoute(level, (i) => (errors[i] ??= run === 0 ? 0 : (random() - 0.5) * 0.08));
        assert.equal(failure, null, `${bpm} BPM, run ${run} fails at ${failure}`);
      }
    }
  });
}

test('no archetype comes twice in a row, and all of them get used', () => {
  for (const { difficulty, bpm, level } of levels) {
    level.pieces.forEach(({ kind }, i) => {
      if (i > 0) assert.notEqual(kind, level.pieces[i - 1].kind, `${difficulty} at ${bpm} BPM, piece ${i}`);
    });
  }
  for (const difficulty of DIFFICULTIES) {
    const used = new Set<PieceKind>(of(difficulty).flatMap(({ pieces }) => pieces.map(({ kind }) => kind)));
    // Easy has no wave parts, and never asks for two presses within 0.2 s, which orb chains need.
    const expected: PieceKind[] = difficulty === 'easy'
      ? [...CUBE_PIECES.filter((kind) => kind !== 'orbs'), ...SHIP_PIECES]
      : [...CUBE_PIECES, ...SHIP_PIECES, ...WAVE_PIECES];
    for (const kind of expected) if (kind !== 'spikes') assert.ok(used.has(kind), `${difficulty} has no ${kind}`);
  }
});

test('the same song and difficulty give the same level, other difficulties do not', () => {
  const analysis = groove(128);
  const make = (difficulty: (typeof DIFFICULTIES)[number]) =>
    generateLevel(analysis, planParts(analysis, DIFFICULTY_SETTINGS[difficulty]), DIFFICULTY_SETTINGS[difficulty]);
  for (const difficulty of DIFFICULTIES) assert.deepEqual(make(difficulty), make(difficulty));
  assert.notDeepEqual(make('easy').route, make('hard').route);
});

test('phrases have 4 to 8 beats and end on the strongest bass hit', () => {
  for (let count = 1; count < 60; count++) {
    const random = seededRandom(count);
    const pulses = Array.from({ length: count }, () => ({ isBass: random() < 0.5, strength: random() }));
    const phrases = splitPhrases(pulses);
    assert.deepEqual(phrases.flat(), pulses);
    for (const { length } of phrases) {
      assert.ok(length <= MAX_PHRASE && (length >= MIN_PHRASE || count < MIN_PHRASE), `${count}: ${length}`);
    }
  }
  const [first] = splitPhrases(Array.from({ length: 16 }, (_, i) => ({ isBass: i === 5, strength: 0.8 })));
  assert.equal(first.length, 6);
});

test('cube routes climb 3 to 6 blocks up, over pits, and always come back down', () => {
  for (const difficulty of DIFFICULTIES) {
    const tops = of(difficulty).flatMap(({ blocks }) => blocks.map(({ top }) => top));
    assert.ok(Math.max(...tops) >= 5 && Math.max(...tops) <= 6, `${difficulty}: ${Math.max(...tops)}`);
    assert.ok(new Set(tops).size >= 5, 'heights vary');
  }
  for (const { level } of levels) {
    const { pieces, blocks, pits, timeline } = level;
    for (const { kind, start, end } of pieces) {
      const isInside = ({ x0 }: { x0: number }) => x0 >= positionAt(timeline, start) && x0 <= positionAt(timeline, end);
      if (kind === 'bridge') assert.ok(Math.max(...blocks.filter(isInside).map(({ top }) => top)) >= 3);
      if (['bridge', 'pillars', 'orbs', 'pads', 'ceiling'].includes(kind)) {
        assert.equal(pits.filter(isInside).length, 1, `${kind} has no pit`);
      }
    }
  }
});

/** Where a cube that does nothing ends up after falling from `player`. */
function settle(level: Level, time: number, setUp: Partial<ReturnType<typeof createPlayer>>) {
  const step = Math.ceil(time / PHYSICS_DT) - 1;
  const player = { ...createPlayer(positionAt(level.timeline, step * PHYSICS_DT)), ...setUp };
  for (let i = 1; i <= 110 && !(i > 1 && player.grounded) && !player.dead; i++) {
    stepPlayer(player, positionAt(level.timeline, (step + i) * PHYSICS_DT), false, level);
  }
  return player;
}

test('every gravity portal turns the cube over onto a safe ceiling or floor', () => {
  let count = 0;
  for (const { level } of levels) {
    const flips = level.route.filter(({ kind }) => kind === 'flip');
    assert.equal(flips.length, level.gravity.length);
    level.gravity.forEach(({ x, gravity }, i) => {
      assert.ok(Math.abs(x - positionAt(level.timeline, flips[i].time)) < 1e-9);
      const roof = level.roofs.find(({ x0, x1 }) => x0 < x && x1 > x);
      assert.ok(roof);
      const landed = settle(level, flips[i].time, gravity > 0 ? { gravity: -1, y: roof.bottom - 1 } : {});
      assert.ok(landed.grounded && !landed.dead);
      assert.equal(landed.gravity, gravity);
      assert.equal(landed.y, gravity > 0 ? 0 : roof.bottom - 1);
      count++;
    });
    // Nobody is left hanging when a part ends.
    let gravity = 1;
    for (const { kind, time } of level.route) {
      if (kind === 'flip') gravity = -gravity;
      if (kind === 'orb' && level.orbs.some((orb) => orb.kind === 'blue' && Math.abs(orb.x - positionAt(level.timeline, time)) < 1e-9)) {
        gravity = -gravity;
      }
    }
    assert.equal(gravity, 1);
  }
  assert.ok(count > 20);
});

test('pink pads and orbs, blue orbs and diamonds are all in use', () => {
  const all = levels.map(({ level }) => level);
  assert.ok(all.some(({ pads }) => pads.some(({ kind }) => kind === 'pink')));
  for (const kind of ['yellow', 'pink', 'blue']) assert.ok(all.some(({ orbs }) => orbs.some((orb) => orb.kind === kind)), kind);
  assert.ok(all.some(({ diamonds }) => diamonds.length > 4));
});

test('a part that is too short for anything stays empty but valid', () => {
  const parts: LevelPart[] = [
    { start: 0, end: 3, mode: 'cube', speed: 1 },
    { start: 3, end: 5, mode: 'ship', speed: 1 },
    { start: 5, end: 7, mode: 'wave', speed: 1.5 },
    { start: 7, end: 10, mode: 'cube', speed: 2 },
  ];
  for (const difficulty of DIFFICULTIES) {
    const level = generateLevel(groove(120, 10), parts, DIFFICULTY_SETTINGS[difficulty]);
    assert.equal(simulateRoute(level, () => 0), null);
  }
});

test('arrows only point down where falling is safe, and decoration leaves the level alone', () => {
  let drops = 0;
  for (const { difficulty, bpm, level } of levels) {
    const before = structuredClone(level);
    const { arrows, hangings } = planDecor(level);
    assert.deepEqual(level, before);
    assert.ok(hangings.length > 0);
    for (const { x, direction } of arrows) {
      const deck = level.blocks.find(({ x1 }) => Math.abs(x1 + 1 - x) < 1e-9);
      if (direction !== 'down' || !deck) continue;
      // Runs along the deck and off its end without pressing anything.
      const start = { ...createPlayer(deck.x1 - 0.1), y: deck.top };
      let time = 0;
      while (positionAt(level.timeline, time) < start.x) time += PHYSICS_DT;
      for (let i = 1; i < 160 && !(i > 20 && start.grounded); i++) {
        stepPlayer(start, positionAt(level.timeline, time + i * PHYSICS_DT), false, level);
      }
      assert.ok(start.grounded && !start.dead, `${difficulty} at ${bpm} BPM: the arrow at ${x} leads to death`);
      drops++;
    }
  }
  assert.ok(drops > 50);
});

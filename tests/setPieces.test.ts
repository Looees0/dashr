import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { planDecor } from '../src/decor.ts';
import { DIFFICULTIES, DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import { findPortalFailure, generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import type { LevelPart } from '../src/levelParts.ts';
import { BALL_PIECES, CUBE_PIECES, MAX_PHRASE, MIN_PHRASE, SHIP_PIECES, WAVE_PIECES, splitPhrases } from '../src/phrases.ts';
import type { PieceKind } from '../src/phrases.ts';
import { CEILING, PHYSICS_DT, createPlayer, stepPlayer } from '../src/physics.ts';
import { positionAt } from '../src/timeline.ts';
import { seededRandom } from './synth.ts';

/** A drum loop with off-beat snares and some fills, louder every other 20 seconds. */
function groove(bpm: number, duration = 130): AudioAnalysis {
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

test('every archetype gets used', () => {
  for (const difficulty of DIFFICULTIES) {
    const used = new Set<PieceKind>(of(difficulty).flatMap(({ pieces }) => pieces.map(({ kind }) => kind)));
    // Easy has no wave parts, and never asks for two presses within 0.2 s, which orbs need. Its ball parts are gentle.
    const expected: PieceKind[] = difficulty === 'easy'
      ? [...CUBE_PIECES.filter((kind) => kind !== 'orbs' && kind !== 'launch'), ...SHIP_PIECES, ...BALL_PIECES.filter((kind) => kind !== 'crushers')]
      : [...CUBE_PIECES, ...SHIP_PIECES, ...WAVE_PIECES, ...BALL_PIECES];
    const missing = expected.filter((kind) => !used.has(kind));
    assert.deepEqual(missing, [], difficulty);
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
      if (['bridge', 'pillars', 'orbs', 'pads', 'ceiling', 'launch', 'drops'].includes(kind)) {
        assert.equal(pits.filter(isInside).length, 1, `${kind} has no pit`);
      }
    }
  }
});

/** Every piece of a kind in all levels, with the part of the level that belongs to it. */
function eachPiece(kind: PieceKind, check: (level: Level, x0: number, x1: number, start: number, end: number) => void): void {
  let count = 0;
  for (const { level } of levels) {
    for (const piece of level.pieces) {
      if (piece.kind !== kind) continue;
      check(level, positionAt(level.timeline, piece.start), positionAt(level.timeline, piece.end), piece.start, piece.end);
      count++;
    }
  }
  assert.ok(count >= 5, `only ${count} of ${kind}`);
}

test('launch: a pad throws the cube at an orb in mid-air, which lands it on a raised deck', () => {
  const pads = new Set<string>();
  const orbs = new Set<string>();
  eachPiece('launch', (level, x0, x1, start, end) => {
    const moves = level.route.filter(({ time }) => time >= start && time <= end);
    const pad = moves.findIndex(({ kind }) => kind === 'pad');
    assert.ok(pad >= 0 && moves[pad + 1].kind === 'orb');
    assert.ok(moves[pad + 1].time - moves[pad].time < 0.45);
    const orb = level.orbs.find(({ x }) => x > x0);
    const deck = level.blocks.find((block) => orb && block.x0 > orb.x);
    assert.ok(orb && deck && deck.top >= 1 && deck.bottom !== undefined && deck.x0 < x1);
    for (const item of level.pads) if (item.x > x0 && item.x < x1) pads.add(item.kind ?? 'yellow');
    for (const item of level.orbs) if (item.x > x0 && item.x < x1) orbs.add(item.kind ?? 'yellow');
  });
  assert.deepEqual([pads, orbs].map((kinds) => [...kinds].sort()), [['pink', 'yellow'], ['pink', 'yellow']]);
});

test('drops: ledge after ledge lands on the beat, with an arrow down at every edge', () => {
  const sizes = new Set<number>();
  eachPiece('drops', (level, x0, x1, start, end) => {
    const { arrows } = planDecor(level);
    const ledges = level.blocks.filter((block) => block.x0 >= x0 && block.x1 <= x1);
    const falls = ledges.filter(({ top, x1: edge }, i) => {
      const next = ledges[i + 1];
      const hasArrow = arrows.some(({ x, direction }) => direction === 'down' && Math.abs(x - edge - 1) < 1e-9);
      if (next ? next.top < top : true) {
        assert.ok(hasArrow, `no arrow at ${edge}`);
        if (next) sizes.add(top - next.top);
        return true;
      }
      return false;
    });
    assert.ok(falls.length >= 2, 'at least two tiers');
    // Each of them comes down on a beat; the marks of a beat are its touchdowns.
    assert.ok(level.beats.filter((time) => time > start && time <= end).length >= falls.length);
  });
  assert.ok(sizes.has(1) && sizes.has(2));
});

test('corridor: an upper deck follows the lower one closely, with room for a jump', () => {
  let steps = 0;
  eachPiece('corridor', (level, x0, x1) => {
    const inside = level.blocks.filter((block) => block.x0 >= x0 && block.x1 <= x1);
    const roofs = level.roofs.filter((roof) => roof.x0 >= x0 && roof.x1 <= x1 + 1);
    assert.ok(inside.length > 0 && roofs.length > 0);
    for (const block of inside) {
      const middle = (block.x0 + block.x1) / 2;
      const roof = roofs.find((item) => item.x0 <= middle && item.x1 >= middle);
      assert.ok(roof, 'covered all along');
      const room = roof.bottom - block.top;
      assert.ok(room >= 4 && room <= 5, `${room} blocks of room`);
    }
    for (let i = 1; i < roofs.length; i++) assert.ok(Math.abs(roofs[i].x0 - roofs[i - 1].x1) < 1e-9);
    steps += roofs.length - 1;
  });
  assert.ok(steps > 5, 'some of them have steps');
});

test('slalom: pillars from both sides, each with a ring in its gap, and islands in mid-air', () => {
  let turns = 0;
  let pairs = 0;
  eachPiece('slalom', (level, x0, x1) => {
    const pillars = level.pillars.filter((pillar) => pillar.x0 >= x0 - 1 && pillar.x1 <= x1 + 1);
    const { rings } = planDecor(level);
    pillars.forEach(({ x0: left, x1: right, y0, y1 }, i) => {
      assert.ok(y0 === 0 || y1 === CEILING);
      if (i > 0) pairs++;
      if (i > 0 && (y0 === 0) !== (pillars[i - 1].y0 === 0)) turns++;
      const ring = rings.find(({ x }) => x > left && x < right);
      assert.ok(ring);
      const gap = y0 === 0 ? ring.y - y1 : y0 - ring.y;
      assert.ok(gap >= 1.7, `only ${gap} from the ring to the pillar`);
    });
  });
  // On the fastest beats the ship can't always swing far enough for the next pillar.
  assert.ok(turns >= 0.85 * pairs, `${turns} of ${pairs} take turns`);
  let floating = 0;
  eachPiece('islands', (level, x0, x1) => {
    const islands = level.pillars.filter((pillar) => pillar.x0 >= x0 - 1.5 && pillar.x1 <= x1 + 1.5);
    assert.ok(islands.length > 0);
    floating += islands.filter(({ y0, y1 }) => y0 > 0 && y1 < CEILING).length;
  });
  assert.ok(floating > 20);
});

test('pieces of one kind differ: heights, slopes and colours', () => {
  const shapes = (kind: PieceKind) => {
    const seen = new Set<string>();
    eachPiece(kind, (level, x0, x1) => {
      seen.add(level.blocks.filter((block) => block.x0 >= x0 && block.x1 <= x1 + 1).map(({ top }) => top).join());
    });
    return seen.size;
  };
  for (const kind of ['stairs', 'bridge', 'pads', 'drops', 'corridor', 'platforms', 'terraces', 'crushers'] as const) {
    assert.ok(shapes(kind) >= 4, `${kind} comes in ${shapes(kind)} shapes`);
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

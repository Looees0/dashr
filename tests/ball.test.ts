import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crossingTime } from '../src/ballPieces.ts';
import { DIFFICULTIES, DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import { GameEngine } from '../src/gameEngine.ts';
import { findPortalFailure, generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import type { LevelPart } from '../src/levelParts.ts';
import { BALL_PIECES } from '../src/phrases.ts';
import { BED_HEIGHT, CEILING, EMPTY_WORLD, PHYSICS_DT, SCROLL_SPEED, createPlayer, stepPlayer } from '../src/physics.ts';
import type { Obstacles, PlayerState } from '../src/physics.ts';
import { positionAt } from '../src/timeline.ts';
import { randomSong } from './clearable.ts';
import { seededRandom } from './synth.ts';

const TOP = CEILING - 1;
const asBall: Partial<Obstacles> = { modes: [{ x: 0, mode: 'ball' }] };

/** Rolls a ball at 1x from x = 0 and returns its state at every step. */
function roll(world: Partial<Obstacles>, seconds: number, isHeld: (time: number) => boolean = () => false, start = {}) {
  const player: PlayerState = { ...createPlayer(), mode: 'ball', ...start };
  const states: PlayerState[] = [];
  for (let step = 1; step * PHYSICS_DT <= seconds; step++) {
    const time = step * PHYSICS_DT;
    stepPlayer(player, time * SCROLL_SPEED, isHeld(time), { ...EMPTY_WORLD, ...asBall, ...world });
    states.push({ ...player });
  }
  return states;
}
const last = <T>(items: T[]) => items[items.length - 1];
/** Times at which gravity turned over. */
const flipsOf = (states: PlayerState[]) =>
  states.flatMap(({ gravity }, i) => (i > 0 && gravity !== states[i - 1].gravity ? [(i + 1) * PHYSICS_DT] : []));

test('a press sends the ball from the floor to the ceiling at once, the next one back', () => {
  const states = roll({}, 2, (t) => (t > 0.2 && t < 0.25) || (t > 1 && t < 1.05));
  const [up, down] = flipsOf(states);
  assert.ok(Math.abs(up - 0.2) <= 2 * PHYSICS_DT && Math.abs(down - 1) <= 2 * PHYSICS_DT);
  const between = states.filter((_, i) => i * PHYSICS_DT > 0.65 && i * PHYSICS_DT < 0.99);
  assert.ok(between.every(({ y, grounded, gravity }) => y === TOP && grounded && gravity === -1));
  assert.deepEqual([last(states).y, last(states).gravity, last(states).dead], [0, 1, false]);
});

test('the crossing takes as long as the generator thinks', () => {
  const states = roll({}, 1, (t) => t > 0.2 && t < 0.25);
  const landing = (states.findIndex(({ landed, y }) => landed && y === TOP) + 1) * PHYSICS_DT;
  assert.ok(Math.abs(landing - flipsOf(states)[0] - crossingTime(TOP)) <= 2 * PHYSICS_DT);
});

test('holding on changes sides once; a press in mid-air counts on touchdown if it is still held', () => {
  assert.equal(flipsOf(roll({}, 2, (t) => t > 0.2)).length, 1);
  const pressAgain = (from: number, to: number) => (t: number) => (t > 0.2 && t < 0.25) || (t > from && t < to);
  const buffered = roll({}, 2, pressAgain(0.35, 0.9));
  const [, back] = flipsOf(buffered);
  const landing = (buffered.findIndex(({ landed }) => landed) + 1) * PHYSICS_DT;
  assert.equal(back, landing, 'on the very step it lands');
  assert.equal(flipsOf(roll({}, 2, pressAgain(0.35, 0.4))).length, 1, 'let go too early');
});

test('a button held since before the portal does nothing, a new press there does', () => {
  const modes = [{ x: 5, mode: 'ball' }] as const;
  const enter = (isHeld: (time: number) => boolean) => roll({ modes: [{ x: 0, mode: 'ship' }, ...modes] }, 2, isHeld, { mode: 'ship', y: 3 });
  const at = 5 / SCROLL_SPEED;
  assert.equal(flipsOf(enter((t) => t > 0.1)).length, 0);
  assert.equal(flipsOf(enter((t) => t > at)).length, 1);
  assert.equal(flipsOf(enter((t) => t < 0.1 || t > at + 0.1)).length, 1);
});

test('it spins forwards on the floor and the other way round on the ceiling', () => {
  const floor = roll({}, 1);
  floor.forEach(({ rotation }, i) => assert.ok(i === 0 || rotation > floor[i - 1].rotation));
  const ceiling = roll({}, 1, undefined, { gravity: -1, y: TOP });
  assert.ok(Math.abs(last(ceiling).rotation + last(floor).rotation) < 1e-9);
});

test('spike beds kill on their own side only, and a little inside their outline', () => {
  const beds = [{ x0: 10, x1: 14 }];
  const death = roll({ beds }, 2).find(({ dead }) => dead);
  assert.ok(death && death.x > 9.5 && death.x < 9.8);
  assert.ok(!last(roll({ beds }, 2, undefined, { gravity: -1, y: TOP })).dead);
  const hanging = [{ x0: 10, x1: 14, y: CEILING, flipped: true }];
  assert.ok(!last(roll({ beds: hanging }, 2)).dead);
  assert.ok(last(roll({ beds: hanging }, 2, undefined, { gravity: -1, y: TOP })).dead);
  // The tips are forgiving, on a platform's height as on the ground.
  const above = { ...createPlayer(12), mode: 'ball', grounded: false, y: BED_HEIGHT * 0.7 } as const;
  const touch = { ...above, y: BED_HEIGHT * 0.5 };
  for (const [player, dead] of [[above, false], [touch, true]] as const) {
    const state = { ...player };
    stepPlayer(state, 12.01, false, { ...EMPTY_WORLD, ...asBall, beds });
    assert.equal(state.dead, dead);
  }
});

test('platforms and hanging blocks hold the ball, and their sides kill it', () => {
  const blocks = [{ x0: 8, x1: 30, top: 2, bottom: 1.2 }];
  const roofs = [{ x0: 8, x1: 30, bottom: 6, top: 6.8 }];
  const wall = { blocks: [{ x0: 8, x1: 30, top: 2 }], roofs: [{ x0: 8, x1: 30, bottom: 6, top: 9 }] };
  assert.ok(last(roll(wall, 2)).dead, 'along the floor into a wall');
  assert.ok(last(roll(wall, 2, undefined, { y: TOP, gravity: -1 })).dead, 'along the ceiling into one');
  const inside = roll({ blocks: [{ ...blocks[0], x0: 0 }], roofs: [{ ...roofs[0], x0: 0 }] }, 2, (t) => t > 1.2 && t < 1.25, { y: 5, gravity: -1 });
  assert.deepEqual([inside[200].y, last(inside).y, last(inside).dead], [5, 2, false]);
});

/** A level whose middle is one long ball part. */
function ballLevel(seed: number, difficulty: (typeof DIFFICULTIES)[number], speed: LevelPart['speed'] = 1): Level {
  const parts: LevelPart[] = [
    { start: 0, end: 5, mode: 'cube', speed: 1 },
    { start: 5, end: 32, mode: 'ball', speed },
    { start: 32, end: 40, mode: 'cube', speed: 1 },
  ];
  return generateLevel({ ...randomSong(seed), duration: 40 }, parts, DIFFICULTY_SETTINGS[difficulty]);
}

for (const difficulty of DIFFICULTIES) {
  test(`${difficulty}: ball parts can be finished, keep their distance, and need every press`, () => {
    const kinds = new Set<string>();
    const { ballGap } = DIFFICULTY_SETTINGS[difficulty];
    for (let seed = 1; seed <= 24; seed++) {
      const level = ballLevel(seed, difficulty, ([1, 1.5, 2] as const)[seed % 3]);
      for (const { kind, mode } of level.pieces) if (mode === 'ball') kinds.add(kind);
      assert.equal(findPortalFailure(level), null);
      const random = seededRandom(seed);
      for (let run = 0; run < 4; run++) {
        const errors: number[] = [];
        assert.equal(simulateRoute(level, (i) => (errors[i] ??= run === 0 ? 0 : (random() - 0.5) * 0.08)), null, `seed ${seed}`);
      }

      const switches = level.route.filter(({ kind }) => kind === 'switch');
      switches.forEach(({ to, time }, i) => {
        assert.equal(to, i % 2 === 0 ? -1 : 1, 'the sides take turns');
        if (i > 0) assert.ok(time - switches[i - 1].time >= ballGap - 1e-9);
      });
      for (let i = 1; i < level.beds.length; i++) assert.ok(level.beds[i].x0 >= level.beds[i - 1].x0);

      // Terraces let you run along underneath, so only the others are sure to stop a ball that does nothing.
      if (!level.pieces.some(({ kind, mode }) => mode === 'ball' && kind !== 'terraces') || switches.length < 4) continue;
      const lazy = createPlayer(positionAt(level.timeline, 5));
      for (let step = Math.ceil(5 / PHYSICS_DT) + 1; step * PHYSICS_DT < 32; step++) {
        stepPlayer(lazy, positionAt(level.timeline, step * PHYSICS_DT), false, level);
      }
      assert.ok(lazy.dead, `seed ${seed} can be survived without a single press`);
    }
    const expected = BALL_PIECES.filter((kind) => kind !== 'crushers' || difficulty !== 'easy');
    assert.deepEqual([...kinds].sort(), expected.toSorted(), 'only easy goes without spiked walls');
  });
}

test('the live game plays a ball part like the solver, and saves checkpoints in it', () => {
  const level = ballLevel(3, 'normal');
  const music = { currentTime: 0, start: 0, play(when: number) { this.start = when; }, stop() {} };
  const engine = new GameEngine(level, music);
  engine.setPractice(true);
  engine.setAutoCheckpoints(true);
  engine.start();
  // Straight to the ball: the cube's jumps before it are not the point here.
  let next = 0;
  const seen = new Set<number>();
  while (music.currentTime - music.start < 31) {
    music.currentTime += 1 / 120;
    const time = music.currentTime - music.start;
    engine.setJumpHeld(level.route.some((jump) => jump.kind !== 'pad' && jump.kind !== 'flip' && time > jump.time && time < jump.time + 0.03));
    engine.update();
    const view = engine.view();
    assert.equal(view.status, 'running', `dies at ${time}`);
    if (time > 6 && time < 31) {
      assert.equal(view.mode, 'ball');
      seen.add(view.gravity);
      next++;
    }
  }
  assert.ok(next > 0);
  assert.deepEqual(seen, new Set([1, -1]));
  assert.ok(engine.view().checkpoints.some(({ player }) => player.mode === 'ball'));
});

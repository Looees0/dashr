import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followCamera } from '../src/camera.ts';
import { ORB_VELOCITY, PAD_VELOCITY, EMPTY_WORLD, PHYSICS_DT, PIT_DEPTH, SCROLL_SPEED, createPlayer, stepPlayer } from '../src/physics.ts';
import type { Obstacles, PlayerState } from '../src/physics.ts';
import { labelSections } from '../src/songSections.ts';

/** Runs a cube at 1x from x = 0 and returns its state at every step. */
function run(world: Partial<Obstacles>, seconds: number, isHeld: (time: number) => boolean = () => false, start = {}) {
  const player: PlayerState = { ...createPlayer(), ...start };
  const states: PlayerState[] = [];
  for (let step = 1; step * PHYSICS_DT <= seconds; step++) {
    const time = step * PHYSICS_DT;
    stepPlayer(player, time * SCROLL_SPEED, isHeld(time), { ...EMPTY_WORLD, ...world });
    states.push({ ...player });
  }
  return states;
}
const last = <T>(items: T[]) => items[items.length - 1];
const roofs = [{ x0: 0, x1: 100, bottom: 5, top: 6 }];

test('a yellow portal drops the cube onto the ceiling, a blue one back to the ground', () => {
  const gravity = [{ x: 5, gravity: -1 }, { x: 20, gravity: 1 }] as const;
  const states = run({ roofs, gravity }, 2.5);
  const above = states.filter(({ x }) => x > 10 && x < 20);
  assert.ok(above.every((state) => state.gravity === -1 && state.grounded && state.y === 4));
  assert.deepEqual([last(states).y, last(states).gravity, last(states).dead], [0, 1, false]);
});

test('upside down, a jump is the mirror image of a normal one', () => {
  const press = (time: number) => time > 0.1 && time < 0.15;
  const normal = run({}, 1, press);
  const flipped = run({ roofs }, 1, press, { gravity: -1, y: 4 });
  normal.forEach((state, i) => {
    assert.ok(Math.abs(4 - flipped[i].y - state.y) < 1e-9);
    assert.ok(Math.abs(flipped[i].rotation + state.rotation) < 1e-9, 'it spins the other way');
    assert.equal(flipped[i].grounded, state.grounded);
  });
});

test('hanging spikes kill a cube on the ceiling, unless it jumps', () => {
  const world = { roofs, spikes: [{ x: 10, y: 5, flipped: true }] };
  const start = { gravity: -1, y: 4 };
  assert.ok(last(run(world, 2, undefined, start)).dead);
  assert.ok(!last(run(world, 2, (time) => time > 0.76 && time < 0.8, start)).dead);
  assert.ok(!last(run(world, 2)).dead, 'and leave the ground alone');
});

test('without a ceiling an upside-down cube is lost, without ground any cube is', () => {
  const lost = run({ gravity: [{ x: 5, gravity: -1 }] }, 2);
  assert.ok(last(lost).dead);
  const fallen = last(run({ pits: [{ x0: 5, x1: 40 }] }, 2));
  assert.ok(fallen.dead && fallen.y < -PIT_DEPTH);
  // A pit narrower than the cube, and its very edges, still hold it.
  assert.ok(!last(run({ pits: [{ x0: 5, x1: 5.9 }] }, 1)).dead);
});

test('a blue orb turns gravity over on a fresh press only', () => {
  const orbs = [{ x: 7.6, y: 2.5, kind: 'blue' }] as const;
  const jumpAt = 5 / SCROLL_SPEED;
  const pressed = run({ roofs, orbs }, 1.2, (t) => (t > jumpAt && t < jumpAt + 0.05) || (t > jumpAt + 0.24 && t < jumpAt + 0.28));
  assert.deepEqual([last(pressed).gravity, last(pressed).y, last(pressed).grounded], [-1, 4, true]);
  const missed = run({ roofs, orbs }, 1.2, (t) => t > jumpAt && t < jumpAt + 0.05);
  assert.deepEqual([last(missed).gravity, last(missed).y], [1, 0]);
});

test('pink pads and orbs are lower and quicker than yellow ones', () => {
  assert.ok(PAD_VELOCITY.pink < PAD_VELOCITY.yellow && ORB_VELOCITY.pink < ORB_VELOCITY.yellow);
  const hop = (kind: 'yellow' | 'pink') => run({ pads: [{ x: 5, y: 0, kind }] }, 2);
  const peak = (states: PlayerState[]) => Math.max(...states.map(({ y }) => y));
  const airTime = (states: PlayerState[]) => states.filter(({ grounded }) => !grounded).length;
  assert.ok(peak(hop('pink')) > 1 && peak(hop('pink')) < 0.5 * peak(hop('yellow')));
  assert.ok(airTime(hop('pink')) < 0.7 * airTime(hop('yellow')));
});

test('floating decks can be landed on, and passed underneath', () => {
  const blocks = [{ x0: 6, x1: 30, top: 3, bottom: 2 }];
  assert.ok(!last(run({ blocks }, 2)).dead, 'there is a block of air to spare below it');
  const on = last(run({ blocks: [{ ...blocks[0], x0: 0 }] }, 2, undefined, { y: 5, grounded: false }));
  assert.deepEqual([on.y, on.grounded, on.dead], [3, true, false]);
});

test('the camera ignores jumps, glides through climbs and drops, and never loses the cube', () => {
  const dt = 1 / 240;
  const cube = { mode: 'cube', gravity: 1 } as const;
  const camera = { y: 0, vy: 0 };
  for (let t = 0; t < 0.4; t += dt) followCamera(camera, { ...cube, y: 21 * t - 52.5 * t * t, vy: 21 - 105 * t }, dt);
  assert.equal(camera.y, 0);

  for (let i = 0; i < 480; i++) {
    const { y, vy } = camera;
    followCamera(camera, { ...cube, y: 6, vy: 0 }, dt);
    assert.ok(camera.y >= y && camera.y - y < 0.05, 'no jolts');
    assert.ok(Math.abs(camera.vy - vy) < 1.5, 'eases in as well as out');
  }
  assert.ok(camera.y > 2 && camera.y < 4);

  let [y, vy] = [6, 0];
  while (y > 0) {
    y = Math.max(0, y + vy * dt);
    vy -= 105 * dt;
    const before: number = camera.y;
    followCamera(camera, { ...cube, y, vy }, dt);
    assert.ok(before - camera.y < 0.2, 'no jolts');
    assert.ok(y - camera.y >= -1.4 - 1e-9);
  }
  for (let i = 0; i < 480; i++) followCamera(camera, { ...cube, y: 0, vy: 0 }, dt);
  assert.ok(camera.y < 0.01);
  // A corridor fits on the screen, so flying along its ceiling moves nothing.
  const still = { y: 0, vy: 0 };
  followCamera(still, { mode: 'wave', gravity: 1, y: 7.3, vy: 0 }, dt);
  assert.deepEqual(still, { y: 0, vy: 0 });
});

test('the camera moves the same at any frame rate', () => {
  const after = (fps: number) => {
    const camera = { y: 0, vy: 0 };
    for (let i = 0; i < fps / 4; i++) followCamera(camera, { mode: 'cube', gravity: 1, y: 6, vy: 0 }, 1 / fps);
    return camera.y;
  };
  assert.ok(Math.abs(after(60) - after(240)) < 1e-9);
});

test('sections cover the song and are named after what happens in it', () => {
  const energies = [...Array(12).fill(0.4), ...Array(10).fill(1), ...Array(12).fill(0.4), ...Array(10).fill(1), ...Array(10).fill(0.4)];
  const sections = energies.map((energy, i) => ({ start: i * 2, end: i * 2 + 2, energy }));
  const duration = energies.length * 2;
  const labels = labelSections({ duration, sections, events: [] }, []);
  assert.deepEqual(
    labels.map(({ kind }) => kind),
    ['intro', 'verse', 'buildup', 'drop', 'verse', 'buildup', 'drop', 'verse', 'outro'],
  );
  assert.deepEqual(labels.filter(({ kind }) => kind === 'drop').map(({ start, variant }) => [start, variant]), [[24, 0], [68, 1]]);
  assert.equal(labels[0].start, 0);
  assert.equal(last(labels).end, duration);
  labels.forEach(({ start, end }, i) => assert.ok(end > start && (i === 0 || start === labels[i - 1].end)));
  // A track that never changes still opens and closes differently.
  const flat = sections.map((section) => ({ ...section, energy: 0.8 }));
  assert.deepEqual(new Set(labelSections({ duration, sections: flat, events: [] }, []).map(({ kind }) => kind)), new Set(['intro', 'verse', 'outro']));
});

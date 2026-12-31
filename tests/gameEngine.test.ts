import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameEngine, RESTART_DELAY } from '../src/gameEngine.ts';
import type { MusicPlayer } from '../src/gameEngine.ts';
import type { Level } from '../src/levelGenerator.ts';
import { EMPTY_WORLD, SCROLL_SPEED, createPlayer, spikeHitbox, stepPlayer } from '../src/physics.ts';
import { buildTimeline } from '../src/timeline.ts';

class FakeMusic implements MusicPlayer {
  currentTime = 10;
  playedAt: number[] = [];
  stops = 0;
  play(when: number): void {
    this.playedAt.push(when);
  }
  stop(): void {
    this.stops++;
  }
}

const levelWith = (parts: Partial<Level>, duration = 20): Level => ({
  ...EMPTY_WORLD,
  duration,
  length: duration * SCROLL_SPEED,
  timeline: buildTimeline([{ time: 0, speed: SCROLL_SPEED }]),
  parts: [],
  portals: [],
  pieces: [],
  sections: [],
  route: [],
  flightPath: [],
  beats: [],
  ...parts,
});

function startGame(level: Level) {
  const music = new FakeMusic();
  const engine = new GameEngine(level, music);
  engine.start();
  const startTime = music.playedAt[0];
  const goTo = (songTime: number, frame = 1 / 60) => {
    while (music.currentTime < startTime + songTime) {
      music.currentTime = Math.min(startTime + songTime, music.currentTime + frame);
      engine.update();
    }
  };
  return { music, engine, startTime, goTo };
}

test('x follows the audio clock exactly, through dropped frames', () => {
  const { music, engine, startTime, goTo } = startGame(levelWith({}));
  goTo(1);
  music.currentTime += 0.75; // One huge hitch.
  engine.update();
  assert.equal(engine.view().x, (music.currentTime - startTime) * SCROLL_SPEED);
});

test('vertical motion does not depend on frame rate', () => {
  const heights = [1 / 144, 1 / 60, 1 / 20].map((frame) => {
    const { engine, goTo } = startGame(levelWith({}));
    goTo(1, frame);
    engine.setJumpHeld(true);
    goTo(1.2, frame);
    return engine.view().y;
  });
  for (const y of heights) assert.ok(Math.abs(y - heights[0]) < 1e-6, `${heights}`);
});

test('holding jump relaunches on touchdown; a tap jumps once', () => {
  const held = startGame(levelWith({}));
  held.goTo(1);
  held.engine.setJumpHeld(true);
  let framesOnGround = 0;
  for (let t = 1.02; t < 5; t += 1 / 60) {
    held.goTo(t);
    if (held.engine.view().grounded) framesOnGround++;
  }
  assert.equal(framesOnGround, 0);

  const tap = startGame(levelWith({}));
  tap.goTo(1);
  tap.engine.setJumpHeld(true);
  tap.engine.setJumpHeld(false); // Released before the next frame.
  tap.goTo(1.2);
  assert.ok(tap.engine.view().y > 1.5);
  tap.goTo(1.6);
  assert.equal(tap.engine.view().y, 0);
});

test('every landing is reported, even when held jump relaunches at once', () => {
  const { engine, goTo } = startGame(levelWith({}));
  goTo(1);
  assert.equal(engine.view().landing, null);
  engine.setJumpHeld(true);
  const landings = new Set<number>();
  for (let t = 1.02; t < 3.1; t += 1 / 60) {
    goTo(t);
    const { landing } = engine.view();
    if (landing) landings.add(landing.time);
  }
  const times = [...landings];
  assert.equal(times.length, 5); // One every 0.4 s.
  for (let i = 1; i < times.length; i++) assert.ok(Math.abs(times[i] - times[i - 1] - 0.4) < 0.01);
});

test('the cube spins in the air and lands on a multiple of 90 degrees', () => {
  const { engine, goTo } = startGame(levelWith({}));
  goTo(1);
  engine.setJumpHeld(true);
  engine.setJumpHeld(false);
  goTo(1.13);
  const midAir = engine.view().rotation / (Math.PI / 2);
  assert.ok(Math.abs(midAir - Math.round(midAir)) > 0.05);
  goTo(1.6);
  const landed = engine.view().rotation / (Math.PI / 2);
  assert.ok(Math.abs(landed - Math.round(landed)) < 1e-9 && landed > 0);
});

test('death stops the music and restarts 0.4 s later on the audio clock', () => {
  const { music, engine, startTime, goTo } = startGame(levelWith({ spikes: [{ x: 2 * SCROLL_SPEED }] }));
  goTo(2.05);
  assert.equal(engine.view().status, 'dead');
  const restartAt = music.playedAt[1];
  const died = restartAt - RESTART_DELAY;
  assert.ok(died > startTime + 1.85 && died < startTime + 2);
  music.currentTime = restartAt - 0.001;
  engine.update();
  assert.equal(engine.view().status, 'dead');
  music.currentTime = restartAt + 0.01;
  engine.update();
  const view = engine.view();
  assert.equal(view.status, 'running');
  assert.equal(view.attempt, 2);
  assert.ok(Math.abs(view.x - 0.01 * SCROLL_SPEED) < 1e-9);
});

test('running into a block side kills; landing on its top does not', () => {
  const level = levelWith({ blocks: [{ x0: 20, x1: 26, top: 1 }] });
  const crash = startGame(level);
  crash.goTo(1.95);
  assert.equal(crash.engine.view().status, 'dead');

  const land = startGame(level);
  land.goTo(18 / SCROLL_SPEED);
  land.engine.setJumpHeld(true);
  land.engine.setJumpHeld(false);
  land.goTo(23 / SCROLL_SPEED);
  assert.equal(land.engine.view().y, 1);
  land.goTo(3);
  assert.deepEqual([land.engine.view().y, land.engine.view().status], [0, 'running']);
});

test('spike hitbox is the drawn triangle shrunk by 35%', () => {
  const hit = spikeHitbox({ x: 0 });
  assert.ok(Math.abs(hit.halfWidth - 0.325) < 1e-9);
  assert.ok(Math.abs(hit.apexY - hit.baseY - 0.65) < 1e-9);

  // The drawn base starts at x = 9.5, but touching it is not yet a hit.
  const world = { ...EMPTY_WORLD, spikes: [{ x: 10 }] };
  const cube = createPlayer();
  stepPlayer(cube, 10 - 1 + 0.17, false, world);
  assert.equal(cube.dead, false);
  stepPlayer(cube, 10 - 1 + 0.18, false, world);
  assert.equal(cube.dead, true);
});

test('finishing the song completes the level', () => {
  const { engine, goTo } = startGame(levelWith({}, 6));
  goTo(6.1);
  assert.equal(engine.view().status, 'complete');
  assert.equal(engine.view().progress, 1);
});

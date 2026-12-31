import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { AUTO_CHECKPOINT_SECONDS, GameEngine, RESTART_DELAY } from '../src/gameEngine.ts';
import type { MusicPlayer } from '../src/gameEngine.ts';
import { generateLevel } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import { scheduleStart } from '../src/musicOutput.ts';
import { EMPTY_WORLD, PHYSICS_DT, SCROLL_SPEED } from '../src/physics.ts';
import { buildTimeline, positionAt } from '../src/timeline.ts';

class FakeMusic implements MusicPlayer {
  currentTime = 10;
  /** The latest start, or null while stopped. */
  playing: { when: number; from: number } | null = null;
  play(when: number, from: number): void {
    this.playing = { when, from };
  }
  stop(): void {
    this.playing = null;
  }
  /** Where in the track the speakers are. */
  get heard(): number {
    assert.ok(this.playing);
    return this.playing.from + this.currentTime - this.playing.when;
  }
}

const TIMELINE = buildTimeline([
  { time: 0, speed: SCROLL_SPEED },
  { time: 3, speed: 1.5 * SCROLL_SPEED },
]);
const spikeAt = (time: number) => ({ x: positionAt(TIMELINE, time) });

function startGame(parts: Partial<Level>, { practice = true, auto = false } = {}) {
  const level: Level = {
    ...EMPTY_WORLD,
    duration: 30,
    length: positionAt(TIMELINE, 30),
    timeline: TIMELINE,
    parts: [],
    portals: [],
    pieces: [],
    sections: [],
    route: [],
    flightPath: [],
    beats: [],
    ...parts,
  };
  const music = new FakeMusic();
  const engine = new GameEngine(level, music);
  engine.setPractice(practice);
  engine.setAutoCheckpoints(auto);
  engine.start();
  const frame = (seconds = 1 / 60) => {
    music.currentTime += seconds;
    engine.update();
  };
  const until = (done: () => boolean) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < 10000, 'never happened');
      frame();
    }
  };
  return {
    engine, music, frame,
    goTo: (songTime: number) => until(() => engine.view().songTime >= songTime),
    die: () => until(() => engine.view().status === 'dead'),
    respawn: () => until(() => engine.view().status === 'running'),
  };
}

test('a respawn seeks the music to the checkpoint and stays locked to it', () => {
  const game = startGame({ spikes: [spikeAt(6)] });
  const { engine, music } = game;
  game.goTo(4.5); // Past a speed change, where time and distance differ most.
  assert.ok(engine.placeCheckpoint());
  const [checkpoint] = engine.view().checkpoints;
  for (let attempt = 2; attempt < 5; attempt++) {
    game.die();
    assert.equal(music.playing?.from, checkpoint.time);
    assert.ok(Math.abs((music.playing?.when ?? 0) - music.currentTime - RESTART_DELAY) < 1e-9);
    game.respawn();
    assert.equal(engine.view().attempt, attempt);
    for (let i = 0; i < 40; i++) {
      const view = engine.view();
      assert.ok(Math.abs(view.songTime - music.heard) < 1e-9);
      assert.ok(Math.abs(view.x - positionAt(TIMELINE, music.heard)) < 1e-6);
      game.frame(i % 7 === 0 ? 0.09 : 1 / 144);
    }
  }
});

test('a checkpoint in mid-air brings back the exact flight', () => {
  const game = startGame({ spikes: [spikeAt(5)] });
  const { engine } = game;
  game.goTo(2);
  engine.setJumpHeld(true);
  engine.setJumpHeld(false);
  game.goTo(2.1);
  engine.placeCheckpoint();
  const { player } = engine.view().checkpoints[0];
  assert.ok(!player.grounded && player.y > 1);
  // Landings fall on a physics step, so the same flight gives the very same number.
  const landing = () => {
    game.goTo(2.6);
    return engine.view().landing?.time;
  };
  const before = landing();
  game.die();
  game.respawn();
  assert.ok(engine.view().y > 1 && !engine.view().grounded);
  assert.equal(engine.view().landing, null);
  assert.ok(before !== undefined);
  assert.equal(landing(), before);
  assert.equal(engine.view().checkpoints[0].player.y, player.y, 'the checkpoint itself never changes');
});

test('deleting falls back to the one before, even while waiting to respawn', () => {
  const game = startGame({ spikes: [spikeAt(6)] });
  const { engine, music } = game;
  assert.equal(engine.removeCheckpoint(), false);
  game.goTo(1);
  engine.placeCheckpoint();
  game.goTo(5);
  engine.placeCheckpoint();
  const [first] = engine.view().checkpoints;
  game.die();
  game.frame(0.1);
  assert.ok(engine.removeCheckpoint());
  assert.equal(music.playing?.from, first.time);
  assert.ok(engine.view().sinceDeath >= 0.1, 'the crash does not play again');
  game.respawn();
  assert.ok(Math.abs(engine.view().songTime - music.heard) < 1e-9);
  assert.ok(engine.view().songTime < first.time + 0.1);
  engine.removeCheckpoint();
  game.die();
  assert.equal(music.playing?.from, 0);
  game.respawn();
  assert.ok(engine.view().songTime < 0.1);
});

test('checkpoints need practice mode, a started song and a living player', () => {
  const real = startGame({}, { practice: false, auto: true });
  real.goTo(9);
  assert.equal(real.engine.placeCheckpoint(), false);
  assert.equal(real.engine.view().checkpoints.length, 0);

  const game = startGame({ spikes: [spikeAt(2)] });
  assert.equal(game.engine.placeCheckpoint(), false, 'during the lead-in');
  game.die();
  assert.equal(game.engine.placeCheckpoint(), false, 'while dead');
});

test('leaving practice mode starts a real run from the top', () => {
  const game = startGame({});
  const { engine, music } = game;
  game.goTo(5);
  engine.placeCheckpoint();
  engine.setPractice(false);
  const view = engine.view();
  assert.deepEqual([view.practice, view.checkpoints.length, view.attempt], [false, 0, 2]);
  assert.ok(view.songTime < 0);
  assert.equal(music.playing?.from, 0);

  // Entering it leaves the run alone.
  game.goTo(3);
  engine.setPractice(true);
  assert.ok(engine.view().songTime >= 3);
  assert.equal(engine.view().attempt, 2);
});

test('automatic checkpoints come every 4 seconds', () => {
  const game = startGame({}, { auto: true });
  game.goTo(21);
  const times = game.engine.view().checkpoints.map(({ time }) => time);
  assert.equal(times.length, 5);
  times.forEach((time, i) => assert.ok(Math.abs(time - (i + 1) * AUTO_CHECKPOINT_SECONDS) < 0.15, `${times}`));
});

test('automatic checkpoints wait for safe ground', () => {
  // A spike the player has to jump right after the 4 seconds are up.
  const game = startGame({ spikes: [spikeAt(4.3)] }, { auto: true });
  const { engine } = game;
  game.goTo(4.1);
  assert.equal(engine.view().checkpoints.length, 0, 'just before a spike');
  engine.setJumpHeld(true);
  engine.setJumpHeld(false);
  game.goTo(4.4);
  assert.equal(engine.view().checkpoints.length, 0, 'in the air');
  game.goTo(4.7);
  const [checkpoint] = engine.view().checkpoints;
  assert.ok(checkpoint.player.grounded);
  assert.equal(checkpoint.time, checkpoint.step * PHYSICS_DT);
});

test('a deleted automatic checkpoint is not put back at once', () => {
  const game = startGame({}, { auto: true });
  game.goTo(4.5);
  assert.ok(game.engine.removeCheckpoint());
  game.goTo(8);
  assert.equal(game.engine.view().checkpoints.length, 0);
  game.goTo(9);
  assert.equal(game.engine.view().checkpoints.length, 1);
});

test('checkpoints work in every mode of a real level', () => {
  const events: BeatEvent[] = Array.from({ length: 200 }, (_, i) => ({
    time: i * 0.47, band: i % 2 ? 'mid' : 'bass', strength: 1,
  }));
  const sections = Array.from({ length: 48 }, (_, i) => ({
    start: i * 2, end: i * 2 + 2, energy: i % 24 < 12 ? 0.4 : 1,
  }));
  const analysis: AudioAnalysis = { duration: 96, events, sections };
  const level = generateLevel(analysis);
  for (const part of level.parts) {
    // Only the walls right after the checkpoint, so nobody has to steer to get there.
    const game = startGame({ ...EMPTY_WORLD, modes: level.modes, timeline: level.timeline, duration: 96 });
    const at = (part.start + part.end) / 2;
    game.goTo(at);
    game.engine.placeCheckpoint();
    assert.equal(game.engine.view().checkpoints[0].player.mode, part.mode);
  }
});

test('the music starts early or late by the offset, but in the right place', () => {
  assert.deepEqual(scheduleStart(20, 7, 0, 19), { at: 20, from: 7 });
  assert.deepEqual(scheduleStart(20, 7, 0.125, 19), { at: 19.875, from: 7 });
  assert.deepEqual(scheduleStart(20, 7, -0.125, 19), { at: 20.125, from: 7 });
  // Too late to start on time: it skips what should have been heard by then.
  const late = scheduleStart(20, 7, 0, 21);
  assert.ok(late.at > 21 && Math.abs(late.from - 7 - (late.at - 20)) < 1e-9);
});

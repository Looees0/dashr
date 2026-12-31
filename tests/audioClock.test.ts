import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AudioClock } from '../src/audioClock.ts';

const CHUNK = 0.0107;
const chunked = (time: number) => Math.floor(time / CHUNK) * CHUNK;

test('smooths a chunky audio clock without drifting from it', () => {
  const clock = new AudioClock();
  const frame = 1 / 180;
  let previous = 0;
  for (let i = 0; i < 180 * 120; i++) {
    const system = 1000 + i * frame;
    // The sound card runs 0.05% fast, which would be 60 ms off after two minutes.
    const audio = chunked(i * frame * 1.0005);
    clock.tick(audio, system, true);
    if (i > 180) {
      const step = clock.now - previous;
      assert.ok(Math.abs(step - frame) < 0.001, `frame ${i} moved ${step * 1000} ms`);
      assert.ok(Math.abs(clock.now - audio) < 0.015, `frame ${i} is ${clock.now - audio} s off`);
    }
    previous = clock.now;
  }
});

test('stops while audio is suspended and re-locks afterwards', () => {
  const clock = new AudioClock();
  clock.tick(5, 100, true);
  clock.tick(5.01, 100.01, true);
  const paused = clock.now;
  clock.tick(5.01, 130, false);
  assert.equal(clock.now, paused);
  clock.tick(5.02, 130.01, true);
  assert.ok(Math.abs(clock.now - 5.02) < 1e-9);
});

test('a stalled audio clock holds the game back', () => {
  const clock = new AudioClock();
  for (let i = 0; i < 100; i++) clock.tick(2, 50 + i / 60, true);
  assert.ok(clock.now <= 2 + 0.05);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeSamples } from '../src/audioAnalyzer.ts';
import type { Band } from '../src/audioAnalyzer.ts';
import { SAMPLE_RATE, synthesize } from './synth.ts';
import type { Hit } from './synth.ts';

const every = (kind: Hit['kind'], period: number, count: number): Hit[] =>
  Array.from({ length: count }, (_, i) => ({ time: 0.5 + i * period, kind }));

for (const [kind, band, other] of [
  ['kick', 'bass', 'mid'],
  ['pluck', 'mid', 'bass'],
] as [Hit['kind'], Band, Band][]) {
  test(`finds every ${kind} in the ${band} band only, within 12 ms`, async () => {
    const hits = every(kind, 0.6137, 40);
    const { events } = await analyzeSamples([synthesize(hits, 26)], SAMPLE_RATE);
    assert.equal(events.filter((e) => e.band === other).length, 0);
    assert.equal(events.length, hits.length);
    events.forEach((event, i) => {
      assert.ok(Math.abs(event.time - hits[i].time) < 0.012, `hit ${i}: ${event.time} vs ${hits[i].time}`);
    });
  });
}

test('is deterministic and ignores overall volume', async () => {
  const hits = [...every('kick', 0.5, 20), ...every('snare', 1, 10)];
  const loud = await analyzeSamples([synthesize(hits, 12, 0.5)], SAMPLE_RATE);
  const again = await analyzeSamples([synthesize(hits, 12, 0.5)], SAMPLE_RATE);
  const quiet = await analyzeSamples([synthesize(hits, 12, 0.0625)], SAMPLE_RATE);
  assert.deepEqual(again, loud);
  assert.deepEqual(quiet.events, loud.events);
});

test('silence and empty input give no events', async () => {
  assert.deepEqual((await analyzeSamples([new Float32Array(SAMPLE_RATE * 5)], SAMPLE_RATE)).events, []);
  assert.deepEqual((await analyzeSamples([new Float32Array(0)], SAMPLE_RATE)).events, []);
});

test('section energy follows loudness and covers the track', async () => {
  const quiet = synthesize(every('pluck', 0.5, 20), 10, 0.05);
  const loud = synthesize(every('kick', 0.25, 38), 10, 0.8);
  const track = new Float32Array(quiet.length + loud.length);
  track.set(quiet);
  track.set(loud, quiet.length);
  const { sections, duration } = await analyzeSamples([track], SAMPLE_RATE);
  assert.equal(sections[0].start, 0);
  assert.equal(sections.at(-1)?.end, duration);
  assert.ok(sections[1].energy < 0.2, `quiet: ${sections[1].energy}`);
  assert.ok(sections[7].energy > 0.4, `loud: ${sections[7].energy}`);
});

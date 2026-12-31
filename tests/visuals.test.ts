import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDrops } from '../src/audioAnalyzer.ts';
import type { BeatEvent } from '../src/audioAnalyzer.ts';
import { BassPulse } from '../src/bassMeter.ts';
import { BIOMES, lookAt, mixHue } from '../src/palette.ts';
import { ParticlePool } from '../src/particles.ts';
import { SECTION_KINDS } from '../src/songSections.ts';
import type { SongSection } from '../src/songSections.ts';

const sectionsOf = (energies: number[]) =>
  energies.map((energy, i) => ({ start: i * 2, end: i * 2 + 2, energy }));
const kick = (time: number): BeatEvent => ({ time, band: 'bass', strength: 1 });

test('a drop is found at each move into a loud passage, on the beat', () => {
  const [q, l] = [0.4, 1];
  const sections = sectionsOf([q, q, q, l, l, l, q, q, q, l, l, l]);
  assert.deepEqual(findDrops({ sections, events: [] }), [6, 18]);
  assert.deepEqual(findDrops({ sections, events: [kick(5.2), kick(6.1), kick(18.3)] }), [6.1, 18.3]);
});

test('steady tracks, brief dips and a loud opening are not drops', () => {
  assert.deepEqual(findDrops({ sections: [], events: [] }), []);
  assert.deepEqual(findDrops({ sections: sectionsOf([0.9, 0.95, 0.9, 1, 0.92]), events: [] }), []);
  assert.deepEqual(findDrops({ sections: sectionsOf([1, 1, 0.4, 1, 1, 0.4, 0.4, 0.4]), events: [] }), []);
});

test('each kind of section has its own look, and drops move on through the palette', () => {
  const looks = SECTION_KINDS.map((kind) => BIOMES[kind]);
  for (const part of ['pattern', 'motif'] as const) assert.equal(new Set(looks.map((look) => look[part])).size, looks.length);
  assert.equal(new Set(looks.map(({ colors }) => colors[0].main)).size, looks.length);
  // Pads and orbs are yellow, so hazards must not be.
  for (const { colors } of looks) for (const { hazard } of colors) assert.ok(Math.abs(hazard - 48) > 60);

  const { colors } = BIOMES.drop;
  const sections = Array.from({ length: 5 }, (_, i): SongSection => ({
    kind: 'drop', start: i * 10, end: i * 10 + 10, variant: i,
  }));
  sections.forEach((_, i) => assert.equal(lookAt(sections, i * 10 + 5).main, colors[i % colors.length].main));
});

test('looks fade into each other after a section boundary', () => {
  const sections: SongSection[] = [
    { kind: 'intro', start: 0, end: 10, variant: 0 },
    { kind: 'drop', start: 10, end: 20, variant: 0 },
  ];
  const [from, to] = [BIOMES.intro.colors[0].main, BIOMES.drop.colors[0].main];
  assert.equal(lookAt(sections, 9.99).main, from);
  let last = from;
  for (let time = 10; time < 11; time += 1 / 60) {
    const { main, blend } = lookAt(sections, time);
    assert.ok(main >= last && main - last < 6 && blend >= 0 && blend <= 1);
    last = main;
  }
  assert.equal(last, to);
  assert.equal(lookAt([], 5).main, from, 'the stage behind the menu');
});

test('hues blend the short way round', () => {
  assert.equal(mixHue(350, 30, 0.5), 10);
  assert.equal(mixHue(30, 350, 0.5), 10);
});

/** Pulse over time for a bass level given as a function of seconds. */
function runPulse(level: (time: number) => number, seconds: number, fps: number): number[] {
  const pulse = new BassPulse();
  return Array.from({ length: Math.round(seconds * fps) }, (_, i) => pulse.update(level(i / fps), 1 / fps));
}

test('the bass pulse fires on each kick and fades between them, at any frame rate', () => {
  const kicks = (time: number) => 0.9 * Math.max(0, 1 - 4 * (time % 0.5));
  for (const fps of [60, 144]) {
    const pulses = runPulse(kicks, 6, fps);
    for (let beat = 4; beat < 11; beat++) {
      const during = pulses.slice(Math.round(beat * 0.5 * fps), Math.round((beat * 0.5 + 0.1) * fps));
      assert.ok(Math.max(...during) > 0.8, `beat ${beat} at ${fps} fps`);
      assert.ok(pulses[Math.round((beat * 0.5 + 0.48) * fps)] < 0.2, `after beat ${beat} at ${fps} fps`);
    }
  }
});

test('silence and a held bass note leave the pulse at rest', () => {
  assert.equal(Math.max(...runPulse(() => 0, 1, 60)), 0);
  const held = runPulse((time) => 0.8 + 0.01 * Math.sin(time * 50), 4, 60);
  assert.ok(held[held.length - 1] < 0.01);
});

test('the particle pool reuses its slots and never grows', () => {
  const pool = new ParticlePool(10);
  const slots = new Set(pool.items);
  for (let i = 0; i < 25; i++) pool.spawn(0, 1, 0, 0, 0.1, 0, i % 2 ? 0.1 : 1, '#fff');
  assert.equal(pool.count, 10);
  pool.update(0.2);
  assert.equal(pool.count, 5);
  for (let i = 0; i < pool.count; i++) assert.ok(pool.items[i].life > 0);
  pool.spawn(0, 1, 0, 0, 0.1, 0, 1, '#fff');
  assert.equal(pool.items.length, 10);
  assert.deepEqual(new Set(pool.items), slots);
});

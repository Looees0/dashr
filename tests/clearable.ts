/** Shared by the clearable-*.test.ts files: one per difficulty, so that they run side by side. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import type { Difficulty } from '../src/difficulty.ts';
import { findPortalFailure, generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import { SCROLL_SPEED, T_AIR } from '../src/physics.ts';
import { seededRandom } from './synth.ts';

export function randomSong(seed: number): AudioAnalysis {
  const random = seededRandom(seed);
  const duration = 40 + random() * 60;
  const gap = 0.1 + random() * 0.6;
  const events: BeatEvent[] = [];
  for (let time = 0; time < duration; time += 0.05 + random() * 2 * gap) {
    events.push({ time, band: random() < 0.5 ? 'bass' : 'mid', strength: random() });
  }
  const sections = [];
  for (let start = 0; start < duration; start += 2) {
    sections.push({ start, end: Math.min(duration, start + 2), energy: Math.floor(start / 14) % 2 ? 1 : 0.35 });
  }
  return { duration, events, sections };
}

export function testDifficulty(difficulty: Difficulty): void {
  test(`${difficulty} can be finished, and keeps spikes 1.15 jumps apart at its own speed`, () => {
    const rules = DIFFICULTY_SETTINGS[difficulty];
    for (let seed = 1; seed <= 60; seed++) {
      const random = seededRandom(seed);
      const analysis = randomSong(seed);
      const level = generateLevel(analysis, planParts(analysis, rules), rules);
      assert.deepEqual(level.timeline[0].speed, SCROLL_SPEED * rules.speed);
      assert.equal(findPortalFailure(level), null);
      for (let run = 0; run < 3; run++) {
        const errors: number[] = [];
        const failure = simulateRoute(level, (i) => (errors[i] ??= (random() - 0.5) * 0.08));
        assert.equal(failure, null, `${difficulty}, seed ${seed} fails at ${failure}`);
      }
      const { spikes, timeline, route, parts, pieces } = level;
      assert.ok(rules.allowWave || ![...parts, ...pieces].some(({ mode }) => mode === 'wave'), `seed ${seed} has a wave`);
      for (let i = 1; i < spikes.length; i++) {
        const slowest = Math.min(...timeline.filter((s) => s.x < spikes[i].x).slice(-2).map((s) => s.speed));
        const gap = spikes[i].x - spikes[i - 1].x;
        assert.ok(gap >= 1.15 * T_AIR * slowest - 1e-6, `${difficulty}, seed ${seed}: ${gap}`);
      }
      for (let i = 1; i < route.length; i++) {
        assert.ok(route[i].time - route[i - 1].time >= rules.jumpGap - 1e-9);
      }
    }
  });
}

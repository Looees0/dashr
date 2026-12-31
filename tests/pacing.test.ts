import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis, BeatEvent } from '../src/audioAnalyzer.ts';
import { planDecor } from '../src/decor.ts';
import { DIFFICULTIES, DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import { generateLevel } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import { BALL_PIECES, CUBE_PIECES, REPEAT_WINDOW, SHIP_PIECES, WAVE_PIECES } from '../src/phrases.ts';
import type { SectionKind, SongSection } from '../src/songSections.ts';
import { positionAt } from '../src/timeline.ts';
import { randomSong } from './clearable.ts';

/** An even drum loop under a typical arrangement, so that only the arrangement can make a difference. */
function arrangement(bpm: number): AudioAnalysis {
  const duration = 160;
  const eighth = 30 / bpm;
  const events: BeatEvent[] = Array.from({ length: Math.floor(duration / eighth) }, (_, i) => ({
    time: i * eighth, band: i % 4 === 0 ? 'bass' : 'mid', strength: i % 2 ? 0.7 : 1,
  }));
  const isLoud = (time: number) => (time >= 40 && time < 70) || (time >= 100 && time < 130);
  const sections = Array.from({ length: duration / 2 }, (_, i) => ({ start: 2 * i, end: 2 * i + 2, energy: isLoud(2 * i) ? 1 : 0.55 }));
  return { duration, events, sections };
}

const TEMPOS = [90, 105, 120, 128, 140, 160, 174];
const levels = DIFFICULTIES.flatMap((difficulty) =>
  TEMPOS.map((bpm) => {
    const analysis = arrangement(bpm);
    const rules = DIFFICULTY_SETTINGS[difficulty];
    return { difficulty, bpm, level: generateLevel(analysis, planParts(analysis, rules), rules) };
  }),
);

const sectionAt = ({ sections }: Level, time: number) => sections.findLast(({ start }) => start <= time) as SongSection;
/** Beats that mean something, per second, over all sections of a kind. */
function density(of: Level[], kind: SectionKind): number {
  let count = 0;
  let seconds = 0;
  for (const { sections, beats } of of) {
    for (const { start, end } of sections.filter((section) => section.kind === kind)) {
      count += beats.filter((time) => time >= start && time < end).length;
      seconds += end - start;
    }
  }
  return count / seconds;
}

for (const difficulty of DIFFICULTIES) {
  test(`${difficulty}: intros and outros leave room to breathe, drops are the densest`, () => {
    const own = levels.filter((entry) => entry.difficulty === difficulty).map(({ level }) => level);
    const [intro, outro, drop] = (['intro', 'outro', 'drop'] as const).map((kind) => density(own, kind));
    assert.ok(intro < 0.85 * drop, `intro ${intro}, drop ${drop}`);
    assert.ok(outro < 0.85 * drop, `outro ${outro}, drop ${drop}`);
  });
}

test('a buildup tightens towards the drop', () => {
  const gaps: Record<'early' | 'late', number[]> = { early: [], late: [] };
  for (const { difficulty, level } of levels) {
    if (difficulty === 'easy') continue; // Its smallest gap leaves little room to tighten.
    for (const { kind, start, end } of level.sections) {
      if (kind !== 'buildup') continue;
      // Without the last one, which is the fall back down to the ground.
      const steps = level.beats.filter((time) => time >= start && time < end).slice(0, -1);
      for (let i = 1; i < steps.length; i++) {
        gaps[(steps[i] - start) / (end - start) < 0.45 ? 'early' : 'late'].push(steps[i] - steps[i - 1]);
      }
    }
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  assert.ok(gaps.early.length > 20 && gaps.late.length > 20);
  assert.ok(mean(gaps.late) < 0.85 * mean(gaps.early), `${mean(gaps.early)} to ${mean(gaps.late)}`);
});

test('buildups are mostly run as a cube, and climb', () => {
  const kinds = levels.flatMap(({ level }) =>
    level.pieces.filter(({ start }) => sectionAt(level, start).kind === 'buildup'));
  assert.ok(kinds.length > 30);
  assert.ok(kinds.filter(({ mode }) => mode === 'cube').length >= 0.75 * kinds.length);
  const climbs = kinds.filter(({ kind }) => ['stairs', 'pads', 'bridge', 'launch'].includes(kind));
  assert.ok(climbs.length > 0.7 * kinds.length);
});

test('intros and outros stay simple: no pads, orbs, gravity flips or spiked walls', () => {
  for (const { difficulty, bpm, level } of levels) {
    for (const { kind, start } of level.pieces) {
      if (!['intro', 'outro'].includes(sectionAt(level, start).kind)) continue;
      assert.ok(!['pads', 'orbs', 'launch', 'ceiling', 'saws', 'crushers'].includes(kind), `${difficulty} at ${bpm} BPM: ${kind}`);
    }
  }
});

test('nothing is left to do in the last beat before a portal, and arrows lead up to it', () => {
  for (const { difficulty, bpm, level } of levels) {
    const { arrows } = planDecor(level);
    for (const { time, clearFrom, x } of level.portals) {
      const label = `${difficulty} at ${bpm} BPM, portal at ${time}`;
      const quiet = time - clearFrom;
      assert.ok(quiet >= 0.45 - 1e-9 && quiet <= 0.8 + 1e-9, `${label}: ${quiet} s`);
      const before = level.beats.findLast((beat) => beat < time) ?? 0;
      assert.ok(before <= clearFrom + 1e-9, `${label}: something to do at ${before}`);
      const from = positionAt(level.timeline, clearFrom);
      const inTheWay = [...level.spikes, ...level.saws, ...level.orbs, ...level.pads].filter((item) => item.x > from && item.x < x);
      assert.equal(inTheWay.length, 0, label);
      assert.ok(arrows.filter((arrow) => arrow.direction === 'on' && arrow.x >= from - 1e-9 && arrow.x < x).length >= 2, label);
    }
  }
});

test(`no archetype comes back within ${REPEAT_WINDOW} phrases, on any song`, () => {
  assert.equal(REPEAT_WINDOW, 3);
  for (const list of [CUBE_PIECES, SHIP_PIECES, WAVE_PIECES, BALL_PIECES]) assert.ok(list.length > REPEAT_WINDOW + 1);
  const check = ({ pieces }: Level, label: string) =>
    pieces.forEach(({ kind }, i) => {
      const recent = pieces.slice(Math.max(0, i - REPEAT_WINDOW), i).map((piece) => piece.kind);
      assert.ok(!recent.includes(kind), `${label}, piece ${i}: ${kind} after ${recent}`);
    });
  for (const { difficulty, bpm, level } of levels) check(level, `${difficulty} at ${bpm} BPM`);
  for (let seed = 101; seed <= 115; seed++) {
    for (const difficulty of DIFFICULTIES) {
      check(generateLevel(randomSong(seed), undefined, DIFFICULTY_SETTINGS[difficulty]), `${difficulty}, song ${seed}`);
    }
  }
});

test('the window hardly ever leaves a phrase without a piece', () => {
  // Between two pieces of one part there is never a hole the size of a whole phrase.
  let holes = 0;
  let pairs = 0;
  for (const { level } of levels) {
    const partAt = (time: number) => level.parts.findLast(({ start }) => start <= time);
    for (let i = 1; i < level.pieces.length; i++) {
      const [before, after] = [level.pieces[i - 1], level.pieces[i]];
      if (partAt(before.start) !== partAt(after.start)) continue;
      pairs++;
      if (after.start - before.end > 2.5) holes++;
    }
  }
  assert.ok(holes <= 0.02 * pairs, `${holes} of ${pairs}`);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioAnalysis } from '../src/audioAnalyzer.ts';
import { DIFFICULTIES, DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import type { Difficulty } from '../src/difficulty.ts';
import { findPortalFailure, generateLevel, simulateRoute } from '../src/levelGenerator.ts';
import type { Level } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import { SHIP_PIECES, WAVE_PIECES } from '../src/phrases.ts';
import type { PieceKind } from '../src/phrases.ts';
import { randomSong } from './clearable.ts';
import { seededRandom } from './synth.ts';

/** The same drums under a different arrangement: `isLoud` says where the drops are. */
function arranged(seed: number, isLoud: (time: number) => boolean): AudioAnalysis {
  const song = randomSong(seed);
  return { ...song, sections: song.sections.map((section) => ({ ...section, energy: isLoud(section.start) ? 1 : 0.35 })) };
}

const SONGS: Record<string, AudioAnalysis[]> = {
  'short verses and drops': [1, 2, 3, 4, 5, 6].map(randomSong),
  'one long drop': [7, 8, 9, 10].map((seed) => arranged(seed, (time) => time >= 10)),
  'loud from the start': [11, 12, 13, 14].map((seed) => arranged(seed, (time) => time < 34)),
};

const levelOf = (analysis: AudioAnalysis, difficulty: Difficulty): Level =>
  generateLevel(analysis, planParts(analysis, DIFFICULTY_SETTINGS[difficulty]), DIFFICULTY_SETTINGS[difficulty]);

const WAVE_KINDS: readonly PieceKind[] = WAVE_PIECES;
const SHIP_KINDS: readonly PieceKind[] = SHIP_PIECES;

test('only easy goes without the wave', () => {
  assert.deepEqual(DIFFICULTIES.filter((difficulty) => !DIFFICULTY_SETTINGS[difficulty].allowWave), ['easy']);
});

for (const [name, songs] of Object.entries(SONGS)) {
  test(`easy has cube, ship and ball but no wave, and can be finished: ${name}`, () => {
    songs.forEach((analysis, i) => {
      const level = levelOf(analysis, 'easy');
      const { parts, portals, modes, pieces, diamonds, route } = level;
      for (const { mode } of [...parts, ...portals, ...modes, ...pieces]) assert.notEqual(mode, 'wave', `song ${i}`);
      assert.ok(!pieces.some(({ kind }) => WAVE_KINDS.includes(kind)));
      assert.equal(diamonds.length, 0);

      // Cube and ship are always there, with something to do in them; the ball comes with longer songs.
      assert.ok(pieces.some(({ mode }) => mode === 'cube') && pieces.some(({ mode }) => mode === 'ship'), `song ${i}`);
      if (parts.length >= 6) assert.ok(pieces.some(({ mode }) => mode === 'ball'), `song ${i}`);
      const switches = route.filter(({ kind }) => kind === 'switch');
      for (let k = 1; k < switches.length; k++) assert.ok(switches[k].time - switches[k - 1].time >= 0.85 - 1e-9);
      assert.ok(pieces.filter(({ mode }) => mode === 'ship').every(({ kind }) => SHIP_KINDS.includes(kind)));
      for (let k = 1; k < parts.length; k++) assert.notEqual(parts[k].mode, parts[k - 1].mode);

      assert.equal(findPortalFailure(level), null);
      const random = seededRandom(i + 1);
      for (let run = 0; run < 5; run++) {
        const errors: number[] = [];
        const failure = simulateRoute(level, (k) => (errors[k] ??= run === 0 ? 0 : (random() - 0.5) * 0.08));
        assert.equal(failure, null, `song ${i}, run ${run} fails at ${failure}`);
      }
    });
  });

  test(`the other difficulties still turn into the wave: ${name}`, () => {
    for (const difficulty of ['normal', 'hard', 'insane'] as const) {
      songs.forEach((analysis, i) => {
        const { parts, portals, pieces } = levelOf(analysis, difficulty);
        for (const list of [parts, portals, pieces]) {
          assert.ok(list.some(({ mode }) => mode === 'wave'), `${difficulty}, song ${i}`);
        }
      });
    }
  });
}

test('without parts given, a level follows the rule of its difficulty', () => {
  const analysis = randomSong(1);
  for (const difficulty of DIFFICULTIES) {
    assert.deepEqual(generateLevel(analysis, undefined, DIFFICULTY_SETTINGS[difficulty]), levelOf(analysis, difficulty));
  }
});

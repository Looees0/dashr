import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeScore, titleOf } from '../src/score.ts';
import type { Score } from '../src/score.ts';

test('a score reads as one line, and says when practice helped', () => {
  const score: Score = { title: 'My Song', difficulty: 'hard', percent: 100, attempts: 12, practice: false };
  assert.equal(describeScore(score), 'My Song (Hard) — 100% in 12 attempts');
  assert.equal(describeScore({ ...score, attempts: 1 }), 'My Song (Hard) — 100% in 1 attempt');
  assert.equal(describeScore({ ...score, percent: 64, attempts: null }), 'My Song (Hard) — 64%');
  assert.equal(describeScore({ ...score, practice: true }), 'My Song (Hard, practice) — 100% in 12 attempts');
});

test('titles lose the file extension and nothing else', () => {
  assert.equal(titleOf('Artist - Song.mp3'), 'Artist - Song');
  assert.equal(titleOf('Mr. Beat vol. 2.WAV'), 'Mr. Beat vol. 2');
  assert.equal(titleOf('No extension'), 'No extension');
  assert.equal(titleOf('.mp3'), '.mp3');
});

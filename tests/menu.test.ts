import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeSamples, detectBeats, measureSamples } from '../src/audioAnalyzer.ts';
import { DIFFICULTIES, DIFFICULTY_SETTINGS } from '../src/difficulty.ts';
import { generateLevel } from '../src/levelGenerator.ts';
import { planParts } from '../src/levelParts.ts';
import { DEFAULT_SETTINGS, SavedData, hashBytes } from '../src/storage.ts';
import { PEAKS_PER_SECOND, formatTime, measurePeaks, peakBetween } from '../src/waveform.ts';
import { randomSong } from './clearable.ts';
import { SAMPLE_RATE, fourOnTheFloor, seededRandom, synthesize } from './synth.ts';

test('harder means faster, with more to hit', () => {
  const totals = DIFFICULTIES.map((difficulty) => {
    let beats = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const analysis = randomSong(seed);
      beats += generateLevel(analysis, planParts(analysis, DIFFICULTY_SETTINGS[difficulty]), DIFFICULTY_SETTINGS[difficulty]).beats.length;
    }
    return beats;
  });
  for (let i = 1; i < totals.length; i++) {
    assert.ok(totals[i] > totals[i - 1], `${totals}`);
    assert.ok(DIFFICULTY_SETTINGS[DIFFICULTIES[i]].speed > DIFFICULTY_SETTINGS[DIFFICULTIES[i - 1]].speed);
  }
});

test('higher sensitivity only adds onsets, and normal is the default', async () => {
  const samples = synthesize(fourOnTheFloor(128, 20), 20);
  const random = seededRandom(3);
  for (let i = 0; i < samples.length; i++) samples[i] += (random() - 0.5) * 0.05;
  const features = await measureSamples([samples], SAMPLE_RATE);
  const counts = DIFFICULTIES.map((d) => detectBeats(features, DIFFICULTY_SETTINGS[d].onsets).events.length);
  for (let i = 1; i < counts.length; i++) assert.ok(counts[i] >= counts[i - 1], `${counts}`);
  assert.ok(counts[3] > counts[0], `${counts}`);
  const normal = detectBeats(features, DIFFICULTY_SETTINGS.normal.onsets);
  assert.deepEqual(await analyzeSamples([samples], SAMPLE_RATE), normal);
});

class FakeStore {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

test('best runs are kept per track and difficulty, and never get worse', () => {
  const store = new FakeStore();
  const data = new SavedData(store);
  data.recordRun('a', 'normal', 0, 1);
  assert.deepEqual(data.loadBest('a'), {});
  data.recordRun('a', 'normal', 40, 5);
  data.recordRun('a', 'normal', 25, 1);
  data.recordRun('a', 'normal', 40, 8);
  data.recordRun('a', 'hard', 10, 2);
  assert.deepEqual(new SavedData(store).loadBest('a'), {
    normal: { percent: 40, attempts: 5 },
    hard: { percent: 10, attempts: 2 },
  });
  data.recordRun('a', 'normal', 40, 3);
  assert.deepEqual(data.loadBest('a').normal, { percent: 40, attempts: 3 });
  assert.deepEqual(data.loadBest('b'), {});
});

test('best runs saved as a bare percentage still count', () => {
  const store = new FakeStore();
  const data = new SavedData(store);
  store.setItem('dashr.best.a', '{"easy":70,"normal":{"attempts":3},"hard":"x"}');
  assert.deepEqual(data.loadBest('a'), { easy: { percent: 70, attempts: null } });
  data.recordRun('a', 'easy', 60, 1);
  assert.deepEqual(data.loadBest('a').easy, { percent: 70, attempts: null });
  data.recordRun('a', 'easy', 70, 9);
  assert.deepEqual(data.loadBest('a').easy, { percent: 70, attempts: 9 });
});

test('settings survive a round trip, and damaged or blocked storage is harmless', () => {
  const store = new FakeStore();
  const data = new SavedData(store);
  assert.deepEqual(data.loadSettings(), DEFAULT_SETTINGS);
  const changed = { difficulty: 'insane', offsetMs: -60, volume: 35, autoCheckpoints: true, reducedMotion: true } as const;
  data.saveSettings(changed);
  assert.deepEqual(data.loadSettings(), changed);

  store.setItem('dashr.settings', '{"difficulty":"toString","offsetMs":9999,"volume":"loud"}');
  assert.deepEqual(data.loadSettings(), { ...DEFAULT_SETTINGS, offsetMs: 150 });
  store.setItem('dashr.settings', 'not json');
  assert.deepEqual(data.loadSettings(), DEFAULT_SETTINGS);

  const blocked = new SavedData({
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  });
  blocked.recordRun('a', 'easy', 50, 1);
  assert.deepEqual(blocked.loadBest('a'), {});
  new SavedData(null).saveSettings(changed);
});

test('reduced motion follows the system until the player has chosen', () => {
  const store = new FakeStore();
  const data = new SavedData(store);
  assert.equal(data.loadSettings(true).reducedMotion, true);
  // Settings saved before the option existed don't count as a choice.
  store.setItem('dashr.settings', '{"volume":50}');
  assert.equal(data.loadSettings(true).reducedMotion, true);
  data.saveSettings({ ...DEFAULT_SETTINGS, reducedMotion: false });
  assert.equal(data.loadSettings(true).reducedMotion, false);
});

test('the track hash depends on every byte and nothing else', () => {
  const random = seededRandom(9);
  const bytes = Uint8Array.from({ length: 5000 }, () => Math.floor(random() * 256));
  const hash = hashBytes(bytes);
  assert.match(hash, /^[0-9a-f]{14}$/);
  assert.equal(hashBytes(bytes.slice()), hash);
  const seen = new Set([hash]);
  for (let i = 0; i < bytes.length; i += 7) {
    const changed = bytes.slice();
    changed[i] ^= 1;
    seen.add(hashBytes(changed));
  }
  assert.equal(seen.size, 1 + Math.ceil(bytes.length / 7));
});

test('waveform peaks sit where the sound is', () => {
  const left = new Float32Array(SAMPLE_RATE * 2);
  const right = new Float32Array(SAMPLE_RATE * 2);
  left[Math.round(0.505 * SAMPLE_RATE)] = -0.5;
  right[Math.round(1.505 * SAMPLE_RATE)] = 0.25;
  const peaks = measurePeaks([left, right], SAMPLE_RATE);
  assert.equal(peaks.length, 2 * PEAKS_PER_SECOND);
  assert.deepEqual([peaks[50], peaks[150], peaks[100]], [1, 0.5, 0]);
  assert.equal(peakBetween(peaks, 0.4, 0.6), 1);
  assert.equal(peakBetween(peaks, 0.6, 1.4), 0);
  assert.equal(measurePeaks([], SAMPLE_RATE).length, 0);
  assert.equal(formatTime(125.4), '2:05');
});

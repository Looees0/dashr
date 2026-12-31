/**
 * Offline audio analysis: decodes a whole track up front, then finds bass and
 * mid onsets with per-band spectral flux. Same samples in, same events out.
 */

import { DIFFICULTY_SETTINGS } from './difficulty.ts';
import type { OnsetSensitivity } from './difficulty.ts';

export type Band = 'bass' | 'mid';

export interface BeatEvent {
  /** Seconds from the start of the track. */
  time: number;
  band: Band;
  /** 0..1, relative to the strongest onsets in the same band. */
  strength: number;
}

export interface Section {
  start: number;
  end: number;
  /** 0..1 loudness relative to the loud parts of the track. */
  energy: number;
}

/** A stretch of the track that is calm, or intense, throughout. */
export interface Passage {
  start: number;
  end: number;
  high: boolean;
}

export interface AudioAnalysis {
  duration: number;
  /** Sorted by time. */
  events: BeatEvent[];
  /** Back-to-back windows covering the whole track. */
  sections: Section[];
}

/** One value per analysis frame. */
interface BandCurves {
  readonly flux: Float32Array;
  readonly level: Float32Array;
}

/**
 * The slow part of the analysis, which is the same at every sensitivity. Pass it
 * to detectBeats to get the events, as often as needed.
 */
export interface AudioFeatures {
  duration: number;
  sections: Section[];
  frameSeconds: number;
  bands: Readonly<Record<Band, BandCurves>>;
}

export interface DecodedTrack {
  buffer: AudioBuffer;
  features: AudioFeatures;
}

const BANDS: Record<Band, { minHz: number; maxHz: number }> = {
  bass: { minHz: 20, maxHz: 150 },
  mid: { minHz: 200, maxHz: 2000 },
};

const FFT_SIZE = 2048;
const HOP = 512;
const SECTION_SECONDS = 2;
/** Tracks whose energy varies less than this have no distinct loud passages. */
const MIN_DROP_RANGE = 0.12;

/**
 * Compresses magnitudes so quiet and loud passages both yield usable flux.
 * Much higher values make a kick's faint mid-band click look like a snare.
 */
const LOG_GAIN = 20;
/** Two onsets of one band closer than this are one hit. */
const MIN_ONSET_GAP = 0.1;
/** Half-width of the window used for the adaptive threshold. */
const THRESHOLD_WINDOW = 0.4;
/** Onsets quieter than this fraction of the louder band's loud level are ignored. */
const LEVEL_FLOOR = 0.03;
/**
 * Any sharp attack smears faintly into every band. An onset this much quieter
 * than the other band at the same moment is that smear, not a hit of its own.
 */
const SMEAR_RATIO = 0.12;
/**
 * Flux peaks as soon as a hit enters the leading half of the analysis window,
 * slightly before the window is centred on it. Measured on synthetic kicks and
 * snares (see tests/audioAnalyzer.test.ts).
 */
const ONSET_LEAD = 0.008;

export async function decodeAndMeasure(
  context: BaseAudioContext,
  data: ArrayBuffer,
  onProgress?: (fraction: number) => void,
): Promise<DecodedTrack> {
  const buffer = await context.decodeAudioData(data);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const features = await measureSamples(channels, buffer.sampleRate, onProgress);
  return { buffer, features };
}

export async function analyzeSamples(
  channels: readonly Float32Array[],
  sampleRate: number,
  sensitivity?: OnsetSensitivity,
): Promise<AudioAnalysis> {
  return detectBeats(await measureSamples(channels, sampleRate), sensitivity);
}

export async function measureSamples(
  channels: readonly Float32Array[],
  sampleRate: number,
  onProgress?: (fraction: number) => void,
): Promise<AudioFeatures> {
  const samples = mixToNormalizedMono(channels);
  const duration = samples.length / sampleRate;
  const frameCount = Math.floor(samples.length / HOP) + 1;
  const frameSeconds = HOP / sampleRate;

  const rms = new Float32Array(frameCount);
  const trackers = {
    bass: new BandTracker(BANDS.bass, sampleRate, frameCount),
    mid: new BandTracker(BANDS.mid, sampleRate, frameCount),
  };

  const fft = new Fft(FFT_SIZE);
  const window = hann(FFT_SIZE);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);

  let lastYield = performance.now();
  for (let frame = 0; frame < frameCount; frame++) {
    // Frame n is centred on sample n * HOP; samples outside the track are 0.
    const offset = frame * HOP - FFT_SIZE / 2;
    let sumSquares = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const sample = samples[offset + i] ?? 0;
      sumSquares += sample * sample;
      re[i] = sample * window[i];
      im[i] = 0;
    }
    rms[frame] = Math.sqrt(sumSquares / FFT_SIZE);

    fft.transform(re, im);
    trackers.bass.push(frame, re, im);
    trackers.mid.push(frame, re, im);

    if ((frame & 63) === 0 && performance.now() - lastYield > 40) {
      onProgress?.(frame / frameCount);
      await yieldToBrowser();
      lastYield = performance.now();
    }
  }
  onProgress?.(1);

  return { duration, sections: buildSections(rms, frameSeconds, duration), frameSeconds, bands: trackers };
}

/** Finds the onsets in both bands. Takes milliseconds, unlike measuring the track. */
export function detectBeats(
  { duration, sections, frameSeconds, bands: { bass, mid } }: AudioFeatures,
  sensitivity: OnsetSensitivity = DIFFICULTY_SETTINGS.normal.onsets,
): AudioAnalysis {
  const minLevel = LEVEL_FLOOR * Math.max(percentile(bass.level, 0.95), percentile(mid.level, 0.95));
  const events = [
    ...pickOnsets('bass', bass, mid, frameSeconds, minLevel, sensitivity),
    ...pickOnsets('mid', mid, bass, frameSeconds, minLevel, sensitivity),
  ].sort((a, b) => a.time - b.time || a.band.localeCompare(b.band));
  return { duration, events, sections };
}

/**
 * Splits the track into alternating calm and high-energy passages, such as verses
 * and choruses. "High" is relative to the track's own range, so an evenly loud
 * track is a single calm passage. Changes are moved onto a nearby bass hit if
 * there is one.
 */
export function findPassages({ sections, events }: Pick<AudioAnalysis, 'sections' | 'events'>): Passage[] {
  if (sections.length === 0) return [];
  // Averaging over neighbours ignores one-section dips and spikes, yet still
  // crosses the thresholds below exactly where a clean change happens.
  const last = sections.length - 1;
  const energy = sections.map(
    (s, i) => (sections[Math.max(0, i - 1)].energy + s.energy + sections[Math.min(last, i + 1)].energy) / 3,
  );
  const sorted = energy.toSorted((a, b) => a - b);
  const low = sorted[Math.floor(last * 0.1)];
  const range = sorted[Math.ceil(last * 0.9)] - low;
  const end = sections[last].end;
  if (range < MIN_DROP_RANGE) return [{ start: 0, end, high: false }];

  let current: Passage = { start: 0, end, high: energy[0] >= low + 0.6 * range };
  const passages = [current];
  for (let i = 1; i < energy.length; i++) {
    const changes = current.high ? energy[i] <= low + 0.4 * range : energy[i] >= low + 0.6 * range;
    if (!changes) continue;
    const change = locateChange(sections, i);
    const time = Math.max(current.start, nearestBass(events, change) ?? change);
    current.end = time;
    current = { start: time, end, high: !current.high };
    passages.push(current);
  }
  return passages;
}

/** Times at which the track moves up into a high-energy passage. */
export function findDrops(analysis: Pick<AudioAnalysis, 'sections' | 'events'>): number[] {
  return findPassages(analysis)
    .filter((passage, i) => i > 0 && passage.high)
    .map((passage) => passage.start);
}

/**
 * Pins down a change between sections `index - 1` and `index` more finely than
 * the sections themselves: a section the change falls inside has a mix of the
 * old and the new power, in proportion to how long each lasts.
 */
function locateChange(sections: readonly Section[], index: number): number {
  const power = (i: number) => sections[Math.min(Math.max(i, 0), sections.length - 1)].energy ** 2;
  const before = power(index - 2);
  const after = power(index + 1);
  if (Math.abs(after - before) < 0.01) return sections[index].start;
  let time = sections[index].end;
  for (const i of [index - 1, index]) {
    const share = Math.min(1, Math.max(0, (power(i) - before) / (after - before)));
    time -= share * (sections[i].end - sections[i].start);
  }
  return time;
}

/** Time of the bass hit closest to `time`, if one is within half a section. */
export function nearestBass(events: readonly BeatEvent[], time: number): number | null {
  let best: number | null = null;
  for (const event of events) {
    if (event.band !== 'bass' || Math.abs(event.time - time) > SECTION_SECONDS / 2) continue;
    if (best === null || Math.abs(event.time - time) < Math.abs(best - time)) best = event.time;
  }
  return best;
}

/** Energy of the section containing `time`. */
export function energyAt(sections: readonly Section[], time: number): number {
  if (sections.length === 0) return 0;
  const index = Math.floor(time / SECTION_SECONDS);
  return sections[Math.min(Math.max(index, 0), sections.length - 1)].energy;
}

/** Tracks one frequency band's level and spectral flux, frame by frame. */
class BandTracker implements BandCurves {
  readonly flux: Float32Array;
  readonly level: Float32Array;
  private readonly firstBin: number;
  private readonly lastBin: number;
  private readonly previous: Float32Array;

  constructor(band: { minHz: number; maxHz: number }, sampleRate: number, frameCount: number) {
    const binHz = sampleRate / FFT_SIZE;
    this.firstBin = Math.max(1, Math.ceil(band.minHz / binHz));
    this.lastBin = Math.min(FFT_SIZE / 2 - 1, Math.floor(band.maxHz / binHz));
    this.previous = new Float32Array(this.lastBin - this.firstBin + 1);
    this.flux = new Float32Array(frameCount);
    this.level = new Float32Array(frameCount);
  }

  push(frame: number, re: Float32Array, im: Float32Array): void {
    let flux = 0;
    let power = 0;
    for (let bin = this.firstBin; bin <= this.lastBin; bin++) {
      // Scaled so a full-scale sine reads as 1.
      const magnitude = Math.hypot(re[bin], im[bin]) * (4 / FFT_SIZE);
      power += magnitude * magnitude;
      const compressed = Math.log1p(LOG_GAIN * magnitude);
      const slot = bin - this.firstBin;
      flux += Math.max(0, compressed - this.previous[slot]);
      this.previous[slot] = compressed;
    }
    this.flux[frame] = flux / this.previous.length;
    this.level[frame] = Math.sqrt(power);
  }
}

function pickOnsets(
  band: Band,
  tracker: BandCurves,
  otherBand: BandCurves,
  frameSeconds: number,
  minLevel: number,
  sensitivity: OnsetSensitivity,
): BeatEvent[] {
  if (minLevel <= 1e-6) return []; // Silent track.

  const { flux, level } = tracker;
  const reach = Math.round(THRESHOLD_WINDOW / frameSeconds);

  // Prefix sums give the local mean and deviation in O(1) per frame.
  const sum = new Float64Array(flux.length + 1);
  const sumSquares = new Float64Array(flux.length + 1);
  for (let i = 0; i < flux.length; i++) {
    sum[i + 1] = sum[i] + flux[i];
    sumSquares[i + 1] = sumSquares[i] + flux[i] * flux[i];
  }

  const peaks: { frame: number; flux: number }[] = [];
  for (let i = 0; i < flux.length; i++) {
    const value = flux[i];
    if (value <= 0 || !isLocalMaximum(flux, i, 3)) continue;

    const from = Math.max(0, i - reach);
    const to = Math.min(flux.length, i + reach + 1);
    const mean = (sum[to] - sum[from]) / (to - from);
    const variance = (sumSquares[to] - sumSquares[from]) / (to - from) - mean * mean;
    if (value < mean + sensitivity.stds * Math.sqrt(Math.max(0, variance))) continue;

    // The hit's level peaks a few frames after its flux does.
    const hitLevel = maxIn(level, i, i + 5);
    if (hitLevel < Math.max(minLevel, SMEAR_RATIO * maxIn(otherBand.level, i, i + 5))) continue;

    peaks.push({ frame: i, flux: value });
  }
  if (peaks.length === 0) return [];

  const strong = percentile(Float32Array.from(peaks, (p) => p.flux), 0.9);
  const kept: { frame: number; flux: number }[] = [];
  for (const peak of peaks) {
    if (peak.flux < sensitivity.floor * strong) continue;
    const last = kept[kept.length - 1];
    if (last && (peak.frame - last.frame) * frameSeconds < MIN_ONSET_GAP) {
      if (peak.flux > last.flux) kept[kept.length - 1] = peak;
    } else {
      kept.push(peak);
    }
  }

  return kept.map((peak) => ({
    time: Math.max(0, peak.frame * frameSeconds + ONSET_LEAD),
    band,
    strength: Math.min(1, peak.flux / strong),
  }));
}

function maxIn(values: Float32Array, from: number, to: number): number {
  let max = 0;
  for (let i = from; i < Math.min(to, values.length); i++) max = Math.max(max, values[i]);
  return max;
}

function isLocalMaximum(values: Float32Array, index: number, radius: number): boolean {
  for (let i = Math.max(0, index - radius); i <= Math.min(values.length - 1, index + radius); i++) {
    // Ties go to the earlier frame.
    if (values[i] > values[index] || (values[i] === values[index] && i < index)) return false;
  }
  return true;
}

function buildSections(rms: Float32Array, frameSeconds: number, duration: number): Section[] {
  const loud = percentile(rms, 0.95);
  const sections: Section[] = [];
  for (let start = 0; start < duration; start += SECTION_SECONDS) {
    const end = Math.min(duration, start + SECTION_SECONDS);
    const from = Math.floor(start / frameSeconds);
    const to = Math.min(rms.length, Math.max(from + 1, Math.floor(end / frameSeconds)));
    let sumSquares = 0;
    for (let i = from; i < to; i++) sumSquares += rms[i] * rms[i];
    const sectionRms = Math.sqrt(sumSquares / (to - from));
    sections.push({ start, end, energy: loud > 1e-5 ? Math.min(1, sectionRms / loud) : 0 });
  }
  return sections;
}

/** Averages channels and scales the peak to 1, so results ignore mastering volume. */
function mixToNormalizedMono(channels: readonly Float32Array[]): Float32Array {
  const mono = new Float32Array(channels[0]?.length ?? 0);
  for (const channel of channels) {
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i];
  }
  let peak = 0;
  for (let i = 0; i < mono.length; i++) peak = Math.max(peak, Math.abs(mono[i]));
  if (peak > 1e-4) for (let i = 0; i < mono.length; i++) mono[i] /= peak;
  return mono;
}

function percentile(values: Float32Array, fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

function hann(size: number): Float32Array {
  return Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
}

/** A macrotask that, unlike setTimeout, is not throttled in background tabs. */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** In-place radix-2 FFT with precomputed tables. */
class Fft {
  private readonly size: number;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly reversed: Uint32Array;

  constructor(size: number) {
    this.size = size;
    this.cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this.sin = Float32Array.from({ length: size / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / size));
    const bits = Math.log2(size);
    this.reversed = Uint32Array.from({ length: size }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      return r;
    });
  }

  transform(re: Float32Array, im: Float32Array): void {
    const { size, cos, sin, reversed } = this;
    for (let i = 0; i < size; i++) {
      const j = reversed[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half) {
        for (let k = 0; k < half; k++) {
          const a = start + k;
          const b = a + half;
          const wr = cos[k * stride];
          const wi = sin[k * stride];
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }
}

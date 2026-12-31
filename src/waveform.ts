/**
 * The song preview in the menu. The upper strip is the whole track, with its
 * high-energy parts marked; the lower one is a close-up with every detected beat.
 */

import { findDrops, findPassages } from './audioAnalyzer.ts';
import type { AudioAnalysis, Passage } from './audioAnalyzer.ts';
import { lookAt } from './palette.ts';
import type { SongSection } from './songSections.ts';
import { clamp, firstPast } from './physics.ts';

export const PEAKS_PER_SECOND = 100;

/** Seconds across the close-up. */
const CLOSE_UP_SECONDS = 8;
/** Share of the canvas height taken by the overview, and by the gap below it. */
const OVERVIEW_SHARE = 0.56;
const GAP_SHARE = 0.06;
/** Pixels from one bar to the next, and how many of them are filled. */
const BAR_PITCH = 3;
const BAR_WIDTH = 2;
/** Seconds that an arrow key moves by. */
const KEY_STEP = 5;

const BASS_COLOR = '#ffd23f';
const MID_COLOR = '#ffffff';

/** The loudest sample in each 1/PEAKS_PER_SECOND of the track, scaled so the maximum is 1. */
export function measurePeaks(channels: readonly Float32Array[], sampleRate: number): Float32Array {
  const length = channels[0]?.length ?? 0;
  const peaks = new Float32Array(Math.ceil((length / sampleRate) * PEAKS_PER_SECOND));
  let loudest = 0;
  for (const channel of channels) {
    for (let i = 0; i < peaks.length; i++) {
      const from = Math.floor((i * sampleRate) / PEAKS_PER_SECOND);
      const to = Math.min(length, Math.floor(((i + 1) * sampleRate) / PEAKS_PER_SECOND));
      let peak = peaks[i];
      for (let j = from; j < to; j++) peak = Math.max(peak, Math.abs(channel[j]));
      peaks[i] = peak;
      loudest = Math.max(loudest, peak);
    }
  }
  if (loudest > 1e-4) for (let i = 0; i < peaks.length; i++) peaks[i] /= loudest;
  return peaks;
}

/** The highest peak between two times. */
export function peakBetween(peaks: Float32Array, from: number, to: number): number {
  const first = Math.max(0, Math.floor(from * PEAKS_PER_SECOND));
  const last = Math.min(peaks.length, Math.max(first + 1, Math.ceil(to * PEAKS_PER_SECOND)));
  let peak = 0;
  for (let i = first; i < last; i++) peak = Math.max(peak, peaks[i]);
  return peak;
}

export function formatTime(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Part of the canvas, in CSS pixels, showing the song from `from` to `to` seconds. */
interface Strip {
  y: number;
  height: number;
  from: number;
  to: number;
}

export class Waveform {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  /** Called with the song time that was clicked. */
  private readonly onPick: (time: number) => void;

  private peaks: Float32Array = new Float32Array(0);
  private analysis: AudioAnalysis = { duration: 0, events: [], sections: [] };
  private highs: readonly Passage[] = [];
  private drops: readonly number[] = [];
  private sections: readonly SongSection[] = [];

  private width = 0;
  private height = 0;
  /** Song time that was last picked, or is playing. */
  private position = 0;
  private playing = false;
  private hover: number | null = null;
  /** Whether the pointer is on the overview, which then moves the close-up. */
  private hoverMovesCloseUp = false;
  /** Drawing is skipped while nothing changes. */
  private dirty = true;

  constructor(canvas: HTMLCanvasElement, onPick: (time: number) => void) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available in this browser.');
    this.canvas = canvas;
    this.ctx = ctx;
    this.onPick = onPick;

    canvas.addEventListener('pointermove', (event) => this.pointAt(event));
    canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.dirty = true;
    });
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      this.pointAt(event);
      if (this.hover !== null) this.onPick(this.hover);
    });
    canvas.addEventListener('keydown', (event) => {
      const { duration } = this.analysis;
      const moves: Record<string, number> = {
        ArrowLeft: this.position - KEY_STEP,
        ArrowRight: this.position + KEY_STEP,
        Home: 0,
        End: duration - KEY_STEP,
      };
      const to = moves[event.key];
      if (to === undefined) return;
      event.preventDefault();
      this.onPick(clamp(to, 0, duration));
    });
    new ResizeObserver(() => (this.dirty = true)).observe(canvas);
  }

  /** Shows another song, or the same one at another sensitivity. */
  setTrack(peaks: Float32Array, analysis: AudioAnalysis, sections: readonly SongSection[]): void {
    const isNewSong = peaks !== this.peaks;
    this.peaks = peaks;
    this.analysis = analysis;
    this.highs = findPassages(analysis).filter((passage) => passage.high);
    this.drops = findDrops(analysis);
    this.sections = sections;
    // Opens on the first drop, which shows more than the intro does.
    if (isNewSong) this.setPosition(this.drops[0] ?? 0, false);
    this.canvas.setAttribute('aria-valuemax', String(Math.floor(analysis.duration)));
    this.dirty = true;
  }

  get currentPosition(): number {
    return this.position;
  }

  setPosition(time: number, playing: boolean): void {
    if (time === this.position && playing === this.playing) return;
    this.position = time;
    this.playing = playing;
    this.dirty = true;
    const label = formatTime(time);
    if (this.canvas.getAttribute('aria-valuetext') === label) return;
    this.canvas.setAttribute('aria-valuenow', String(Math.round(time)));
    this.canvas.setAttribute('aria-valuetext', label);
  }

  /** Call once per frame while the menu is open. */
  draw(): void {
    if (!this.dirty) return;
    this.fitToElement();
    if (this.width === 0 || this.analysis.duration === 0) return;
    this.dirty = false;
    const { ctx, width, height } = this;
    ctx.clearRect(0, 0, width, height);

    const overview = this.overview();
    const closeUp = this.closeUp();
    this.drawHighs(overview, 0.2);
    this.drawBars(overview);
    this.drawOverviewBeats(overview);
    this.drawDrops(overview);
    this.drawHighs(closeUp, 0.12);
    this.drawBars(closeUp);
    this.drawBeats(closeUp);
    this.drawDrops(closeUp);

    // The part of the overview that the close-up magnifies.
    const x0 = this.xOf(overview, closeUp.from);
    const x1 = this.xOf(overview, closeUp.to);
    ctx.strokeStyle = 'rgb(255 255 255 / 0.75)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x0 + 0.75, overview.y + 0.75, x1 - x0 - 1.5, overview.height - 1.5, 3);
    ctx.stroke();

    for (const strip of [overview, closeUp]) this.drawCursor(strip, this.position, '#fff', 2);
    if (this.hover !== null) this.drawHover(this.hover, overview, closeUp);
  }

  private fitToElement(): void {
    const { canvas, ctx } = this;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    this.width = canvas.clientWidth;
    this.height = canvas.clientHeight;
    canvas.width = Math.round(this.width * ratio);
    canvas.height = Math.round(this.height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  private overview(): Strip {
    return { y: 0, height: this.height * OVERVIEW_SHARE, from: 0, to: this.analysis.duration };
  }

  private closeUp(): Strip {
    const { duration } = this.analysis;
    const span = Math.min(CLOSE_UP_SECONDS, duration);
    // While the song plays the close-up has to follow it, not the pointer.
    const follows = !this.playing && this.hoverMovesCloseUp && this.hover !== null ? this.hover : this.position;
    const from = clamp(follows - span / 2, 0, duration - span);
    const y = this.height * (OVERVIEW_SHARE + GAP_SHARE);
    return { y, height: this.height - y, from, to: from + span };
  }

  private xOf({ from, to }: Strip, time: number): number {
    return ((time - from) / (to - from)) * this.width;
  }

  private pointAt(event: PointerEvent): void {
    const box = this.canvas.getBoundingClientRect();
    const onOverview = event.clientY - box.top < box.height * (OVERVIEW_SHARE + GAP_SHARE / 2);
    // Read the close-up before moving it, so that it doesn't slide under the pointer.
    if (this.hoverMovesCloseUp && !onOverview && !this.playing && this.hover !== null) {
      this.position = this.hover;
    }
    this.hoverMovesCloseUp = onOverview;
    const { from, to } = onOverview ? this.overview() : this.closeUp();
    const share = clamp((event.clientX - box.left) / box.width, 0, 1);
    this.hover = from + share * (to - from);
    this.dirty = true;
  }

  private drawHighs(strip: Strip, alpha: number): void {
    const { ctx } = this;
    for (const { start, end } of this.highs) {
      if (end <= strip.from || start >= strip.to) continue;
      const x0 = Math.max(0, this.xOf(strip, start));
      const x1 = Math.min(this.width, this.xOf(strip, end));
      // A second in, the colours have finished changing.
      ctx.fillStyle = `hsl(${this.hueAt(start + 1)} 100% 55% / ${alpha})`;
      ctx.fillRect(x0, strip.y, x1 - x0, strip.height);
    }
  }

  /** Mirrored bars in the colour the level has at that moment, brighter in the loud parts. */
  private drawBars(strip: Strip): void {
    const { ctx, width } = this;
    const middle = strip.y + strip.height / 2;
    const seconds = (strip.to - strip.from) * (BAR_PITCH / width);
    for (let x = 0; x < width; x += BAR_PITCH) {
      const time = strip.from + (x / width) * (strip.to - strip.from);
      const isHigh = this.highs.some(({ start, end }) => time >= start && time < end);
      const half = Math.max(0.5, peakBetween(this.peaks, time, time + seconds) * strip.height * 0.42);
      ctx.fillStyle = `hsl(${this.hueAt(time)} ${isHigh ? '100% 64%' : '60% 46%'})`;
      ctx.fillRect(x, middle - half, BAR_WIDTH, half * 2);
    }
  }

  /** The whole song has too many beats to tell apart, so here they show how dense it is. */
  private drawOverviewBeats(strip: Strip): void {
    const { ctx } = this;
    ctx.globalAlpha = 0.4;
    for (const { time, band } of this.analysis.events) {
      ctx.fillStyle = band === 'bass' ? BASS_COLOR : MID_COLOR;
      const y = strip.y + strip.height - (band === 'bass' ? 4 : 8);
      ctx.fillRect(this.xOf(strip, time) - 0.5, y, 1, 3);
    }
    ctx.globalAlpha = 1;
  }

  /** Bass beats hang down from the top and mid beats stand on the bottom; stronger is longer. */
  private drawBeats(strip: Strip): void {
    const { ctx } = this;
    const { events } = this.analysis;
    const bottom = strip.y + strip.height;
    for (let i = firstPast(events, strip.from, (event) => event.time); i < events.length; i++) {
      const { time, band, strength } = events[i];
      if (time > strip.to) break;
      const x = this.xOf(strip, time);
      const length = strip.height * (0.2 + 0.25 * strength);
      const isBass = band === 'bass';
      ctx.fillStyle = isBass ? BASS_COLOR : MID_COLOR;
      ctx.fillRect(x - 1, isBass ? strip.y : bottom - length, 2, length);
      ctx.beginPath();
      ctx.arc(x, isBass ? strip.y + length : bottom - length, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawDrops(strip: Strip): void {
    const { ctx } = this;
    ctx.font = '700 11px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    /** Where the last label ends, since crowded drops have no room for one each. */
    let labelledTo = -Infinity;
    for (const time of this.drops) {
      if (time < strip.from || time > strip.to) continue;
      const x = this.xOf(strip, time);
      const color = `hsl(${this.hueAt(time + 1)} 100% 72%)`;
      ctx.fillStyle = color;
      ctx.fillRect(x - 1, strip.y, 2, strip.height);
      if (x < labelledTo || x + 38 > this.width) continue;
      ctx.beginPath();
      ctx.roundRect(x - 1, strip.y, 38, 15, [0, 3, 3, 0]);
      ctx.fill();
      ctx.fillStyle = '#07131f';
      ctx.fillText('Drop', x + 5, strip.y + 8);
      labelledTo = x + 44;
    }
  }

  private drawCursor(strip: Strip, time: number, color: string, width: number): void {
    if (time < strip.from || time > strip.to) return;
    this.ctx.fillStyle = color;
    this.ctx.fillRect(this.xOf(strip, time) - width / 2, strip.y, width, strip.height);
  }

  private drawHover(time: number, overview: Strip, closeUp: Strip): void {
    const { ctx } = this;
    for (const strip of [overview, closeUp]) this.drawCursor(strip, time, 'rgb(255 255 255 / 0.6)', 1);
    const strip = this.hoverMovesCloseUp ? overview : closeUp;
    const x = clamp(this.xOf(strip, time), 22, this.width - 22);
    const y = strip.y + strip.height - 20;
    ctx.fillStyle = 'rgb(7 19 31 / 0.85)';
    ctx.beginPath();
    ctx.roundRect(x - 20, y, 40, 18, 3);
    ctx.fill();
    ctx.font = '700 12px system-ui, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(formatTime(time), x, y + 9.5);
  }

  private hueAt(time: number): number {
    return lookAt(this.sections, time).main;
  }
}

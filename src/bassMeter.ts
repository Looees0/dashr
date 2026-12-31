/** Turns the live low end of the music into a 0..1 pulse that jumps on bass hits. */

const FFT_SIZE = 1024;
const MIN_HZ = 20;
const MAX_HZ = 150;

/** How quickly the pulse fades after a hit, per second. */
const PULSE_DECAY = 7;
/** Seconds over which the "normal" bass level adapts. */
const AVERAGE_TIME = 0.3;
/** Rises above the average smaller than this are wobble, not hits. */
const DEAD_ZONE = 0.03;
/** Hits are scaled by the strongest recent one, but never by less than this. */
const MIN_PEAK = 0.12;
/** Seconds over which the strongest recent hit is forgotten. */
const PEAK_TIME = 6;

/** Detects hits as rises above a running average, so a held bass note doesn't stay lit. */
export class BassPulse {
  private average = 0;
  private peak = MIN_PEAK;
  private pulse = 0;

  /** `level` is the current bass level, 0..1. Returns the pulse, 0..1. */
  update(level: number, dt: number): number {
    const rise = Math.max(0, level - this.average - DEAD_ZONE);
    this.average += (level - this.average) * (1 - Math.exp(-dt / AVERAGE_TIME));
    this.peak = Math.max(MIN_PEAK, rise, this.peak * Math.exp(-dt / PEAK_TIME));
    this.pulse = Math.max(this.pulse * Math.exp(-dt * PULSE_DECAY), rise / this.peak);
    return this.pulse;
  }
}

export class BassMeter {
  /** Route the music through this node; it passes audio on unchanged. */
  readonly input: AnalyserNode;
  private readonly bins: Uint8Array<ArrayBuffer>;
  private readonly firstBin: number;
  private readonly lastBin: number;
  private readonly pulse = new BassPulse();

  constructor(context: BaseAudioContext) {
    // No built-in smoothing: it is applied per read, so it would depend on frame rate.
    this.input = new AnalyserNode(context, {
      fftSize: FFT_SIZE,
      smoothingTimeConstant: 0,
      minDecibels: -60,
      maxDecibels: -10,
    });
    this.bins = new Uint8Array(this.input.frequencyBinCount);
    const binHz = context.sampleRate / FFT_SIZE;
    this.firstBin = Math.max(1, Math.round(MIN_HZ / binHz));
    this.lastBin = Math.max(this.firstBin, Math.floor(MAX_HZ / binHz));
  }

  /** Call once per frame. Returns the pulse, which just fades while not `playing`. */
  update(dt: number, playing: boolean): number {
    if (!playing) return this.pulse.update(0, dt);
    this.input.getByteFrequencyData(this.bins);
    let sum = 0;
    for (let i = this.firstBin; i <= this.lastBin; i++) sum += this.bins[i];
    return this.pulse.update(sum / (255 * (this.lastBin - this.firstBin + 1)), dt);
  }
}

/**
 * Everything between the decoded track and the speakers: scheduling, the audio
 * offset, volume, and the bass meter that listens in.
 */

import type { AudioClock } from './audioClock.ts';
import { BassMeter } from './bassMeter.ts';
import type { MusicPlayer } from './gameEngine.ts';
import { clamp } from './physics.ts';

/** Seconds over which the volume follows the slider, so that it doesn't crackle. */
const VOLUME_SMOOTHING = 0.02;
/** A source can't start in the past, so aim at least this far ahead. */
const MIN_LEAD = 0.005;

/**
 * When to start a source, and where in the track, so that `from` is heard at
 * `when` through speakers that lag by `offset`. If that moment is already past,
 * it joins in late but in the right place.
 */
export function scheduleStart(
  when: number,
  from: number,
  offset: number,
  now: number,
): { at: number; from: number } {
  const ideal = when - offset;
  const at = Math.max(ideal, now + MIN_LEAD);
  return { at, from: from + (at - ideal) };
}

export class MusicOutput {
  readonly bass: BassMeter;
  private readonly context: AudioContext;
  private readonly clock: AudioClock;
  private readonly input: GainNode;
  private readonly volume: GainNode;
  /** Holds the bass meter back until the speakers have caught up. */
  private readonly meterDelay: DelayNode;
  private offset = 0;

  constructor(context: AudioContext, clock: AudioClock) {
    this.context = context;
    this.clock = clock;
    this.input = new GainNode(context);
    this.volume = new GainNode(context);
    this.meterDelay = new DelayNode(context, { maxDelayTime: 1 });
    this.bass = new BassMeter(context);
    this.input.connect(this.volume).connect(context.destination);
    // Metered before the volume, so that quiet listening doesn't dim the visuals.
    this.input.connect(this.meterDelay).connect(this.bass.input);
  }

  /** `level` is the slider's position, 0..1. Squared, because hearing is not linear. */
  setVolume(level: number): void {
    this.volume.gain.setTargetAtTime(clamp(level, 0, 1) ** 2, this.context.currentTime, VOLUME_SMOOTHING);
  }

  /**
   * Seconds by which the sound arrives later than the picture; negative if the
   * picture is the late one. Applies from the next time the music starts.
   */
  setOffset(seconds: number): void {
    this.offset = seconds;
    this.meterDelay.delayTime.value = Math.max(0, this.offset);
  }

  createPlayer(buffer: AudioBuffer): MusicPlayer {
    let source: AudioBufferSourceNode | null = null;
    const { clock } = this;
    const stop = () => {
      source?.stop();
      source?.disconnect();
      source = null;
    };
    return {
      get currentTime() {
        return clock.now;
      },
      play: (when, from) => {
        stop();
        const start = scheduleStart(when, from, this.offset, this.context.currentTime);
        source = new AudioBufferSourceNode(this.context, { buffer });
        source.connect(this.input);
        source.start(start.at, start.from);
      },
      stop,
    };
  }
}

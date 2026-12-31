/**
 * AudioContext.currentTime only advances in chunks (about 10 ms on Windows), so
 * reading it raw makes scrolling stutter on fast displays. This clock fills in
 * the gaps with the system timer while continuously re-locking to the audio
 * clock: it can't drift, and it is never more than MAX_ERROR away from it.
 */

const MAX_ERROR = 0.03;
/** How quickly the lock follows the audio clock, in seconds. */
const LOCK_TIME = 0.15;

export class AudioClock {
  /** Audio time as of the last tick, in seconds. Constant within a frame. */
  now = 0;
  /** Estimated audio time minus system time; null when not locked. */
  private offset: number | null = null;
  private lastSystemTime = 0;

  /** Call once per frame with the raw clock readings, both in seconds. */
  tick(audioTime: number, systemTime: number, running: boolean): void {
    if (!running) {
      this.offset = null;
      this.now = Math.max(this.now, audioTime);
      return;
    }

    const measured = audioTime - systemTime;
    if (this.offset === null || Math.abs(measured - this.offset) > MAX_ERROR) {
      this.offset = measured;
    } else {
      const follow = 1 - Math.exp(-(systemTime - this.lastSystemTime) / LOCK_TIME);
      this.offset += (measured - this.offset) * follow;
    }
    this.lastSystemTime = systemTime;
    // Never run backwards: a slightly early estimate waits for the audio instead.
    this.now = Math.max(this.now, systemTime + this.offset);
  }
}

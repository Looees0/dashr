/**
 * Where the player is at any moment of the song. Speed portals split the song
 * into stretches of constant speed; position is looked up from the time, never
 * accumulated, so it cannot drift from the audio clock.
 */

export interface SpeedSegment {
  /** Song time and position at which this speed begins. */
  time: number;
  x: number;
  /** Blocks per second. */
  speed: number;
}

/** Sorted by time and never empty. The first segment also covers everything before it. */
export type Timeline = readonly SpeedSegment[];

/** `changes` are sorted by time; the first one sets the starting speed. */
export function buildTimeline(changes: readonly { time: number; speed: number }[]): Timeline {
  const segments: SpeedSegment[] = [];
  for (const { time, speed } of changes) {
    const last = segments[segments.length - 1];
    if (last?.speed === speed) continue;
    segments.push({ time, speed, x: last ? last.x + (time - last.time) * last.speed : time * speed });
  }
  return segments;
}

export function segmentAt(timeline: Timeline, time: number): SpeedSegment {
  let i = timeline.length - 1;
  while (i > 0 && timeline[i].time > time) i--;
  return timeline[i];
}

export function positionAt(timeline: Timeline, time: number): number {
  const segment = segmentAt(timeline, time);
  return segment.x + (time - segment.time) * segment.speed;
}

/** Blocks per second at `time`. */
export function speedAt(timeline: Timeline, time: number): number {
  return segmentAt(timeline, time).speed;
}

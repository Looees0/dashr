/** What each difficulty changes. Normal is the reference the others are tuned against. */

export const DIFFICULTIES = ['easy', 'normal', 'hard', 'insane'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/** How far a peak must stand out to be detected as an onset. */
export interface OnsetSensitivity {
  /** Standard deviations above the local average. */
  stds: number;
  /** Fraction of the band's strong peaks. */
  floor: number;
}

export interface DifficultySettings {
  onsets: OnsetSensitivity;
  /** Beats weaker than this are skipped in silence; loud parts let through 0.3 less. */
  minStrength: number;
  /** Multiplies the scroll speed, on top of the speed portals. */
  speed: number;
  /**
   * Shortest time between two cube jumps, in seconds. 0 leaves only the physical
   * limits, which hold at every difficulty: ground spikes never get closer than
   * 1.15 jumps, and no jump comes before the last one can land.
   */
  jumpGap: number;
  /** Extra seconds between jumps in the calmest parts. */
  calmRest: number;
  /** Multiplies the time between obstacles in ship corridors. */
  flightGap: number;
  /** Shortest time between two of the ball's changes of side, in seconds. A crossing takes up to 0.35. */
  ballGap: number;
  /** Whether the song may turn into wave tunnels. Without them its loud parts are for the other modes. */
  allowWave: boolean;
}

export const DIFFICULTY_SETTINGS: Readonly<Record<Difficulty, DifficultySettings>> = {
  easy: { onsets: { stds: 1.5, floor: 0.25 }, minStrength: 0.55, speed: 0.9, jumpGap: 0.75, calmRest: 1.6, flightGap: 1.35, ballGap: 0.85, allowWave: false },
  normal: { onsets: { stds: 1, floor: 0.12 }, minStrength: 0.45, speed: 1, jumpGap: 0, calmRest: 1.2, flightGap: 1, ballGap: 0.52, allowWave: true },
  hard: { onsets: { stds: 0.7, floor: 0.08 }, minStrength: 0.36, speed: 1.12, jumpGap: 0, calmRest: 0.6, flightGap: 0.9, ballGap: 0.47, allowWave: true },
  insane: { onsets: { stds: 0.4, floor: 0.05 }, minStrength: 0.3, speed: 1.25, jumpGap: 0, calmRest: 0, flightGap: 0.8, ballGap: 0.43, allowWave: true },
};

export function isDifficulty(value: unknown): value is Difficulty {
  return DIFFICULTIES.includes(value as Difficulty);
}

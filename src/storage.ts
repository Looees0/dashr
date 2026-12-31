/** Settings and best runs, kept in localStorage. Works without it, but then forgets. */

import { DIFFICULTIES, isDifficulty } from './difficulty.ts';
import type { Difficulty } from './difficulty.ts';
import { clamp } from './physics.ts';

export interface Settings {
  difficulty: Difficulty;
  /** Milliseconds by which the sound arrives later than the picture. */
  offsetMs: number;
  /** Percent. */
  volume: number;
  autoCheckpoints: boolean;
  /** Low detail: no zoom, shake, background decoration or flashing. */
  reducedMotion: boolean;
}

/** Must stay below the restart delay, or music could be due before it is queued. */
export const MAX_OFFSET_MS = 150;
export const DEFAULT_SETTINGS: Readonly<Settings> = {
  difficulty: 'normal',
  offsetMs: 0,
  volume: 100,
  autoCheckpoints: false,
  reducedMotion: false,
};

export interface BestRun {
  /** Whole percent. */
  percent: number;
  /** Which attempt it was, or null for runs saved before this was kept. */
  attempts: number | null;
}

/** Each difficulty is a level of its own. */
export type BestRuns = Partial<Record<Difficulty, BestRun>>;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const SETTINGS_KEY = 'dashr.settings';
const bestKey = (trackHash: string) => `dashr.best.${trackHash}`;

export class SavedData {
  private readonly store: Store | null;

  constructor(store: Store | null) {
    this.store = store;
  }

  /** `prefersReducedMotion` is what the system asks for. It decides until a choice has been saved. */
  loadSettings(prefersReducedMotion: boolean = DEFAULT_SETTINGS.reducedMotion): Settings {
    const saved = this.read(SETTINGS_KEY);
    const { difficulty, offsetMs, volume, autoCheckpoints } = DEFAULT_SETTINGS;
    return {
      difficulty: isDifficulty(saved.difficulty) ? saved.difficulty : difficulty,
      offsetMs: numberIn(saved.offsetMs, -MAX_OFFSET_MS, MAX_OFFSET_MS) ?? offsetMs,
      volume: numberIn(saved.volume, 0, 100) ?? volume,
      autoCheckpoints: typeof saved.autoCheckpoints === 'boolean' ? saved.autoCheckpoints : autoCheckpoints,
      reducedMotion: typeof saved.reducedMotion === 'boolean' ? saved.reducedMotion : prefersReducedMotion,
    };
  }

  saveSettings(settings: Settings): void {
    this.write(SETTINGS_KEY, settings);
  }

  loadBest(trackHash: string): BestRuns {
    const saved = this.read(bestKey(trackHash));
    const best: BestRuns = {};
    for (const difficulty of DIFFICULTIES) {
      const run = readRun(saved[difficulty]);
      if (run) best[difficulty] = run;
    }
    return best;
  }

  /**
   * Keeps the run if it beats the stored one, which may have been set in another tab.
   * Coming equally far in fewer attempts is better too.
   */
  recordRun(trackHash: string, difficulty: Difficulty, percent: number, attempts: number): void {
    const best = this.loadBest(trackHash);
    const old = best[difficulty] ?? { percent: 0, attempts: 0 };
    const isBetter = percent > old.percent || (percent === old.percent && attempts < (old.attempts ?? Infinity));
    if (!isBetter) return;
    this.write(bestKey(trackHash), { ...best, [difficulty]: { percent, attempts } });
  }

  private read(key: string): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(this.store?.getItem(key) ?? '{}');
      return typeof value === 'object' && value !== null ? { ...value } : {};
    } catch {
      return {};
    }
  }

  private write(key: string, value: object): void {
    try {
      this.store?.setItem(key, JSON.stringify(value));
    } catch {
      // Storage is full or blocked. The game itself doesn't depend on it.
    }
  }
}

/** localStorage, or null where even touching it throws. */
export function browserStore(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * Identifies a file by its contents, so a renamed song keeps its scores. A plain
 * 53-bit hash (cyrb53): crypto.subtle is missing on pages served over a network
 * without HTTPS, such as the dev server opened from a phone.
 */
export function hashBytes(bytes: Uint8Array): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 2654435761);
    b = Math.imul(b ^ bytes[i], 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, '0');
}

/** Runs used to be saved as just their percentage. */
function readRun(saved: unknown): BestRun | null {
  const { percent: savedPercent, attempts } =
    typeof saved === 'object' && saved !== null
      ? (saved as Partial<Record<keyof BestRun, unknown>>)
      : { percent: saved, attempts: null };
  const percent = numberIn(savedPercent, 0, 100);
  return percent === null ? null : { percent, attempts: numberIn(attempts, 1, Infinity) };
}

function numberIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : null;
}

/**
 * Groups beats into musical phrases, and chooses a set-piece for each of them.
 *
 * Everything here is a pure function of the beats, so the same song always gets
 * the same phrases, in which the same set-pieces are tried in the same order.
 */

import type { Mode } from './physics.ts';

export interface Beat {
  time: number;
  isBass: boolean;
  strength: number;
}

export const CUBE_PIECES = ['spikes', 'stairs', 'bridge', 'pillars', 'orbs', 'pads', 'ceiling'] as const;
export const SHIP_PIECES = ['gates', 'curve', 'stalactites', 'saws'] as const;
export const WAVE_PIECES = ['zigzag', 'funnel', 'diamonds'] as const;
export type CubePiece = (typeof CUBE_PIECES)[number];
export type ShipPiece = (typeof SHIP_PIECES)[number];
export type WavePiece = (typeof WAVE_PIECES)[number];
export type PieceKind = CubePiece | ShipPiece | WavePiece;

/** One set-piece of the finished level. */
export interface SetPiece {
  kind: PieceKind;
  mode: Mode;
  /** Song times of its first beat and of its last one. */
  start: number;
  end: number;
}

export interface Phrase {
  /** The beats to move on: 4 to 8 of them, far enough apart, unless the part is too short. */
  pulses: readonly Beat[];
  /** Every beat from the first pulse to the last, including fast fills in between. */
  beats: readonly Beat[];
  /** The next phrase, or the end of the part, begins here. */
  until: number;
  /** 0..1 loudness of the song. */
  energy: number;
  /** For choices that should differ between phrases. */
  seed: number;
}

export const MIN_PHRASE = 4;
export const MAX_PHRASE = 8;

/**
 * Splits pulses into groups of 4 to 8 that end on a strong bass hit, which is most
 * likely a downbeat. Fewer than 4 pulses form a single short group.
 */
export function splitPhrases<T extends Pick<Beat, 'isBass' | 'strength'>>(pulses: readonly T[]): T[][] {
  const phrases: T[][] = [];
  let from = 0;
  while (from < pulses.length) {
    const left = pulses.length - from;
    let size = left;
    if (left > MAX_PHRASE) {
      // Whatever is left over must still be enough for a phrase of its own.
      const longest = Math.min(MAX_PHRASE, left - MIN_PHRASE);
      size = longest;
      let best = -1;
      for (let count = longest; count >= MIN_PHRASE; count--) {
        const { isBass, strength } = pulses[from + count - 1];
        const weight = (isBass ? 1 : 0) + strength;
        if (weight > best + 0.05) {
          best = weight;
          size = count;
        }
      }
    }
    phrases.push(pulses.slice(from, from + size));
    from += size;
  }
  return phrases;
}

/** A fixed, irregular number from 0 up to 1 for each pair of whole numbers. */
export function hash01(a: number, b: number): number {
  let h = Math.imul(a, 374761393) ^ Math.imul(b + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** How much an archetype used `age` picks ago is held back. The latest one is out entirely. */
const COOLDOWN = 1.4;
const JITTER = 0.5;

/** Set-pieces that turned out not to be playable, by phrase. */
export type Bans = ReadonlySet<string>;
export const banKey = (time: number, kind: PieceKind) => `${time}:${kind}`;

/** Ranks archetypes for each phrase. One of a kind never follows another, in any mode. */
export class PiecePicker {
  readonly pieces: SetPiece[] = [];
  private readonly bans: Bans;

  constructor(bans: Bans) {
    this.bans = bans;
  }

  /** The allowed kinds, best first. A `fitness` of 0 rules a kind out. */
  rank<K extends PieceKind>(phrase: Phrase, fitness: Readonly<Record<K, number>>): K[] {
    const { pieces, bans } = this;
    const start = phrase.pulses[0].time;
    return (Object.keys(fitness) as K[])
      .map((kind, i) => {
        const age = pieces.length - pieces.findLastIndex((piece) => piece.kind === kind);
        const isAllowed = fitness[kind] > 0 && (age > 1 || pieces.length === 0) && !bans.has(banKey(start, kind));
        const used = age <= pieces.length;
        const score = fitness[kind] - (used ? COOLDOWN / age : 0) + JITTER * hash01(phrase.seed, i);
        return { kind, isAllowed, score };
      })
      .filter(({ isAllowed }) => isAllowed)
      .sort((a, b) => b.score - a.score)
      .map(({ kind }) => kind);
  }

  use(phrase: Phrase, kind: PieceKind, mode: Mode): void {
    const { pulses } = phrase;
    this.pieces.push({ kind, mode, start: pulses[0].time, end: pulses[pulses.length - 1].time });
  }
}

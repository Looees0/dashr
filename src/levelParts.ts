/** Divides a song into parts, each with its own game mode and speed. */

import { energyAt, findPassages, nearestBass } from './audioAnalyzer.ts';
import type { AudioAnalysis, Passage } from './audioAnalyzer.ts';
import type { DifficultySettings } from './difficulty.ts';
import { SCROLL_SPEED } from './physics.ts';
import type { Mode } from './physics.ts';
import { buildTimeline } from './timeline.ts';
import type { Timeline } from './timeline.ts';

export type SpeedMultiplier = 1 | 1.5 | 2;

export interface LevelPart {
  /** Song time. Parts are back to back and cover the whole song. */
  start: number;
  end: number;
  mode: Mode;
  speed: SpeedMultiplier;
}

/** Shorter passages than this are absorbed by the one before. */
const MIN_PART_SECONDS = 7;
/** Passages longer than `max` are split into parts of about `target` seconds: drops change more often. */
const PART_SECONDS = {
  calm: { max: 26, target: 16 },
  high: { max: 18, target: 11 },
} as const;
/** How far a split may move from an even division to where the music changes: in seconds, and as a share of a part. */
const SPLIT_SEARCH_SECONDS = 4;
const SPLIT_SEARCH_SHARE = 0.25;

/** Which modes suit a passage, best first, for when they have been used equally often. */
const PREFERRED: Record<'calm' | 'high', readonly Mode[]> = {
  calm: ['ship', 'ball', 'cube'],
  high: ['wave', 'ship', 'ball', 'cube'],
};

const UNUSED: Readonly<Record<Mode, number>> = { cube: 0, ship: 0, wave: 0, ball: 0 };

/** Takes the difficulty's settings because not every difficulty uses every mode. */
export function planParts(analysis: AudioAnalysis, { allowWave }: Pick<DifficultySettings, 'allowWave'>): LevelPart[] {
  const passages = splitLong(mainPassages(analysis), analysis);

  // Calm and high passages rotate through their modes separately, so that both get
  // to use all of them.
  const uses = { calm: { ...UNUSED }, high: { ...UNUSED } };
  let mode: Mode = 'cube';
  const modes = passages.map(({ high }, i) => {
    const kind = high ? 'high' : 'calm';
    // Every level opens as an ordinary cube; after that no mode comes twice in a row.
    if (i > 0) {
      // Buildups are for the cube, whose stairs and pads can climb towards the drop.
      const isBuildup = !high && passages[i + 1]?.high;
      if (isBuildup && mode !== 'cube') mode = 'cube';
      else mode = PREFERRED[kind]
        .filter((option) => option !== mode && (allowWave || option !== 'wave'))
        .reduce((best, option) => (uses[kind][option] < uses[kind][best] ? option : best));
    }
    uses[kind][mode]++;
    return mode;
  });

  // Double speed is kept for the cube, in the louder half of its high passages: at
  // that speed a corridor can't be read in time.
  const energies = passages.map((passage) => meanEnergy(analysis, passage));
  const candidates = energies.filter((_, i) => i > 0 && passages[i].high && modes[i] === 'cube');
  const peak = candidates.toSorted((x, y) => x - y)[Math.floor(candidates.length / 2)];
  return passages.map(({ start, end, high }, i) => {
    const speed = !high || i === 0 ? 1 : modes[i] === 'cube' && energies[i] >= peak ? 2 : 1.5;
    return { start, end, mode: modes[i], speed };
  });
}

/** The song's calm and high passages, without very short ones. They cover all of it. */
export function mainPassages(analysis: AudioAnalysis): Passage[] {
  const passages = mergeShort(findPassages(analysis));
  if (passages.length === 0) passages.push({ start: 0, end: analysis.duration, high: false });
  passages[passages.length - 1].end = analysis.duration;
  return passages;
}

/** `baseSpeed` is the difficulty's own multiplier, which applies to every part. */
export function timelineOf(parts: readonly LevelPart[], baseSpeed = 1): Timeline {
  return buildTimeline(parts.map(({ start, speed }) => ({ time: start, speed: speed * baseSpeed * SCROLL_SPEED })));
}

function mergeShort(passages: readonly Passage[]): Passage[] {
  const merged: Passage[] = [];
  for (const passage of passages) {
    const last = merged[merged.length - 1];
    if (last && (passage.end - passage.start < MIN_PART_SECONDS || passage.high === last.high)) {
      last.end = passage.end;
    } else {
      merged.push({ ...passage });
    }
  }
  // Only the first can still be short: it had nothing before it to join.
  if (merged.length > 1 && merged[0].end < MIN_PART_SECONDS) {
    merged[1].start = 0;
    merged.shift();
  }
  return merged;
}

function splitLong(passages: readonly Passage[], analysis: AudioAnalysis): Passage[] {
  return passages.flatMap(({ start, end, high }) => {
    const length = end - start;
    const { max, target } = PART_SECONDS[high ? 'high' : 'calm'];
    const count = length > max ? Math.round(length / target) : 1;
    const reach = Math.min(SPLIT_SEARCH_SECONDS, (SPLIT_SEARCH_SHARE * length) / count);
    const pieces: Passage[] = [];
    let from = start;
    for (let i = 1; i < count; i++) {
      const split = findSplit(analysis, start + (length * i) / count, reach);
      pieces.push({ start: from, end: split, high });
      from = split;
    }
    pieces.push({ start: from, end, high });
    return pieces;
  });
}

/** The bass hit nearest to where the energy changes most, up to `reach` seconds from `target`. */
function findSplit({ sections, events }: AudioAnalysis, target: number, reach: number): number {
  let best = target;
  let bestChange = -Infinity;
  for (const { start, energy } of sections) {
    const distance = Math.abs(start - target);
    if (distance > reach || start === 0) continue;
    // The small penalty keeps splits even where the music doesn't change at all.
    const change = Math.abs(energy - energyAt(sections, start - 0.01)) - 0.005 * distance;
    if (change > bestChange) {
      bestChange = change;
      best = start;
    }
  }
  return nearestBass(events, best) ?? best;
}

function meanEnergy({ sections }: AudioAnalysis, { start, end }: Passage): number {
  let sum = 0;
  let total = 0;
  for (const section of sections) {
    const overlap = Math.min(end, section.end) - Math.max(start, section.start);
    if (overlap <= 0) continue;
    sum += section.energy * overlap;
    total += overlap;
  }
  return total > 0 ? sum / total : 0;
}

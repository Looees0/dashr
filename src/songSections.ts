/** Names the sections of a song, which decide how each stretch of the level looks. */

import { nearestBass } from './audioAnalyzer.ts';
import type { AudioAnalysis } from './audioAnalyzer.ts';
import { mainPassages } from './levelParts.ts';
import type { LevelPart } from './levelParts.ts';

export const SECTION_KINDS = ['intro', 'verse', 'buildup', 'drop', 'outro'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

export interface SongSection {
  kind: SectionKind;
  /** Song time. Sections are back to back and cover the whole song. */
  start: number;
  end: number;
  /** How many sections of the same kind came before. */
  variant: number;
}

const INTRO_SECONDS = 14;
const OUTRO_SECONDS = 14;
const BUILDUP_SECONDS = 8;
/** An intro, outro or buildup takes up no more than this share of its passage. */
const MAX_SHARE = 0.4;
/** Sections aren't split where that would leave less than this. */
const MIN_SECONDS = 5;

/** `parts` split long sections, so that the look changes along with the game mode. */
export function labelSections(analysis: AudioAnalysis, parts: readonly LevelPart[]): SongSection[] {
  const passages = mainPassages(analysis);
  const labels: Omit<SongSection, 'variant'>[] = [];
  passages.forEach(({ start, end, high }, i) => {
    const isFirst = i === 0;
    const isLast = i === passages.length - 1;
    const lengthOf = (seconds: number) => Math.min(seconds, (end - start) * MAX_SHARE);
    const onBeat = (time: number) => nearestBass(analysis.events, time) ?? time;

    let from = start;
    let to = end;
    if (isFirst) {
      // A short opening before the first drop is all intro and buildup.
      from = onBeat(start + lengthOf(INTRO_SECONDS));
      labels.push({ kind: 'intro', start, end: from });
    }
    const ending: SectionKind | null = isLast ? 'outro' : high ? null : 'buildup';
    if (ending) to = onBeat(end - lengthOf(ending === 'outro' ? OUTRO_SECONDS : BUILDUP_SECONDS));

    const cuts = parts.map((part) => part.start).filter((time) => time > from + MIN_SECONDS && time < to - MIN_SECONDS);
    [from, ...cuts].forEach((cut, k) => {
      labels.push({ kind: high ? 'drop' : 'verse', start: cut, end: cuts[k] ?? to });
    });
    if (ending) labels.push({ kind: ending, start: to, end });
  });

  const counts: Partial<Record<SectionKind, number>> = {};
  return labels
    .filter(({ start, end }) => end > start)
    .map((label) => {
      const variant = counts[label.kind] ?? 0;
      counts[label.kind] = variant + 1;
      return { ...label, variant };
    });
}

/** Index of the section playing at `time`. */
export function sectionIndexAt(sections: readonly SongSection[], time: number): number {
  let i = sections.length - 1;
  while (i > 0 && sections[i].start > time) i--;
  return Math.max(0, i);
}

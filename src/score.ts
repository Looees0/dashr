/** Puts a run into words, for the completion screen and for sharing. */

import type { Difficulty } from './difficulty.ts';

export interface Score {
  /** Name of the song, without the file extension. */
  title: string;
  difficulty: Difficulty;
  /** Whole percent. */
  percent: number;
  /** Null for best runs saved before attempts were kept. */
  attempts: number | null;
  /** Checkpoints helped, which has to be said when showing off. */
  practice: boolean;
}

/** One line to paste into a chat: "Song (Hard) — 100% in 12 attempts". */
export function describeScore({ title, difficulty, percent, attempts, practice }: Score): string {
  const level = `${title} (${difficultyName(difficulty)}${practice ? ', practice' : ''})`;
  const tries = attempts === null ? '' : ` in ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`;
  return `${level} — ${percent}%${tries}`;
}

export function difficultyName(difficulty: Difficulty): string {
  return difficulty[0].toUpperCase() + difficulty.slice(1);
}

/** The file's name without its extension; other dots belong to the name. */
export function titleOf(fileName: string): string {
  return fileName.replace(/(?<=.)\.[a-z0-9]{2,4}$/i, '').trim() || fileName;
}

/**
 * The level's looks. Each kind of song section has its own neon colours, pattern on the
 * blocks and shapes in the background. Colours fade from one section to the next.
 */

import { sectionIndexAt } from './songSections.ts';
import type { SectionKind, SongSection } from './songSections.ts';

export interface Colors {
  /** Hue of the grid, floor and blocks, in degrees. */
  main: number;
  /** Hue of spikes and saws: stands out from `main`, and is never the yellow of pads and orbs. */
  hazard: number;
}

export type BlockPattern = 'grid' | 'circuit' | 'stripes' | 'glow' | 'gems';
export type Motif = 'rings' | 'diamonds' | 'chevrons' | 'hexagons' | 'arcs';

export interface Biome {
  pattern: BlockPattern;
  motif: Motif;
  /** One set for each time the section comes round, starting over after the last. */
  colors: readonly Colors[];
}

export const BIOMES: Readonly<Record<SectionKind, Biome>> = {
  intro: { pattern: 'grid', motif: 'rings', colors: [{ main: 185, hazard: 325 }] }, // cyan
  verse: {
    pattern: 'circuit',
    motif: 'diamonds',
    colors: [{ main: 222, hazard: 340 }, { main: 160, hazard: 320 }, { main: 252, hazard: 345 }], // blue, mint, indigo
  },
  buildup: {
    pattern: 'stripes',
    motif: 'chevrons',
    colors: [{ main: 275, hazard: 165 }, { main: 200, hazard: 350 }], // violet, sky
  },
  drop: {
    pattern: 'glow',
    motif: 'hexagons',
    colors: [{ main: 310, hazard: 175 }, { main: 95, hazard: 330 }, { main: 28, hazard: 195 }], // magenta, lime, orange
  },
  outro: { pattern: 'gems', motif: 'arcs', colors: [{ main: 205, hazard: 335 }] }, // ice blue
};

const FADE_SECONDS = 0.9;

/** What the level looks like at some moment. */
export interface Look extends Colors {
  biome: Biome;
  /** The look that is being left, and how far the change has come, 0..1. */
  previous: Biome;
  blend: number;
}

function colorsOf({ kind, variant }: SongSection): Colors {
  const { colors } = BIOMES[kind];
  return colors[variant % colors.length];
}

export function lookAt(sections: readonly SongSection[], time: number): Look {
  if (sections.length === 0) return { ...BIOMES.intro.colors[0], biome: BIOMES.intro, previous: BIOMES.intro, blend: 1 };
  const index = sectionIndexAt(sections, time);
  const section = sections[index];
  const before = sections[Math.max(0, index - 1)];
  const t = index === 0 ? 1 : Math.min(1, Math.max(0, (time - section.start) / FADE_SECONDS));
  const blend = t * t * (3 - 2 * t);
  const from = colorsOf(before);
  const to = colorsOf(section);
  return {
    main: mixHue(from.main, to.main, blend),
    hazard: mixHue(from.hazard, to.hazard, blend),
    biome: BIOMES[section.kind],
    previous: BIOMES[before.kind],
    blend,
  };
}

/** Blends hues the short way round the colour wheel, so they stay saturated. */
export function mixHue(from: number, to: number, t: number): number {
  const turn = ((((to - from) % 360) + 540) % 360) - 180;
  return (((from + turn * t) % 360) + 360) % 360;
}

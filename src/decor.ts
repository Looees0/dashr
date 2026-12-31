/**
 * Plans the decoration of a level: arrows that announce what is coming, and chains and
 * energy lines from above. None of it is part of the level's obstacles, so the physics
 * and the solver don't even see it.
 */

import type { Level } from './levelGenerator.ts';
import { BIOMES } from './palette.ts';
import type { BlockPattern } from './palette.ts';
import { pathHeight } from './flightSections.ts';
import { CEILING, firstPast, lowerBound, modeAt } from './physics.ts';
import { hash01 } from './phrases.ts';
import { positionAt } from './timeline.ts';

/** Which way an arrow points: along the level, or towards the surface to go to. */
export type Direction = 'on' | 'up' | 'down';

export interface Arrow {
  x: number;
  y: number;
  direction: Direction;
}

/** Hangs from above the screen down to `y`. Conduits carry pulses of light, chains a lamp. */
export interface Hanging {
  x: number;
  y: number;
  kind: 'chain' | 'conduit';
}

/** Shows the way through a gap; `x`, `y` is its centre. */
export interface Ring {
  x: number;
  y: number;
}

export interface Decor {
  /** Sorted by x. */
  arrows: readonly Arrow[];
  rings: readonly Ring[];
  hangings: readonly Hanging[];
  /** Pattern of everything from `x` on. */
  patterns: readonly { x: number; pattern: BlockPattern }[];
}

/** Arrows come this long before what they announce. */
const ARROW_LEAD = 0.32;
/** The last of the arrows that lead up to a portal, and the time between them, in seconds. */
const LEAD_IN = 0.2;
const LEAD_IN_SPACING = 0.16;
/** A deck that ends within this many seconds of a jump is left by that jump. */
const JUMP_OFF = 0.1;
/** Drops of fewer blocks than this need no arrow. */
const MIN_DROP = 2;
/** Blocks between hanging chains, and how much that varies. */
const CHAIN_SPACING = 6;
const CHAIN_VARIATION = 6;
/** Chains end this far above whatever is below them, clear of a jump. */
const CHAIN_CLEARANCE = 3.6;
const CHAIN_START = 18;
const CONDUIT_SPACING = 4;

export function planDecor(level: Level): Decor {
  const { timeline, pieces, portals, blocks, roofs, route, gravity, parts, sections, modes, beats, flightPath } = level;
  const at = (time: number) => positionAt(timeline, time);
  const arrows: Arrow[] = [];
  const rings: Ring[] = [];
  const hangings: Hanging[] = [];

  for (const { time, tall, clearFrom } of portals) {
    // As many as fit into the quiet moment before it.
    for (let lead = LEAD_IN; time - lead >= clearFrom; lead += LEAD_IN_SPACING) {
      arrows.push({ x: at(time - lead), y: tall ? 4 : 2.4, direction: 'on' });
    }
  }
  const flips = route.filter(({ kind }) => kind === 'flip');
  gravity.forEach(({ x, gravity: direction }, i) => {
    const roof = roofs[firstPast(roofs, x, (item) => item.x1)];
    arrows.push({
      x: at(flips[i].time - ARROW_LEAD),
      y: roof.bottom / 2,
      direction: direction > 0 ? 'down' : 'up',
    });
  });
  for (const { kind, mode, start, end } of pieces) {
    if (['bridge', 'pillars', 'orbs', 'pads', 'stairs', 'launch', 'drops', 'corridor'].includes(kind)) {
      arrows.push({ x: at(start - ARROW_LEAD), y: 2.6, direction: 'up' });
    } else if (mode === 'ball') {
      const first = route.find(({ time }) => time >= start);
      arrows.push({ x: at(start - ARROW_LEAD), y: CEILING / 2, direction: first?.to === 1 ? 'down' : 'up' });
    } else if (kind === 'slalom') {
      for (const beat of beats) if (beat >= start && beat <= end) rings.push({ x: at(beat), y: pathHeight(flightPath, beat) });
    }
  }
  const isInDrops = (x: number) => pieces.some(({ kind, start, end }) => kind === 'drops' && x > at(start) && x < at(end));
  blocks.forEach(({ x1, top }, i) => {
    // The ball doesn't run off anything.
    if (modeAt(modes, x1) !== 'cube') return;
    // Only where the cube should run off the edge: past a jump, an arrow would lead into the pit.
    const jump = route[firstPast(route, x1, ({ time }) => at(time)) - 1];
    if (jump && x1 <= Math.max(at(jump.time + JUMP_OFF), at(jump.time) + 1.01)) return;
    const next = blocks[i + 1];
    const below = next?.x0 === x1 ? next.top : 0;
    if (top - below >= (isInDrops(x1) ? 1 : MIN_DROP)) arrows.push({ x: x1 + 1, y: top - 0.6, direction: 'down' });
  });

  for (const { x0, x1, top } of roofs) {
    const count = Math.max(1, Math.round((x1 - x0) / CONDUIT_SPACING));
    for (let i = 0; i < count; i++) hangings.push({ x: x0 + ((i + 0.5) * (x1 - x0)) / count, y: top, kind: 'conduit' });
  }
  parts.forEach(({ start, end, mode }) => {
    if (mode !== 'cube') return;
    const last = at(end) - 3;
    for (let x = Math.max(CHAIN_START, at(start) + 3), i = 0; x < last; i++) {
      const isUnderRoof = roofs.some(({ x0, x1 }) => x > x0 - 2 && x < x1 + 2);
      const near = blocks.filter(({ x0, x1 }) => x0 < x + 2 && x1 > x - 2);
      const surface = Math.max(0, ...near.map(({ top }) => top));
      const seed = Math.round(x * 10);
      if (!isUnderRoof) {
        hangings.push({ x, y: surface + CHAIN_CLEARANCE + 1.6 * hash01(seed, 1), kind: hash01(seed, 2) < 0.65 ? 'chain' : 'conduit' });
      }
      x += CHAIN_SPACING + CHAIN_VARIATION * hash01(seed, 3);
    }
  });

  const byX = (a: { x: number }, b: { x: number }) => a.x - b.x;
  return {
    arrows: arrows.sort(byX),
    rings,
    hangings: hangings.sort(byX),
    patterns: sections.map(({ kind, start }) => ({ x: at(start), pattern: BIOMES[kind].pattern })),
  };
}

export function patternAt({ patterns }: Decor, x: number): BlockPattern {
  const next = lowerBound(patterns.length, (i) => patterns[i].x > x);
  return patterns[Math.max(0, next - 1)]?.pattern ?? 'grid';
}

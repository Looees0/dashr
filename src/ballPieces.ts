/**
 * The ball's set-pieces. The ball rolls along the floor or the ceiling of a corridor and
 * changes sides on the beat. As elsewhere the route comes first: once it is known when the
 * ball leaves a side and when it is back, the stretch in between is filled with something
 * that it had better not be there for.
 *
 * Every piece ends on the bare floor or ceiling, so any piece can follow any other. A
 * hazard belongs to the piece in which the ball left that side.
 */

import { MIN_FOOTING, fallTime } from './cubePieces.ts';
import type { CubeCourse } from './cubePieces.ts';
import type { LevelPart } from './levelParts.ts';
import { BALL_GRAVITY, BED_HEIGHT, CEILING, FLIP_VELOCITY, MAX_BED_LENGTH } from './physics.ts';
import type { Block, Gravity, Roof } from './physics.ts';
import { hash01 } from './phrases.ts';
import type { BallPiece, Phrase, PiecePicker } from './phrases.ts';
import { positionAt } from './timeline.ts';
import type { Timeline } from './timeline.ts';

/**
 * Free floor and ceiling after a portal: enough to drop from the ceiling, change sides by
 * mistake and come back again.
 */
export const BALL_ENTRY_SECONDS = 1.25;

/**
 * How early or late a press may be, in seconds, as far as the layout is concerned. More
 * than the solver asks for, since presses on the beat are all there is to this mode.
 */
const EDGE = 0.08;
const HALF_BALL = 0.5;
/** From floor to ceiling, for a ball that is one block high. */
const FULL_CROSSING = CEILING - 1;
/** Platforms and steps on both sides together leave at least 2.5 blocks to cross. */
const MAX_NARROWING = 4.5;
const DECK_THICKNESS = 0.8;
/** Hazards shorter than this, in blocks, aren't worth drawing. */
const MIN_HAZARD = 1;

/** What fills the side that the ball has left. */
type Filling = 'wall' | 'spiked wall' | 'bed' | 'nothing';

/** Since when a side has been free, and what goes there. */
interface Absence {
  from: number;
  filling: Filling;
}

/** Seconds the ball takes to cross `distance` blocks. */
export function crossingTime(distance: number): number {
  return fallTime(distance, FLIP_VELOCITY, BALL_GRAVITY);
}

/** Adds a ball part to the course. Where no fast fills are allowed, it stays free of spiked walls too. */
export function buildBallRun(
  course: CubeCourse,
  { end }: LevelPart,
  phrases: readonly Phrase[],
  timeline: Timeline,
  picker: PiecePicker,
  allowsFills: boolean,
): void {
  const builder = new BallBuilder(course, timeline);
  for (const phrase of phrases) {
    const { energy, isGentle, pulses } = phrase;
    const hasRoom = pulses.length >= 3;
    const kinds = picker.rank(phrase, {
      lanes: 1.2,
      beds: 1.2,
      platforms: hasRoom ? 1.2 + 0.2 * energy : 0,
      terraces: hasRoom ? 1.2 : 0,
      crushers: isGentle || !allowsFills ? 0 : 0.9 + 0.4 * energy,
    });
    const kind = kinds.find((option) => builder.build(option, phrase));
    if (kind) picker.use(phrase, kind, 'ball');
  }
  builder.finish(phrases.at(-1)?.until ?? end);
}

class BallBuilder {
  private readonly course: CubeCourse;
  private readonly at: (time: number) => number;
  /** The side the ball is on: 1 is the floor, -1 the ceiling. */
  private side: Gravity = 1;
  /** How far its surface sticks out from that side. */
  private height = 0;
  private landedAt = -Infinity;
  /** The platform or step that it is on, whose far edge is not decided yet. */
  private deck: Block | Roof | null = null;
  private readonly absences: Record<Gravity, Absence | null> = { 1: null, [-1]: null };

  constructor(course: CubeCourse, timeline: Timeline) {
    this.course = course;
    this.at = (time) => positionAt(timeline, time);
  }

  /** Builds the piece and returns whether there was time for any of it. */
  build(kind: BallPiece, phrase: Phrase): boolean {
    const { seed } = phrase;
    const pulses = phrase.pulses.map(({ time }) => time);
    if (kind === 'lanes') return this.weave(pulses, 'wall');
    if (kind === 'crushers') return this.weave(pulses, 'spiked wall');
    if (kind === 'beds') return this.weave(pulses, 'bed');
    return kind === 'platforms' ? this.platforms(pulses, seed) : this.terraces(pulses, seed);
  }

  /** From the floor to the ceiling and back, a change of side on each beat. */
  private weave(pulses: readonly number[], filling: Filling): boolean {
    let count = 0;
    for (const time of pulses) if (this.cross(time, 0, filling)) count++;
    return count > 0;
  }

  /** Staggered platforms at different heights, floating over beds of spikes. */
  private platforms(pulses: readonly number[], seed: number): boolean {
    return this.climb(pulses, 'bed', (i) => 1.5 + 0.5 * Math.floor(hash01(seed, 200 + i) * 3));
  }

  /** Solid steps that grow out of the floor and the ceiling, or shrink back into them. */
  private terraces(pulses: readonly number[], seed: number): boolean {
    const grows = hash01(seed, 210) < 0.5;
    const last = pulses.length - 1;
    return this.climb(pulses, 'nothing', (i) => {
      const share = (grows ? i + 1 : last - i) / last;
      return 1 + Math.round(1.5 * share);
    });
  }

  /** Lands on something `heightOf(i)` high on every beat but the last. */
  private climb(pulses: readonly number[], filling: Filling, heightOf: (index: number) => number): boolean {
    let count = 0;
    pulses.forEach((time, i) => {
      const height = i === pulses.length - 1 ? 0 : Math.min(heightOf(i), MAX_NARROWING - this.height);
      if (this.cross(time, height, filling)) count++;
    });
    return count > 0;
  }

  /** Changes sides at `time`, onto something `height` blocks high. Returns whether the ball was ready. */
  private cross(time: number, height: number, filling: Filling): boolean {
    if (time < this.landedAt + MIN_FOOTING) return false;
    const { course, at, side } = this;
    const to: Gravity = side > 0 ? -1 : 1;
    const landing = time + crossingTime(FULL_CROSSING - this.height - height);
    course.route.push({ time, kind: 'switch', to });

    if (this.deck) this.deck.x1 = at(time + EDGE);
    this.deck = null;
    // The spikes under a platform just go on.
    this.absences[side] ??= { from: time, filling };

    const absence = this.absences[to];
    const goesOn = height > 0 && filling === 'bed' && absence?.filling === 'bed';
    if (absence && !goesOn) {
      this.fill(to, absence, time, landing);
      this.absences[to] = null;
    }
    if (height > 0) {
      const isFloating = filling === 'bed';
      if (isFloating) this.absences[to] ??= { from: landing, filling };
      this.deck = this.addSolid(to, at(landing - EDGE), Infinity, height, isFloating);
    }
    this.side = to;
    this.height = height;
    this.landedAt = landing;
    return true;
  }

  /** Fills the sides that the ball didn't come back to, up to `end`. */
  finish(end: number): void {
    for (const side of [1, -1] as const) {
      const absence = this.absences[side];
      if (absence) this.fill(side, absence, end, end);
    }
    this.course.beds.sort((a, b) => a.x0 - b.x0);
  }

  /** `leaving` is when the ball sets off back to this side, and `landing` when it arrives. */
  private fill(side: Gravity, { from, filling }: Absence, leaving: number, landing: number): void {
    const { at } = this;
    if (filling === 'nothing') return;
    if (filling !== 'bed') {
      // It must be over the edge before the wall begins, and past the wall's end before it comes back.
      const x1 = at(leaving) - HALF_BALL;
      const turn = Math.floor(hash01(Math.round(from * 1000), 220) * 3);
      const heights = [4, 3, 2].map((_, i, all) => all[(i + turn) % 3]);
      for (const height of [...heights, 1.5]) {
        const x0 = at(from + crossingTime(height) + EDGE) + HALF_BALL;
        if (x1 - x0 < MIN_HAZARD) continue;
        this.addSolid(side, x0, x1, height, false);
        if (filling === 'spiked wall') this.addBeds(side, x0, x1, height);
        return;
      }
      return;
    }
    const x0 = at(from + crossingTime(BED_HEIGHT) + EDGE) + HALF_BALL;
    this.addBeds(side, x0, at(landing - EDGE) - HALF_BALL, 0);
  }

  private addBeds(side: Gravity, x0: number, x1: number, height: number): void {
    if (x1 - x0 < MIN_HAZARD) return;
    const count = Math.ceil((x1 - x0) / MAX_BED_LENGTH);
    const length = (x1 - x0) / count;
    for (let i = 0; i < count; i++) {
      const span = { x0: x0 + i * length, x1: x0 + (i + 1) * length };
      this.course.beds.push(side > 0 ? { ...span, y: height } : { ...span, y: CEILING - height, flipped: true });
    }
  }

  /** Something solid that sticks out `height` blocks from the floor or the ceiling, or floats there. */
  private addSolid(side: Gravity, x0: number, x1: number, height: number, isFloating: boolean): Block | Roof {
    const { blocks, roofs } = this.course;
    if (side > 0) {
      const block: Block = isFloating ? { x0, x1, top: height, bottom: height - DECK_THICKNESS } : { x0, x1, top: height };
      blocks.push(block);
      return block;
    }
    const bottom = CEILING - height;
    // The others run on into the ceiling, which is painted over them.
    const roof: Roof = { x0, x1, bottom, top: isFloating ? bottom + DECK_THICKNESS : CEILING + 1 };
    roofs.push(roof);
    return roof;
  }
}

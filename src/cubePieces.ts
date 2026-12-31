/**
 * The cube's set-pieces. Each one plans a route over a phrase first: jumps, falls
 * and flips that begin or end on its beats, timed with the physics constants. The
 * blocks, pits, orbs and spikes are then put around that route.
 *
 * Every piece begins and ends on the ground with gravity pulling down, so any piece
 * can follow any other. A piece that doesn't fit its phrase leaves nothing behind.
 */

import {
  D_JUMP,
  FLIP_VELOCITY,
  GRAVITY,
  JUMP_VELOCITY,
  ORB_TOUCH,
  ORB_VELOCITY,
  PAD_HALF_WIDTH,
  PAD_VELOCITY,
  T_AIR,
  clamp,
} from './physics.ts';
import type { Block, Gravity, GravityPortal, Orb, OrbKind, Pad, PadKind, Pit, Roof, Spike, SpikeBed } from './physics.ts';
import { hash01 } from './phrases.ts';
import type { CubePiece, Phrase } from './phrases.ts';

/** No two spikes may be closer than this at 1x speed; it scales with the speed. */
export const MIN_SPIKE_SPACING = 1.15 * D_JUMP;
/** The same rule in seconds, which holds at every speed. */
export const MIN_SPIKE_SECONDS = 1.15 * T_AIR;
/** Shortest time on a surface between landing and the next planned jump. */
export const MIN_FOOTING = 0.05;

/**
 * How long before a landing its surface begins, and after a jump the old one ends.
 * Half a cube on top of that makes room for presses about 0.1 s early or late.
 */
const EDGE = 0.07;
/** Time on a surface before running off its end. */
const RUN_OFF_FOOTING = 0.1;
/** Highest surface. A yellow jump from there still stays on screen. */
const MAX_HEIGHT = 6;
/** Fast fills are only used where presses this close together are allowed. */
export const FILL_GAP = 0.2;

/** Largest timing error, in seconds, that every route must survive, whatever the error before it. */
export const TIMING_ERROR = 0.04;

/** Time between presses in an orb chain, at the most. */
const ORB_GAP = 0.36;
/** How fast the cube may be moving when it meets an orb: too fast and it is luck. */
const ORB_MAX_CLIMB = 4;
const ORB_MAX_FALL = 16.5;
const MAX_CHAIN = 4;
/**
 * The same for the first orb after a pad. The long, high arc is easier to read, and
 * without a press to start it there is one error fewer.
 */
const PAD_ORB = { gap: 0.44, maxClimb: 6, maxFall: 18, maxChain: 2 } as const;
/** Room to spare, in blocks, at every orb and deck edge after the worst possible presses. */
const ORB_SPARE = 0.1;

/** Blocks between the two decks of a corridor: just over a jump. */
const CORRIDOR_HEIGHT = 4;

/** Undisturbed time after a gravity portal, however it is entered. */
const FLIP_CLEAR_AFTER = 0.75;
/** Blocks of footing past a gravity portal on both sides, for cubes that are in the air. */
const FLIP_MARGIN = 1.5;

export type JumpKind = 'spike' | 'step' | 'pad' | 'orb' | 'flip' | 'switch';

export interface PlannedJump {
  time: number;
  /** Pads and flips (gravity portals) need no press. An orb is pressed in mid-air. */
  kind: JumpKind;
  /** For the ball's changes of side ('switch'): which way it falls from then on. */
  to?: Gravity;
}

/** Everything placed so far, in every cube and ball part of the level. */
export interface CubeCourse {
  spikes: Spike[];
  beds: SpikeBed[];
  blocks: Block[];
  roofs: Roof[];
  pits: Pit[];
  gravity: GravityPortal[];
  pads: Pad[];
  orbs: Orb[];
  route: PlannedJump[];
  /** Beats that are marked by a landing instead of a jump. */
  touchdowns: number[];
}

export function emptyCourse(): CubeCourse {
  return { spikes: [], beds: [], blocks: [], roofs: [], pits: [], gravity: [], pads: [], orbs: [], route: [], touchdowns: [] };
}

/** Seconds from take-off until landing `rise` blocks higher (negative = lower). */
export function flightTime(rise: number, velocity: number = JUMP_VELOCITY): number {
  return (velocity + Math.sqrt(velocity ** 2 - 2 * GRAVITY * rise)) / GRAVITY;
}

/** Seconds to fall `drop` blocks, optionally with a push. */
export function fallTime(drop: number, push = 0, gravity = GRAVITY): number {
  return (Math.sqrt(push ** 2 + 2 * gravity * drop) - push) / gravity;
}

/** Height gained `time` seconds after moving up at `velocity`. */
function climbed(velocity: number, time: number): number {
  return velocity * time - (GRAVITY / 2) * time ** 2;
}

/** How well each piece suits a phrase; 0 means not at all. */
export function cubeFitness(phrase: Phrase, allowsFills: boolean): Record<CubePiece, number> {
  const { pulses, beats, energy, isGentle } = phrase;
  const bassShare = pulses.filter((beat) => beat.isBass).length / pulses.length;
  const meanGap = (pulses[pulses.length - 1].time - pulses[0].time) / Math.max(1, pulses.length - 1);
  const fills = Math.min(1, (beats.length - pulses.length) / pulses.length);
  return {
    spikes: 0.8 + 0.4 * bassShare - 0.2 * energy,
    stairs: 0.8 + 0.2 * (1 - energy),
    bridge: 1.3,
    pillars: meanGap < 0.8 ? 1.4 : 1.1,
    orbs: allowsFills && !isGentle ? 1.1 + 0.5 * fills : 0,
    pads: isGentle ? 0 : 1.1 + 0.3 * energy,
    ceiling: isGentle ? 0 : 1 + 0.5 * energy,
    launch: allowsFills && !isGentle ? 1.2 + 0.4 * fills : 0,
    // Kicks and snares in turn give drops of different sizes.
    drops: 1 + 0.4 * (1 - Math.abs(2 * bassShare - 1)),
    corridor: 1.2,
  };
}

interface Link {
  time: number;
  y: number;
  kind: 'yellow' | 'pink';
}

/** Where a planned chain of orbs comes down. */
interface Chain {
  links: Link[];
  height: number;
  landing: number;
}

export class CubeBuilder {
  readonly course: CubeCourse;
  private readonly at: (time: number) => number;
  private readonly allowsFills: boolean;
  private phrase!: Phrase;

  /** Height of the surface the cube is on, measured from the ground or, upside down, from the ceiling. */
  private height = 0;
  /** When the cube last landed, or will land. */
  private landedAt = -Infinity;
  /** The deck or ceiling the cube is on, whose far edge is not decided yet. Null on the ground. */
  private surface: Block | Roof | null = null;
  private pit: Pit | null = null;
  /** Height of the ceiling the cube hangs from, or null while gravity pulls down. */
  private ceiling: number | null = null;

  /** `at` gives the cube's position at a song time. */
  constructor(course: CubeCourse, at: (time: number) => number, allowsFills: boolean) {
    this.course = course;
    this.at = at;
    this.allowsFills = allowsFills;
  }

  /** Builds the piece and returns whether it fitted. If not, the course is as it was. */
  build(kind: CubePiece, phrase: Phrase): boolean {
    const { course } = this;
    const lists = Object.values(course) as unknown[][];
    const lengths = lists.map((list) => list.length);
    this.phrase = phrase;
    this.height = 0;
    this.landedAt = -Infinity;
    this.surface = null;
    this.pit = null;
    this.ceiling = null;

    const fits = this.compose(kind) && this.landedAt <= phrase.until - MIN_FOOTING;
    if (!fits) lists.forEach((list, i) => (list.length = lengths[i]));
    return fits;
  }

  private compose(kind: CubePiece): boolean {
    // `ceiling` is taken: it is where the cube hangs from.
    return kind === 'ceiling' ? this.flips() : this[kind]();
  }

  // Archetypes --------------------------------------------------------------

  /** The classic: a spike for each kick, low blocks for snares. */
  private spikes(): boolean {
    const { pulses } = this.phrase;
    let streak = 0;
    pulses.forEach((pulse, i) => {
      if (!this.isReady(pulse.time)) return;
      const wantsBlock = (!pulse.isBass || streak >= 3) && this.height === 0;
      if (wantsBlock && this.canEndFrom(pulse.time + flightTime(1), 1)) {
        this.leap(pulse.time, 1, { joined: true, solid: true });
        streak = 0;
      } else {
        this.hopSpike(pulse.time);
        streak++;
      }
      const next = pulses[i + 1]?.time;
      if (this.height > 0 && next && this.canDropBy(next - MIN_FOOTING, 0)) {
        this.runOff(Math.min(next - MIN_FOOTING, this.landedAt + 0.5), 0);
      }
    });
    return this.finish();
  }

  /**
   * A mountain: a step up on each beat, then a step down on each beat. Its slopes differ:
   * even, a long climb that ends in a cliff, or a quick climb with a long way down. In a
   * buildup it is always the long climb, for as long as there is time to come down again.
   */
  private stairs(): boolean {
    const { pulses, seed, section } = this.phrase;
    const last = pulses.length - 1;
    const shape = section === 'buildup' ? 1 : hash01(seed, 10);
    const share = shape < 0.4 ? 0.5 : shape < 0.7 ? 0.35 : 1;
    const peak = clamp(Math.ceil(last * share), 2, share === 1 ? 5 : 4);
    let hasPeaked = false;
    for (let i = 0; i < last; i++) {
      const { time } = pulses[i];
      if (!hasPeaked) {
        if (!this.isReady(time)) continue;
        if (this.height < peak && this.canEndFrom(time + flightTime(1), this.height + 1)) {
          this.leap(time, 1, { joined: true, solid: true });
          continue;
        }
        hasPeaked = true;
        if (last - i > 2 && this.canEndFrom(time + T_AIR, this.height)) {
          this.hopSpike(time);
          continue;
        }
      }
      const lower = this.height - Math.ceil(this.height / (last - i + 1));
      if (lower > 0 && this.canDropBy(time, lower) && this.canEndFrom(time, lower)) {
        this.runOff(time, lower, { joined: true, solid: true });
      }
    }
    return this.height > 0 && this.finish();
  }

  /** Climbs to a line of floating decks over a pit, and falls back down on the last beat. */
  private bridge(): boolean {
    const { pulses, seed } = this.phrase;
    const last = pulses.length - 1;
    const target = Math.max(3, clamp(last - 3, 3, MAX_HEIGHT) - Math.floor(hash01(seed, 19) * 3));
    let gaps = 0;
    for (let i = 0; i < last; i++) {
      const { time } = pulses[i];
      if (!this.isReady(time)) continue;
      if (gaps === 0 && this.height < target) {
        if (!this.canEndFrom(time + flightTime(1), this.height + 1)) return false;
        this.leap(time, 1, { joined: true, solid: true });
        continue;
      }
      const roll = hash01(seed, 20 + i);
      if (gaps > 0 && roll < 0.25 && this.canEndFrom(time + T_AIR, this.height)) {
        this.hopSpike(time);
        continue;
      }
      const rise = this.pickRise([0, 1, -1], pulses[i + 1].time, time, roll, 3);
      if (rise === null) continue;
      this.openPit(time);
      this.leap(time, rise);
      gaps++;
    }
    return gaps > 0 && this.finish();
  }

  /** Pillars of different heights, one per beat, standing in a pit. */
  private pillars(): boolean {
    const { pulses, seed } = this.phrase;
    let count = 0;
    let previous = 0;
    for (let i = 0; i < pulses.length - 1; i++) {
      const { time } = pulses[i];
      if (!this.isReady(time)) continue;
      // Neighbours always differ in height, if the beat leaves time for it.
      const roll = hash01(seed, 40 + i);
      const down = roll < 0.3 ? [-2, -1] : [-1, -2];
      const wish = this.height >= 4 || (previous > 0 && this.height >= 2 && roll < 0.55) ? [...down, 1, 0] : [1, ...down, 0];
      const rise = this.pickRise(wish, pulses[i + 1].time, time, 0, 1, 5);
      if (rise === null) continue;
      this.openPit(time);
      this.leap(time, rise);
      previous = rise;
      count++;
    }
    return count >= 2 && this.finish();
  }

  /** Long gaps crossed on rings that sit on the fast beats in between. */
  private orbs(): boolean {
    if (!this.allowsFills) return false;
    let count = 0;
    for (const { time } of this.phrase.pulses.slice(0, -1)) {
      if (!this.isReady(time)) continue;
      const chain = this.findChain(time);
      if (chain) {
        this.openPit(time);
        this.closeSurface(this.at(time + EDGE));
        this.course.route.push({ time, kind: 'step' });
        this.followChain(chain);
        count += chain.links.length;
      } else if (count > 0 && this.canEndFrom(time + T_AIR, this.height)) {
        this.leap(time, 0);
      }
    }
    return count >= 2 && this.finish();
  }

  /** Pads that throw the cube at a ring in mid-air, which carries it on to a high deck. */
  private launch(): boolean {
    if (!this.allowsFills) return false;
    const { pulses, beats, seed } = this.phrase;
    let count = 0;
    for (const beat of beats) {
      const { time } = beat;
      if (time < this.landedAt + RUN_OFF_FOOTING) continue;
      const kinds = hash01(seed, 130 + count) < 0.65 ? (['yellow', 'pink'] as const) : (['pink', 'yellow'] as const);
      let kind: PadKind | undefined;
      let chain: Chain | null = null;
      for (kind of kinds) {
        chain = this.findChain(time, kind);
        if (chain) break;
      }
      if (kind && chain) {
        this.placePad(time, kind);
        this.followChain(chain);
        count++;
      } else if (count > 0 && pulses.includes(beat) && this.canEndFrom(time + T_AIR, this.height)) {
        // Something to do up there until the next pad.
        if (hash01(seed, 140 + count) < 0.5) this.hopSpike(time);
        else this.leap(time, 0);
      }
    }
    return count > 0 && this.finish();
  }

  /** Quickly up, then down from ledge to ledge: a big drop lands on each kick, a small one on each snare. */
  private drops(): boolean {
    const { pulses, seed, isGentle } = this.phrase;
    const last = pulses.length - 1;
    const usesPads = !isGentle && hash01(seed, 150) < 0.65;
    const top = usesPads ? (last >= 5 ? 6 : 3) : clamp(Math.floor(last / 2), 2, 4);
    let isClimbing = true;
    let tiers = 0;
    for (let i = 0; i < last; i++) {
      const { time, isBass } = pulses[i];
      if (isClimbing && this.height < top) {
        const rise = usesPads ? 3 : 1;
        const landing = time + flightTime(rise, usesPads ? PAD_VELOCITY.yellow : JUMP_VELOCITY);
        if (!this.isReady(time) || (usesPads && time < this.landedAt + RUN_OFF_FOOTING)) continue;
        if (this.canEndFrom(landing, this.height + rise)) {
          if (usesPads) this.usePad(time, 'yellow', rise);
          else this.leap(time, 1, { joined: true, solid: true });
          continue;
        }
      }
      isClimbing = false;
      if (this.height === 0) return false;
      const canHop = tiers > 0 && this.isReady(time) && this.canEndFrom(time + T_AIR, this.height);
      if (canHop && hash01(seed, 151 + i) < 0.35) {
        this.hopSpike(time);
        continue;
      }
      // Kicks fall further than snares, as long as there is a ledge left for the next beat.
      const lower = this.height - (isBass ? 2 : 1) >= 1 ? this.height - (isBass ? 2 : 1) : this.height - 1;
      if (lower < 1 || !this.canDropBy(time, lower) || !this.canEndFrom(time, lower)) continue;
      this.openPitAt(this.at(time - fallTime(this.height - lower)) - 0.5);
      this.runOff(time, lower);
      tiers++;
    }
    return tiers > 0 && this.finish();
  }

  /** Two decks, one above the other. The way is between them, over spikes, gaps and steps. */
  private corridor(): boolean {
    const { pulses, seed } = this.phrase;
    const { roofs } = this.course;
    const last = pulses.length - 1;
    let count = 0;
    /** The upper deck follows the lower one, from `x0` on. */
    const roofOver = (x0: number, height: number) => {
      const before = roofs[roofs.length - 1];
      if (count > 0) before.x1 = x0;
      roofs.push({ x0, x1: Infinity, bottom: height + CORRIDOR_HEIGHT, top: height + CORRIDOR_HEIGHT + 1 });
    };
    for (let i = 0; i < last; i++) {
      const { time } = pulses[i];
      if (!this.isReady(time)) continue;
      if (this.height === 0) {
        if (!this.canEndFrom(time + flightTime(1), 1)) return false;
        this.leap(time, 1, { joined: true, solid: true });
        roofOver(this.at(time + T_AIR / 2), 1);
        count++;
        continue;
      }
      const roll = hash01(seed, 160 + i);
      if (roll < 0.4 && this.canEndFrom(time + T_AIR, this.height)) {
        this.hopSpike(time);
        count++;
        continue;
      }
      const rise = this.pickRise(roll < 0.7 ? [1, -1, 0] : [-1, 0, 1], pulses[i + 1].time, time, 0, 1, 3);
      if (rise === null) continue;
      this.openPit(time);
      this.leap(time, rise);
      // Up there must be room for the jump, so it rises before the cube does and sinks after it.
      if (rise > 0) roofOver(this.at(time), this.height);
      else if (rise < 0) roofOver(this.at(this.landedAt), this.height);
      count++;
    }
    if (count < 3 || !this.finish()) return false;
    const { blocks } = this.course;
    roofs[roofs.length - 1].x1 = blocks[blocks.length - 1].x1;
    return true;
  }

  /** Thrown up from deck to deck: yellow pads for height, pink ones for quick bounces. */
  private pads(): boolean {
    const { pulses, beats, seed } = this.phrase;
    let count = 0;
    let pinks = 0;
    for (const { time } of this.allowsFills ? beats : pulses) {
      if (time < this.landedAt + RUN_OFF_FOOTING) continue;
      const wantsYellow = count === 0 || pinks >= 2 || (pinks > 0 && hash01(seed, 60 + count) < 0.4);
      if (wantsYellow && this.height + 3 <= MAX_HEIGHT) {
        const landing = time + flightTime(3, PAD_VELOCITY.yellow);
        if (this.canEndFrom(landing, this.height + 3)) {
          this.usePad(time, 'yellow', 3);
          count++;
          pinks = 0;
          continue;
        }
      }
      if (count === 0) return false;
      const turn = Math.floor(hash01(seed, 80 + count) * 3);
      const rise = [1, 0, -1].map((_, i, all) => all[(i + turn) % 3]).find((option) => {
        const height = this.height + option;
        return height >= 2 && height <= MAX_HEIGHT && this.canEndFrom(time + flightTime(option, PAD_VELOCITY.pink), height);
      });
      if (rise === undefined) continue;
      this.usePad(time, 'pink', rise);
      count++;
      pinks++;
    }
    return count >= 2 && this.finish();
  }

  /** Gravity flips and the cube runs along a ceiling, until it flips back. */
  private flips(): boolean {
    const { pulses, beats, seed, until } = this.phrase;
    const { course } = this;
    const first = pulses[0].time;
    const top = 5 + Math.floor(hash01(seed, 100) * 2);

    const orbBeat = this.allowsFills && hash01(seed, 101) < 0.5 ? this.findFlipBeat(beats, first) : undefined;
    this.openPit(first);
    let readyAt: number;
    if (orbBeat) {
      course.route.push({ time: first, kind: 'step' });
      const y = climbed(JUMP_VELOCITY, orbBeat.time - first);
      this.placeOrb(orbBeat.time, y, 'blue');
      this.ceiling = top;
      this.landedAt = orbBeat.time + fallTime(top - 1 - y, FLIP_VELOCITY);
      readyAt = this.landedAt + MIN_FOOTING;
    } else {
      this.placeGravityPortal(first, -1);
      this.ceiling = top;
      this.landedAt = first + fallTime(top - 1);
      readyAt = first + FLIP_CLEAR_AFTER;
    }
    this.openSurface(this.at(first) - FLIP_MARGIN, 0, false);

    // The last portal that leaves enough free ground before the next phrase.
    const exit = pulses.findLastIndex(({ time }) => time + FLIP_CLEAR_AFTER + EDGE <= until);
    if (exit < 1) return false;
    const exitTime = pulses[exit].time;

    let moves = 0;
    let returned = false;
    for (let i = 1; i < exit; i++) {
      const { time } = pulses[i];
      if (time < readyAt || !this.isReady(time)) continue;
      const back =
        orbBeat && moves > 0 && i >= exit - 1 ? this.findFlipBeat(beats, time) : undefined;
      if (back) {
        // Off the ceiling with a jump, then the ring turns the world the right way up.
        const y = top - this.height - 1 - climbed(JUMP_VELOCITY, back.time - time);
        const landing = back.time + fallTime(y, FLIP_VELOCITY);
        if (landing <= until - MIN_FOOTING) {
          course.route.push({ time, kind: 'step' });
          this.closeSurface(this.at(time) + FLIP_MARGIN);
          this.placeOrb(back.time, y, 'blue');
          this.closePit(this.at(landing - 2 * EDGE));
          this.landedAt = landing;
          returned = true;
          break;
        }
      }
      const landsBy = exitTime - MIN_FOOTING;
      const roll = hash01(seed, 110 + i);
      if (roll < 0.45 && time + T_AIR <= landsBy) {
        this.hopSpike(time);
      } else if (this.height > 0 && time + flightTime(-1) <= landsBy && time + flightTime(-1) <= pulses[i + 1].time) {
        this.leap(time, -1);
      } else if (this.height === 0 && roll > 0.7 && time + flightTime(1) <= landsBy) {
        this.leap(time, 1);
      } else if (time + T_AIR <= landsBy) {
        this.leap(time, 0);
      } else continue;
      moves++;
    }
    if (!returned) {
      if (exitTime < this.landedAt + MIN_FOOTING) return false;
      this.placeGravityPortal(exitTime, 1);
      this.closeSurface(this.at(exitTime) + FLIP_MARGIN);
      this.closePit(this.at(exitTime) - FLIP_MARGIN);
      this.landedAt = exitTime + fallTime(top - this.height - 1);
    }
    this.ceiling = null;
    this.height = 0;
    return moves > 0;
  }

  // Moves ---------------------------------------------------------------------

  private isReady(time: number): boolean {
    return time >= this.landedAt + MIN_FOOTING;
  }

  /** Whether the cube can still fall to the ground by the phrase's last beat after landing up there. */
  private canEndFrom(landing: number, height: number): boolean {
    const { pulses } = this.phrase;
    return landing + RUN_OFF_FOOTING + fallTime(height) <= pulses[pulses.length - 1].time;
  }

  private canDropBy(time: number, height: number): boolean {
    return time - fallTime(this.height - height) >= this.landedAt + RUN_OFF_FOOTING;
  }

  /** The first of the `wishes`, starting at a share `turn` of the way, that the beats leave time for. */
  private pickRise(
    wishes: readonly number[], next: number, time: number, turn: number, lowest: number, highest = MAX_HEIGHT,
  ): number | null {
    const from = Math.floor(turn * wishes.length);
    for (let i = 0; i < wishes.length; i++) {
      const rise = wishes[(from + i) % wishes.length];
      const height = this.height + rise;
      if (height < lowest || height > highest) continue;
      const landing = time + flightTime(rise);
      if (landing + MIN_FOOTING <= next && this.canEndFrom(landing, height)) return rise;
    }
    // With little time until the next beat, skipping that one is fine too.
    return this.height >= lowest && this.canEndFrom(time + T_AIR, this.height) ? 0 : null;
  }

  /**
   * Jumps to a surface `rise` higher. Joined ones form a staircase, whose edge is under
   * the top of the jump. Otherwise there is a gap. Solid ones reach down to the ground.
   */
  private leap(time: number, rise: number, { joined = false, solid = false } = {}): void {
    const landing = time + flightTime(rise);
    const x0 = this.at(joined ? time + T_AIR / 2 : landing - EDGE);
    this.closeSurface(joined ? x0 : this.at(time + EDGE));
    this.course.route.push({ time, kind: 'step' });
    this.openSurface(x0, this.height + rise, solid);
    this.landedAt = landing;
  }

  /** Jumps over a spike and lands on the same surface. */
  private hopSpike(time: number): void {
    const { spikes, route } = this.course;
    const x = this.at(time + T_AIR / 2);
    if (this.ceiling !== null) spikes.push({ x, y: this.ceiling - this.height, flipped: true });
    else spikes.push(this.height > 0 ? { x, y: this.height } : { x });
    route.push({ time, kind: 'spike' });
    this.landedAt = time + T_AIR;
  }

  /** Runs off the end of the deck so as to land exactly at `landing`, no press needed. */
  private runOff(landing: number, height: number, { joined = false, solid = false } = {}): void {
    const edge = this.at(landing - fallTime(this.height - height)) - 0.5;
    this.closeSurface(edge);
    if (height > 0) this.openSurface(joined ? edge : this.at(landing - EDGE), height, solid);
    else this.closePit(this.at(landing - EDGE));
    this.height = height;
    this.landedAt = landing;
    if (this.phrase.pulses.some(({ time }) => time === landing)) this.course.touchdowns.push(landing);
  }

  private placePad(time: number, kind: PadKind): void {
    const x = this.at(time) + PAD_HALF_WIDTH;
    this.openPitAt(x + PAD_HALF_WIDTH);
    this.closeSurface(x + PAD_HALF_WIDTH);
    this.course.pads.push({ x, y: this.height, kind });
    this.course.route.push({ time, kind: 'pad' });
  }

  private usePad(time: number, kind: PadKind, rise: number): void {
    this.placePad(time, kind);
    const landing = time + flightTime(rise, PAD_VELOCITY[kind]);
    this.openSurface(this.at(landing - EDGE), this.height + rise, false);
    this.landedAt = landing;
  }

  /** Comes down to the ground on the phrase's last beat, if the cube isn't there yet. */
  private finish(): boolean {
    const { pulses } = this.phrase;
    const last = pulses[pulses.length - 1].time;
    if (this.height > 0) {
      if (!this.canDropBy(last, 0)) return false;
      this.runOff(last, 0);
    }
    return true;
  }

  private placeOrb(time: number, y: number, kind: OrbKind): void {
    this.course.orbs.push({ x: this.at(time), y: y + 0.5, kind });
    this.course.route.push({ time, kind: 'orb' });
  }

  private placeGravityPortal(time: number, gravity: GravityPortal['gravity']): void {
    this.course.gravity.push({ x: this.at(time), gravity });
    this.course.route.push({ time, kind: 'flip' });
  }

  private openSurface(x0: number, height: number, solid: boolean): void {
    this.height = height;
    if (this.ceiling !== null) {
      const roof: Roof = { x0, x1: Infinity, bottom: this.ceiling - height, top: this.ceiling + 1 };
      this.course.roofs.push(roof);
      this.surface = roof;
    } else {
      const block: Block = solid ? { x0, x1: Infinity, top: height } : { x0, x1: Infinity, top: height, bottom: height - 1 };
      this.course.blocks.push(block);
      this.surface = block;
    }
  }

  private closeSurface(x1: number): void {
    if (this.surface) this.surface.x1 = x1;
    this.surface = null;
  }

  /** From here on there is no ground, until closePit. Does nothing inside a pit. */
  private openPit(time: number): void {
    this.openPitAt(this.at(time + EDGE));
  }

  private openPitAt(x0: number): void {
    if (this.pit) return;
    this.pit = { x0, x1: Infinity };
    this.course.pits.push(this.pit);
  }

  private closePit(x1: number): void {
    if (this.pit) this.pit.x1 = x1;
    this.pit = null;
  }

  // Orbs ----------------------------------------------------------------------

  /** Places a chain's orbs, and the deck it comes down on. */
  private followChain({ links, height, landing }: Chain): void {
    for (const { time, y, kind } of links) this.placeOrb(time, y, kind);
    const { time, kind } = links[links.length - 1];
    this.openSurface(this.at(time + ORB_VELOCITY[kind] / GRAVITY), height, false);
    this.landedAt = landing;
  }

  /**
   * The longest chain of orbs on the beats after a jump, or a pad, at `start`: at each beat
   * the flight so far says how high the ring must be, and its colour decides what follows.
   */
  private findChain(start: number, pad?: PadKind): Chain | null {
    const { beats, seed } = this.phrase;
    const from = this.height;
    let best: Chain | null = null;
    let bestScore = 0;
    const kinds = hash01(seed, 120) < 0.5 ? (['yellow', 'pink'] as const) : (['pink', 'yellow'] as const);

    const search = (time: number, y: number, velocity: number, links: Link[]): void => {
      if (links.length > 0) {
        const mixed = links.some(({ kind }) => kind !== links[0].kind);
        const score = links.length + (mixed ? 0.5 : 0);
        const end = score > bestScore ? this.landChain(start, links, pad) : null;
        if (end) {
          best = end;
          bestScore = score;
        }
      }
      if (links.length === (pad ? PAD_ORB.maxChain : MAX_CHAIN)) return;
      const isFromPad = pad !== undefined && links.length === 0;
      for (const beat of beats) {
        const wait = beat.time - time;
        if (wait < FILL_GAP) continue;
        if (wait > (isFromPad ? PAD_ORB.gap : ORB_GAP)) break;
        const speed = velocity - GRAVITY * wait;
        const height = y + climbed(velocity, wait);
        if (speed > (isFromPad ? PAD_ORB.maxClimb : ORB_MAX_CLIMB)) continue;
        if (speed < -(isFromPad ? PAD_ORB.maxFall : ORB_MAX_FALL)) continue;
        if (height < from + 0.8 || height > MAX_HEIGHT) continue;
        for (const kind of kinds) {
          search(beat.time, height, ORB_VELOCITY[kind], [...links, { time: beat.time, y: height, kind }]);
        }
      }
    };
    search(start, from, pad ? PAD_VELOCITY[pad] : JUMP_VELOCITY, []);
    return best;
  }

  /** Finds the highest deck that the flight from the last orb surely clears the edge of. */
  private landChain(start: number, links: Link[], pad?: PadKind): Chain | null {
    const lowest = lowestApex(start, this.height, links, pad);
    if (lowest === null) return null;
    const { time, y, kind } = links[links.length - 1];
    for (let height = Math.min(MAX_HEIGHT, Math.floor(lowest - ORB_SPARE)); height >= 1; height--) {
      const landing = time + flightTime(height - y, ORB_VELOCITY[kind]);
      if (this.canEndFrom(landing, height)) return { links, height, landing };
    }
    return null;
  }

  /** A beat for a gravity ring, shortly after a jump at `time`. */
  private findFlipBeat(beats: Phrase['beats'], time: number) {
    return beats.find((beat) => beat.time - time >= FILL_GAP && beat.time - time <= 0.3);
  }
}

/**
 * Being early for one orb and late for the next adds up to a different height at the
 * one after. Tries every combination of the largest errors: returns the lowest top of the
 * last arc, or null if some orb could be out of reach. Pads are never early or late.
 */
function lowestApex(start: number, height: number, links: readonly Link[], pad?: PadKind): number | null {
  let lowest = Infinity;
  for (let errors = 0; errors < 2 ** (links.length + 1); errors++) {
    const errorAt = (press: number) => (errors & (1 << press) ? TIMING_ERROR : -TIMING_ERROR);
    let time = pad ? start : start + errorAt(0);
    let y = height;
    let velocity: number = pad ? PAD_VELOCITY[pad] : JUMP_VELOCITY;
    for (let i = 0; i < links.length; i++) {
      const pressedAt = links[i].time + errorAt(i + 1);
      y += climbed(velocity, pressedAt - time);
      if (Math.abs(y - links[i].y) > ORB_TOUCH - ORB_SPARE) return null;
      time = pressedAt;
      velocity = ORB_VELOCITY[links[i].kind];
    }
    lowest = Math.min(lowest, y + velocity ** 2 / (2 * GRAVITY));
  }
  return lowest;
}

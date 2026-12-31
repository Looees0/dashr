/**
 * The set-pieces of ship corridors and wave tunnels. As with the cube, the route
 * comes first: a line through the corridor that turns on the beat. Obstacles are
 * then put around that line, never on it.
 */

import type { LevelPart } from './levelParts.ts';
import { CEILING, MAX_SAW_RADIUS, SHIP_GRAVITY, SCROLL_SPEED, WAVE_RADIUS, clamp, firstPast } from './physics.ts';
import type { Diamond, Pillar, Saw, TunnelPoint } from './physics.ts';
import type { Beat, Phrase, PiecePicker, ShipPiece, WavePiece } from './phrases.ts';
import { positionAt, speedAt } from './timeline.ts';
import type { Timeline } from './timeline.ts';

/** A point on the planned line; `y` is the height of the player's centre. */
export interface PathPoint {
  time: number;
  y: number;
}

export interface Flight {
  path: PathPoint[];
  pillars: Pillar[];
  saws: Saw[];
  tunnels: TunnelPoint[][];
  diamonds: Diamond[];
  /** Times of the beats that shaped this flight. */
  beats: number[];
}

/**
 * Open space after a portal. The player may arrive at any height, moving either
 * way, and needs time to notice the new mode and get into line.
 */
export const ENTRY_SECONDS = 1.15;
/** Open space before the portal out, at the least. */
export const EXIT_SECONDS = 0.7;
const MIDDLE = CEILING / 2;

/** Free height either side of the ship's line. The ship itself takes up half a block. */
const SHIP_CLEARANCE = 1.6;
/** Extra clearance per block per second above normal speed. */
const SHIP_SPEED_CLEARANCE = 0.035;
const SHIP_PATH_RANGE = 2.3;
/** Shortest time between obstacles, for calm and for fast parts. */
const SHIP_GAP_CALM = 0.8;
const SHIP_GAP_FAST = 0.6;
/** Share of the ship's physical limit that a climb or dive between obstacles may use. */
const SHIP_AGILITY = 0.6;
/** Pillars shorter than this aren't worth drawing. */
const MIN_PILLAR = 0.6;
const MAX_FLOATING_PILLAR = 2.5;
/** Time between points on the curved line of an S-bend. */
const CURVE_STEP = 0.06;
/** Share of the gap to the next obstacle in which a tunnel opens or closes. */
const FLARE = 0.45;
/** Half the width of a stalactite's base, in blocks at 1x speed. */
const STALACTITE_HALF = 1.5;
/** How much wider than usual the gaps of a slalom are: it swings further instead. */
const SLALOM_WIDTH = 1.15;
/** Beats at least this strong get a blade across from a slalom's pillar, in loud parts. */
const ACCENT_STRENGTH = 0.75;
const ACCENT_ENERGY = 0.8;
const ISLAND_HEIGHT = { min: 1, max: 2.4 } as const;
/** An island nearer than this to the floor or the ceiling joins it: the way round would be a trap. */
const MIN_WAY_ROUND = 1.3;
/** Small blades sit this far beside the large ones. */
const SATELLITE_OFFSET = 1.7;
const SATELLITE_RADIUS = 0.55;

/** How far the wave's line may stray from the middle of the corridor. */
const WAVE_PATH_RANGE = 2.4;
/** Shortest straight stretch of tunnel, in blocks; short enough to always fit one in. */
const MIN_LEG = 2.05;
const MIN_ROOM = 2.25;
/** Blocks over which a tunnel narrows from the whole corridor. */
const FUNNEL = 6;
/** How much wider than usual a beat funnel begins. */
const FUNNEL_WIDTH = 2.1;
/** The same for every other beat of a swell. */
const SWELL_WIDTH = 1.7;
/** Turning this many seconds late must still miss the walls. */
const WAVE_FORGIVENESS = 0.055;
/** Smallest diamond, and how far from the middle the way round one may lead. */
const MIN_DIAMOND = 0.35;
const DIAMOND_RANGE = MIDDLE - WAVE_RADIUS - 0.1;

/** Half the vertical distance between the tunnel's walls. */
export function waveClearance(speed: number): number {
  // A late turn puts the wave twice the distance flown meanwhile off its line.
  return 0.45 + 2 * WAVE_FORGIVENESS * speed;
}

/** Shortest time between a ship's obstacles. `gapScale` stretches or shrinks it. */
export function shipGap(part: LevelPart, gapScale: number): number {
  return (part.speed > 1 ? SHIP_GAP_FAST : SHIP_GAP_CALM) * gapScale;
}

/** Shortest time in which the wave can fly a leg. */
export function waveGap(speed: number): number {
  return MIN_LEG / speed;
}

// Ship ------------------------------------------------------------------------

export function buildShipFlight(
  part: LevelPart,
  phrases: readonly Phrase[],
  timeline: Timeline,
  picker: PiecePicker,
): Flight {
  const flight = emptyFlight(part);
  const builder = new ShipBuilder(flight, part, timeline);
  for (const phrase of phrases) {
    const [kind] = picker.rank(phrase, {
      gates: 1.15,
      curve: phrase.pulses.length > 2 ? 1.2 : 0,
      stalactites: 1.2,
      saws: phrase.isGentle ? 0 : 1 + 0.4 * phrase.energy,
      slalom: 1.1 + 0.3 * phrase.energy,
      islands: 1.1 + 0.2 * phrase.energy,
    });
    if (!kind) continue;
    builder[kind](phrase);
    picker.use(phrase, kind, 'ship');
  }
  flight.path.push({ time: part.end, y: MIDDLE });
  return flight;
}

class ShipBuilder implements Record<ShipPiece, (phrase: Phrase) => void> {
  private readonly flight: Flight;
  private readonly timeline: Timeline;
  private readonly speed: number;
  private readonly clearance: number;
  /** End of the line so far. */
  private last: PathPoint;

  constructor(flight: Flight, part: LevelPart, timeline: Timeline) {
    this.flight = flight;
    this.timeline = timeline;
    this.speed = speedAt(timeline, part.start);
    this.clearance = SHIP_CLEARANCE + SHIP_SPEED_CLEARANCE * (this.speed - SCROLL_SPEED);
    this.last = { time: part.start + ENTRY_SECONDS / 3, y: MIDDLE };
  }

  /** Pillars from the floor and the ceiling, some of them floating, with a gap to thread. */
  gates({ pulses }: Phrase): void {
    const { pillars, saws } = this.flight;
    const { clearance } = this;
    pulses.forEach((beat, i) => {
      const width = i % 4 === 3 ? 2 : 1;
      // Kicks raise the floor and snares lower the ceiling; every third obstacle
      // does the opposite, so a steady beat doesn't become a straight line.
      const y = this.aim(beat, beat.isBass === (i % 3 !== 2), width / 2 + 0.5);
      const x = this.at(beat.time);
      const column = { x0: x - width / 2, x1: x + width / 2 };
      const below = y - clearance;
      const above = CEILING - y - clearance;
      const roomier = Math.max(below, above);
      if (i % 4 === 2 && roomier >= 1.6) {
        // A pillar floating clear of the surface, facing a saw half sunk into the other side.
        const side = below > above ? -1 : 1;
        const near = y + side * clearance;
        const far = near + side * Math.min(MAX_FLOATING_PILLAR, roomier - 0.6);
        pillars.push({ ...column, y0: Math.min(near, far), y1: Math.max(near, far) });
        const r = Math.min(1.1, below, above);
        if (r >= 0.5) saws.push({ x, y: side < 0 ? CEILING : 0, r });
        return;
      }
      if (below >= MIN_PILLAR) pillars.push({ ...column, y0: 0, y1: below });
      if (above >= MIN_PILLAR) pillars.push({ ...column, y0: CEILING - above, y1: CEILING });
    });
  }

  /** A tunnel that swings up and down, one bend per beat. */
  curve({ pulses, until }: Phrase): void {
    const { path, tunnels, beats } = this.flight;
    const { clearance } = this;
    const tunnel: TunnelPoint[] = [];
    const addWalls = (time: number, y: number) =>
      tunnel.push({ x: this.at(time), floor: y - clearance, ceiling: y + clearance });

    const before = this.last.time;
    const [first, ...bends] = pulses;
    tunnel.push(this.openAt(first.time - FLARE * (first.time - before)));
    let up = this.last.y <= MIDDLE;
    addWalls(first.time, this.aim(first, up, 0));
    for (const beat of bends) {
      up = !up;
      const from = this.last;
      const span = beat.time - from.time;
      // The sharpest acceleration on half a cosine wave this high is what the ship can do.
      const reach = (2 * SHIP_AGILITY * SHIP_GRAVITY * span ** 2) / Math.PI ** 2;
      const y = from.y + clamp(this.wanted(beat, up) - from.y, -reach, reach);
      const steps = Math.ceil(span / CURVE_STEP);
      for (let step = 1; step <= steps; step++) {
        const time = from.time + (span * step) / steps;
        const height = from.y + ((y - from.y) * (1 - Math.cos((Math.PI * step) / steps))) / 2;
        path.push({ time, y: height });
        addWalls(time, height);
      }
      beats.push(beat.time);
      this.last = { time: beat.time, y };
    }
    tunnel.push(this.openAt(this.last.time + FLARE * (until - this.last.time)));
    tunnels.push(tunnel);
  }

  /** Teeth from the floor and the ceiling in turn, each with a smaller one across from it. */
  stalactites({ pulses, until }: Phrase): void {
    let fromFloor = this.last.y <= MIDDLE;
    pulses.forEach((beat, i) => {
      const gap = Math.min(beat.time - this.last.time, (pulses[i + 1]?.time ?? until) - beat.time);
      const half = Math.min((STALACTITE_HALF * this.speed) / SCROLL_SPEED, 0.4 * gap * this.speed);
      const y = this.aim(beat, fromFloor, half / 2);
      const x = this.at(beat.time);
      const below = y - this.clearance;
      const above = CEILING - y - this.clearance;
      const [floor, hanging] = fromFloor ? [below, above * 0.6] : [below * 0.6, above];
      this.flight.tunnels.push([
        { x: x - half, floor: 0, ceiling: CEILING },
        { x, floor: Math.max(0, floor), ceiling: CEILING - Math.max(0, hanging) },
        { x: x + half, floor: 0, ceiling: CEILING },
      ]);
      fromFloor = !fromFloor;
    });
  }

  /**
   * Tall pillars from the floor and the ceiling in turn, with wide gaps. The renderer hangs
   * a ring in each gap. In loud parts a blade faces the pillar on every strong beat.
   */
  slalom({ pulses, energy }: Phrase): void {
    const { pillars, saws } = this.flight;
    const clearance = this.clearance * SLALOM_WIDTH;
    let up = this.last.y <= MIDDLE;
    for (const beat of pulses) {
      const y = this.aim({ ...beat, strength: 1 }, up, 1);
      const x = this.at(beat.time);
      const column = { x0: x - 0.5, x1: x + 0.5 };
      const reach = (up ? y : CEILING - y) - clearance;
      if (reach >= MIN_PILLAR) {
        pillars.push(up ? { ...column, y0: 0, y1: reach } : { ...column, y0: CEILING - reach, y1: CEILING });
      }
      const r = Math.min(1.1, (up ? CEILING - y : y) - clearance);
      if (energy >= ACCENT_ENERGY && beat.strength >= ACCENT_STRENGTH && r >= 0.4) {
        saws.push({ x, y: up ? CEILING : 0, r });
      }
      up = !up;
    }
  }

  /** Blocks floating in mid-air, to be passed above and below in turn. */
  islands({ pulses }: Phrase): void {
    let up = this.last.y <= MIDDLE;
    pulses.forEach((beat, i) => {
      const width = i % 3 === 2 ? 2.4 : 1.4;
      const y = this.aim({ ...beat, strength: 1 }, up, width / 2 + 0.5);
      // How far the side turned to the line is from the surface behind the island.
      const reach = (up ? y : CEILING - y) - this.clearance;
      const x = this.at(beat.time);
      if (reach >= MIN_PILLAR) {
        // Centred in the corridor if the line swings wide enough for that.
        const height = clamp(2 * (reach - MIDDLE), ISLAND_HEIGHT.min, ISLAND_HEIGHT.max);
        const gap = reach - height < MIN_WAY_ROUND ? 0 : reach - height;
        const [y0, y1] = up ? [gap, reach] : [CEILING - reach, CEILING - gap];
        this.flight.pillars.push({ x0: x - width / 2, x1: x + width / 2, y0, y1 });
      }
      up = !up;
    });
  }

  /** An open chamber with clusters of blades above and below the line. */
  saws({ pulses }: Phrase): void {
    const { saws } = this.flight;
    pulses.forEach((beat, i) => {
      const y = this.aim(beat, i % 2 === 0, SATELLITE_OFFSET);
      const x = this.at(beat.time);
      const cluster: Saw[] = [];
      for (const side of [-1, 1]) {
        const room = (side < 0 ? y : CEILING - y) - this.clearance;
        if (room < 0.5) continue;
        const r = Math.min(MAX_SAW_RADIUS, Math.max(0.5, room / 1.7));
        const center = y + side * (this.clearance + r);
        cluster.push({ x, y: center, r });
        if (room < 2) continue;
        // Small blades spin beside the large one, further from the line than its near edge.
        const satellite = center + side * 0.5;
        for (const dx of [-SATELLITE_OFFSET, SATELLITE_OFFSET]) {
          cluster.push({ x: x + dx * Math.max(1, r), y: satellite, r: SATELLITE_RADIUS });
        }
      }
      saws.push(...cluster.sort((a, b) => a.x - b.x));
    });
  }

  private at(time: number): number {
    return positionAt(this.timeline, time);
  }

  private openAt(time: number): TunnelPoint {
    return { x: this.at(time), floor: 0, ceiling: CEILING };
  }

  private wanted(beat: Beat, up: boolean): number {
    return MIDDLE + (up ? 1 : -1) * SHIP_PATH_RANGE * (0.5 + 0.5 * beat.strength);
  }

  /**
   * Leads the line to this beat's height, as far as the ship can climb or dive in time.
   * It is level for `halfWidth` blocks on both sides, while the ship is beside the obstacle.
   */
  private aim(beat: Beat, up: boolean, halfWidth: number): number {
    const { time } = beat;
    const level = halfWidth / this.speed;
    const climbTime = Math.max(0, time - level - this.last.time);
    const reach = (SHIP_AGILITY * SHIP_GRAVITY * climbTime ** 2) / 4;
    const y = this.last.y + clamp(this.wanted(beat, up) - this.last.y, -reach, reach);
    this.flight.path.push({ time: time - level, y });
    if (level > 0) this.flight.path.push({ time: time + level, y });
    this.flight.beats.push(time);
    this.last = { time: time + level, y };
    return y;
  }
}

// Wave ------------------------------------------------------------------------

export function buildWaveFlight(
  part: LevelPart,
  phrases: readonly Phrase[],
  timeline: Timeline,
  picker: PiecePicker,
): Flight {
  const flight = emptyFlight(part);
  const builder = new WaveBuilder(flight, part, timeline);
  for (const phrase of phrases) {
    const kinds = picker.rank(phrase, { zigzag: 1, funnel: 1.1, diamonds: 1.5, swell: 1.1, flare: 1 });
    const kind = kinds.find((option) => builder[option](phrase));
    if (kind) picker.use(phrase, kind, 'wave');
  }
  builder.finish(part.end);
  return flight;
}

/** A turn of the line, or a place where it passes between two rooms. */
interface Turn extends PathPoint {
  floor: number;
  ceiling: number;
}

/** All of a part's wave pieces share one tunnel. Each returns whether it fitted. */
class WaveBuilder implements Record<WavePiece, (phrase: Phrase) => boolean> {
  private readonly flight: Flight;
  private readonly timeline: Timeline;
  private readonly speed: number;
  private readonly half: number;
  private readonly turns: Turn[];
  /** Which way the line leaves its last turn. */
  private direction = 1;

  constructor(flight: Flight, part: LevelPart, timeline: Timeline) {
    this.flight = flight;
    this.timeline = timeline;
    this.speed = speedAt(timeline, part.start);
    this.half = waveClearance(this.speed);
    this.turns = [this.turn(part.start + ENTRY_SECONDS, MIDDLE)];
  }

  /** A tight corridor that turns on every beat. */
  zigzag({ pulses }: Phrase): boolean {
    return this.turnOn(pulses, () => 1);
  }

  /** The same, but it starts out wide and closes in with each beat. */
  funnel({ pulses }: Phrase): boolean {
    const count = Math.max(1, pulses.length - 1);
    return this.turnOn(pulses, (i) => FUNNEL_WIDTH - ((FUNNEL_WIDTH - 1) * i) / count);
  }

  /** And the other way round: it starts out tight and opens up. */
  flare({ pulses }: Phrase): boolean {
    const count = Math.max(1, pulses.length - 1);
    return this.turnOn(pulses, (i) => 1 + ((FUNNEL_WIDTH - 1) * i) / count);
  }

  /** Breathes: wide on one beat, tight on the next. */
  swell({ pulses }: Phrase): boolean {
    return this.turnOn(pulses, (i) => (i % 2 === 0 ? SWELL_WIDTH : 1));
  }

  /**
   * Diamond-shaped rooms with a solid diamond in each. The way over the top and the
   * way underneath are mirror images, so either will do.
   */
  diamonds({ pulses }: Phrase): boolean {
    const { turns, flight, half, speed } = this;
    const start = { turns: turns.length, diamonds: flight.diamonds.length, beats: flight.beats.length };
    let next = 0;
    while (next < pulses.length && !this.reachMiddle(pulses[next].time)) next++;
    if (next === pulses.length) return false;
    if (turns.length > start.turns) flight.beats.push(pulses[next].time);
    else next = -1; // Already in the middle, so the first room can start right away.

    for (let i = next + 1; i < pulses.length; i++) {
      const from = turns[turns.length - 1];
      const distance = (pulses[i].time - from.time) * speed;
      const rooms = this.countRooms(distance);
      if (rooms === 0) continue;
      const leg = distance / (2 * rooms);
      const legSeconds = leg / speed;
      for (let room = 0; room < rooms; room++) {
        const middle = from.time + (2 * room + 1) * legSeconds;
        turns.push({
          time: middle,
          y: MIDDLE + this.direction * leg,
          floor: MIDDLE - leg - half,
          ceiling: MIDDLE + leg + half,
        });
        flight.diamonds.push({ x: positionAt(this.timeline, middle), y: MIDDLE, r: leg - half });
        turns.push(this.turn(middle + legSeconds, MIDDLE));
      }
      flight.beats.push(pulses[i].time);
    }
    if (flight.diamonds.length > start.diamonds) return true;
    turns.length = start.turns;
    flight.beats.length = start.beats;
    return false;
  }

  /** Draws the walls around the finished line. */
  finish(partEnd: number): void {
    const { turns, flight } = this;
    if (turns.length < 3) {
      flight.beats.length = 0;
      flight.path.push({ time: partEnd, y: MIDDLE });
      return;
    }
    const tunnel: TunnelPoint[] = turns.map(({ time, floor, ceiling }) => ({
      x: positionAt(this.timeline, time), floor, ceiling,
    }));
    tunnel.unshift({ x: tunnel[0].x - FUNNEL, floor: 0, ceiling: CEILING });
    // The way out flares at 45 degrees, so from anywhere in it both directions are safe.
    const mouth = tunnel[tunnel.length - 1];
    const flare = Math.max(0.5, mouth.floor, CEILING - mouth.ceiling);
    tunnel.push({ x: mouth.x + flare, floor: mouth.floor - flare, ceiling: mouth.ceiling + flare });
    flight.tunnels.push(tunnel);
    flight.path.push(...turns.map(({ time, y }) => ({ time, y })), { time: partEnd, y: turns[turns.length - 1].y });
  }

  private turn(time: number, y: number, width = 1): Turn {
    return { time, y, floor: y - this.half * width, ceiling: y + this.half * width };
  }

  /** Turns on each beat it can. `widthOf` scales the tunnel at the i-th beat. */
  private turnOn(pulses: readonly Beat[], widthOf: (index: number) => number): boolean {
    const { turns, flight, speed } = this;
    const before = turns.length;
    pulses.forEach(({ time }, i) => {
      const from = turns[turns.length - 1];
      const legs = foldLegs(from.y, this.direction, (time - from.time) * speed);
      if (legs === 0) return;
      const legSeconds = (time - from.time) / legs;
      for (let leg = 1; leg <= legs; leg++) {
        const { y } = turns[turns.length - 1];
        turns.push(this.turn(from.time + leg * legSeconds, y + this.direction * legSeconds * speed, widthOf(i)));
        this.direction = -this.direction;
      }
      flight.beats.push(time);
    });
    return turns.length > before;
  }

  /** Zigzags so as to be in the middle at `time`, facing the way it does now. */
  private reachMiddle(time: number): boolean {
    const { turns, speed, direction } = this;
    const from = turns[turns.length - 1];
    if (Math.abs(from.y - MIDDLE) < 1e-6) return true;
    const distance = (time - from.time) * speed;
    const rise = (MIDDLE - from.y) * direction;
    for (let bends = 1; bends <= 6; bends++) {
      const there = (distance + rise) / (2 * bends);
      const back = (distance - rise) / (2 * bends);
      if (Math.min(there, back) < MIN_LEG * 0.75) return false;
      const points: Turn[] = [];
      let last: PathPoint = from;
      for (let leg = 0; leg < 2 * bends; leg++) {
        const length = leg % 2 === 0 ? there : back;
        const y = last.y + (leg % 2 === 0 ? direction : -direction) * length;
        last = this.turn(last.time + length / speed, y);
        points.push(last as Turn);
      }
      if (points.every(({ y }) => Math.abs(y - MIDDLE) <= WAVE_PATH_RANGE + 0.3)) {
        points[points.length - 1] = this.turn(time, MIDDLE);
        turns.push(...points);
        return true;
      }
    }
    return false;
  }

  /** How many rooms of a playable size fill this distance exactly, or 0. */
  private countRooms(distance: number): number {
    for (let rooms = 1; distance / (2 * rooms) >= this.half + MIN_DIAMOND; rooms++) {
      if (distance / (2 * rooms) <= DIAMOND_RANGE) return rooms;
    }
    return 0;
  }
}

/**
 * Into how many equal legs to fold a stretch of tunnel so that it turns exactly
 * on the next beat and stays in range, or 0 if that beat should be skipped.
 *
 * An even number of legs ends where it began, facing the same way, so a long
 * enough stretch always has a fold that fits: skipping can't go on forever.
 */
function foldLegs(y: number, direction: number, distance: number): number {
  for (let legs = 1; distance / legs >= MIN_LEG; legs++) {
    const leg = distance / legs;
    const turnY = y + direction * leg;
    if (Math.abs(turnY - MIDDLE) > WAVE_PATH_RANGE) continue;
    const endY = legs % 2 === 0 ? y : turnY;
    const nextDirection = legs % 2 === 0 ? direction : -direction;
    if (WAVE_PATH_RANGE - nextDirection * (endY - MIDDLE) >= MIN_ROOM) return legs;
  }
  return 0;
}

function emptyFlight(part: LevelPart): Flight {
  return {
    path: [{ time: part.start, y: MIDDLE }],
    pillars: [],
    saws: [],
    tunnels: [],
    diamonds: [],
    beats: [],
  };
}

/** Height of the planned line at `time`; `path` is sorted by time. */
export function pathHeight(path: readonly PathPoint[], time: number): number {
  const next = firstPast(path, time, (point) => point.time);
  const b = path[Math.min(next, path.length - 1)];
  const a = path[Math.max(0, next - 1)];
  if (b.time <= a.time) return b.y;
  return a.y + (b.y - a.y) * clamp((time - a.time) / (b.time - a.time), 0, 1);
}

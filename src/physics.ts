/**
 * Shared player physics.
 *
 * The level generator's playability check and the live game both step the player
 * through this one function, so "the generator proved it" and "the player can
 * do it" cannot drift apart.
 *
 * Units: 1 unit = 1 block = the cube's side length. Time is in seconds.
 * y points up, and y = 0 is the ground surface. The player's position is the
 * bottom centre of a one-block box, in every mode and whichever way gravity pulls.
 */

/** Speed at 1x, in blocks per second. Speed portals multiply it. */
export const SCROLL_SPEED = 10.4;
export const GRAVITY = 105;
export const JUMP_VELOCITY = 21;
export const PHYSICS_DT = 1 / 240;

/** Seconds a jump lasts when it lands at the height it started from. */
export const T_AIR = (2 * JUMP_VELOCITY) / GRAVITY;
/** Blocks travelled during that jump at 1x speed; it scales with the speed. */
export const D_JUMP = SCROLL_SPEED * T_AIR;

export type PadKind = 'yellow' | 'pink';
export type OrbKind = 'yellow' | 'pink' | 'blue';

/** Yellow pads throw the cube about twice as high as a jump; pink ones hop, for quick fills. */
export const PAD_VELOCITY: Readonly<Record<PadKind, number>> = { yellow: 29, pink: 17.5 };
/** Yellow orbs give one more ordinary jump in mid-air, pink ones half of one. */
export const ORB_VELOCITY = { yellow: JUMP_VELOCITY, pink: 15 } as const;
/** Blue orbs flip gravity, and start the cube off towards its new floor at this speed. */
export const FLIP_VELOCITY = 8;

/** The ball falls more gently than the cube, so that a crossing from floor to ceiling can be read. */
export const BALL_GRAVITY = 70;

/** Outside cube mode, a ceiling hangs this high above the ground. */
export const CEILING = 8;
export const SHIP_LIFT = 40;
export const SHIP_GRAVITY = 34;
export const SHIP_MAX_SPEED = 11;

/** Spike hitboxes are 35% smaller than the triangle that is drawn. */
export const SPIKE_HITBOX_SCALE = 1 - 0.35;
export const SPIKE_WIDTH = 1;
export const SPIKE_HEIGHT = 1;
/** Drawn height of a spike bed; its hitbox is inset like that of a spike. */
export const BED_HEIGHT = 0.6;
/** Beds are never longer than this; longer stretches are several beds in a row. */
export const MAX_BED_LENGTH = 8;
/** How much shorter a bed's hitbox is than the bed, at each end. */
const BED_INSET = 0.15;
/** Fraction of a saw's drawn radius that kills. */
export const SAW_HITBOX_SCALE = 0.8;
/** Radius of the wave's hitbox; the arrow is drawn much larger. */
export const WAVE_RADIUS = 0.2;
/** Half the width of the zone in which a pad fires. */
export const PAD_HALF_WIDTH = 0.5;
const PAD_HEIGHT = 0.3;
/** Half the side of the square zone that counts as touching an orb. It is larger than the ring. */
const ORB_REACH = 0.8;

const HALF_CUBE = 0.5;
/** How far the cube's centre may be from an orb's, along each axis, to use it. */
export const ORB_TOUCH = HALF_CUBE + ORB_REACH;
const CUBE = 1;
/** Half the side of the ship's hitbox for saws. */
const HALF_SHIP = 0.35;
/** The ship's radius against sloped tunnel walls. */
const SHIP_RADIUS = 0.4;

/** A cube this far below the ground has fallen into a pit. */
export const PIT_DEPTH = 1.5;
/** An upside-down cube this high up has missed its ceiling. */
const SKY = 14;

/** How far into a surface the player may be and still be let off (corner forgiveness). */
const LEDGE_GRACE = 0.25;
/** Leaving a ship while climbing must not throw the cube into the air. */
const MAX_EXIT_CLIMB = 6;

/** Half a turn per full jump. */
const SPIN_SPEED = Math.PI / T_AIR;
const QUARTER_TURN = Math.PI / 2;
/** Radians the ball turns per block: slower than real rolling, which would be a blur. */
const BALL_SPIN = 1;
/** How quickly the ship's nose follows its direction, per second. */
const SHIP_TURN_RATE = 14;

export type Mode = 'cube' | 'ship' | 'wave' | 'ball';

/** 1 pulls down, -1 pulls up. */
export type Gravity = 1 | -1;

/** `x` is the centre of its base. */
export interface Spike {
  x: number;
  /** Surface it is fixed to. The ground if absent. */
  y?: number;
  /** Whether it hangs from that surface instead of standing on it. */
  flipped?: boolean;
}

/**
 * A strip of small spikes along a surface, in ball parts. It is there to be avoided by
 * changing sides, not to be jumped, so the spacing of spikes doesn't apply to it.
 */
export interface SpikeBed {
  x0: number;
  x1: number;
  /** Surface it is fixed to. The ground if absent. */
  y?: number;
  flipped?: boolean;
}

/** Something to run along the top of. Without a `bottom` it is solid down to the ground. */
export interface Block {
  x0: number;
  x1: number;
  top: number;
  bottom?: number;
}

/** Overhead structure whose underside an upside-down cube runs along. */
export interface Roof {
  x0: number;
  x1: number;
  bottom: number;
  top: number;
}

/** Stretch without any ground. */
export interface Pit {
  x0: number;
  x1: number;
}

/** Launches the cube on contact. `x` is the centre, `y` the surface it lies on. Yellow by default. */
export interface Pad {
  x: number;
  y: number;
  kind?: PadKind;
}

/** Ring that acts when pressed; `x`, `y` is its centre. Yellow by default. */
export interface Orb {
  x: number;
  y: number;
  kind?: OrbKind;
}

/** Sets which way a cube falls. Spans the full height, so it can't be missed. */
export interface GravityPortal {
  x: number;
  gravity: Gravity;
}

/** Solid box in a ship corridor; it may stand, hang or float. */
export interface Pillar {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Spinning blade; `r` is the drawn radius. */
export interface Saw {
  x: number;
  y: number;
  r: number;
}

/** Square standing on its corner in a wave tunnel; `r` is half its diagonal. */
export interface Diamond {
  x: number;
  y: number;
  r: number;
}

/**
 * Walls of a tunnel, joined by straight lines. Where a wall is outside the
 * corridor, the corridor's own (harmless) ground or ceiling is what you touch.
 */
export interface TunnelPoint {
  x: number;
  floor: number;
  ceiling: number;
}

/** Spans the full height, so it can't be missed: the mode depends on `x` alone. */
export interface ModeChange {
  x: number;
  mode: Mode;
}

/**
 * Every list is sorted by x. Things in the same list never overlap one another in x,
 * so there is at most one block, one roof and one tunnel at any x. Only spike beds may
 * overlap, one on the floor and one on the ceiling; they are sorted by where they begin.
 */
export interface Obstacles {
  spikes: readonly Spike[];
  beds: readonly SpikeBed[];
  blocks: readonly Block[];
  roofs: readonly Roof[];
  pits: readonly Pit[];
  gravity: readonly GravityPortal[];
  pads: readonly Pad[];
  orbs: readonly Orb[];
  pillars: readonly Pillar[];
  saws: readonly Saw[];
  tunnels: readonly (readonly TunnelPoint[])[];
  diamonds: readonly Diamond[];
  /** The level starts as a cube. */
  modes: readonly ModeChange[];
}

export const EMPTY_WORLD: Obstacles = {
  spikes: [], beds: [], blocks: [], roofs: [], pits: [], gravity: [], pads: [], orbs: [],
  pillars: [], saws: [], tunnels: [], diamonds: [], modes: [],
};

export interface PlayerState {
  mode: Mode;
  x: number;
  y: number;
  vy: number;
  /** Always 1 in ships and waves. */
  gravity: Gravity;
  grounded: boolean;
  /** Radians, clockwise. */
  rotation: number;
  /**
   * Whether the latest step touched down. With jump held the cube lands and
   * relaunches in one step, so `grounded` alone never shows that landing.
   */
  landed: boolean;
  dead: boolean;
  held: boolean;
  /**
   * Whether the current press has not caused a jump yet. Orbs need such a press,
   * so holding on from the last jump sails through them, but pressing early works.
   * The ball changes sides once for each such press.
   */
  pressReady: boolean;
  /** Pads and orbs work once: those with an index below these are spent. */
  padsUsed: number;
  orbsUsed: number;
}

export function createPlayer(x = 0): PlayerState {
  return {
    mode: 'cube', x, y: 0, vy: 0, gravity: 1, grounded: true, rotation: 0, landed: false, dead: false,
    held: false, pressReady: false, padsUsed: 0, orbsUsed: 0,
  };
}

/**
 * Advances the player by one fixed step, ending at horizontal position `x`.
 * `x` is an input because the audio clock owns it.
 */
export function stepPlayer(player: PlayerState, x: number, held: boolean, world: Obstacles): void {
  if (player.dead) return;
  player.landed = false;
  const isNewPress = held && !player.held;
  player.pressReady = held && (player.pressReady || isNewPress);
  player.held = held;

  const mode = modeAt(world.modes, x);
  if (mode !== player.mode) {
    enterMode(player, mode);
    // Holding on from a jump or a climb must not turn the ball over as soon as it lands.
    if (mode === 'ball') player.pressReady = isNewPress;
  }

  if (mode === 'cube') stepCube(player, x, world);
  else if (mode === 'ball') stepBall(player, x, world);
  else if (mode === 'ship') stepShip(player, x, world);
  else stepWave(player, x, world);
  player.x = x;
}

export function modeAt(modes: readonly ModeChange[], x: number): Mode {
  let i = modes.length - 1;
  while (i >= 0 && modes[i].x > x) i--;
  return i < 0 ? 'cube' : modes[i].mode;
}

function enterMode(player: PlayerState, mode: Mode): void {
  player.mode = mode;
  player.gravity = 1;
  player.grounded = false;
  if (mode === 'cube') {
    player.y = Math.max(0, player.y);
    player.vy = Math.min(player.vy, MAX_EXIT_CLIMB);
  } else if (mode === 'ball') {
    player.y = clamp(player.y, 0, CEILING - CUBE);
    player.vy = Math.min(player.vy, MAX_EXIT_CLIMB);
  } else {
    // Half the speed carries over, which feels smooth without a lurch.
    player.vy = clamp(player.vy / 2, -SHIP_MAX_SPEED, SHIP_MAX_SPEED);
    player.rotation = 0;
  }
}

function stepCube(cube: PlayerState, x: number, world: Obstacles): void {
  crossGravityPortals(cube, x, world.gravity);
  if (cube.grounded && cube.held) jump(cube);

  if (!cube.grounded) {
    fall(cube, GRAVITY);
    cube.rotation += cube.gravity * SPIN_SPEED * PHYSICS_DT;
  }

  touchSolids(cube, x, world);
  if (cube.landed) cube.rotation = Math.round(cube.rotation / QUARTER_TURN) * QUARTER_TURN;
  cube.dead ||= hitsSpikes(x, cube.y, world);
  if (cube.dead) return;

  if (cube.gravity > 0) touchPads(cube, x, world.pads);
  if (!cube.grounded && cube.pressReady) touchOrbs(cube, x, world.orbs);

  // Hold-to-jump: relaunch on the very step the cube touches down.
  if (cube.grounded && cube.held) jump(cube);
}

/**
 * Rolls along the floor or the ceiling, and changes sides when pressed. A press in
 * mid-air counts on touchdown if it is still held by then; holding on doesn't repeat it.
 */
function stepBall(ball: PlayerState, x: number, world: Obstacles): void {
  if (ball.grounded && ball.pressReady) turnOver(ball);
  if (!ball.grounded) fall(ball, BALL_GRAVITY);
  ball.rotation += ball.gravity * BALL_SPIN * Math.max(0, x - ball.x);

  touchSolids(ball, x, world, CEILING);
  ball.dead ||= hitsSpikes(x, ball.y, world);
  if (ball.dead) return;

  // Like the cube, it answers a waiting press on the very step it touches down.
  if (ball.grounded && ball.pressReady) turnOver(ball);
}

function turnOver(ball: PlayerState): void {
  ball.vy = FLIP_VELOCITY * ball.gravity;
  ball.gravity = ball.gravity > 0 ? -1 : 1;
  ball.grounded = false;
  ball.pressReady = false;
}

/**
 * Exact integration for constant acceleration, so a simulated jump lasts exactly
 * 2 * v0 / g rather than drifting with the step size.
 */
function fall(player: PlayerState, strength: number): void {
  const pull = strength * player.gravity;
  player.y += player.vy * PHYSICS_DT - 0.5 * pull * PHYSICS_DT * PHYSICS_DT;
  player.vy -= pull * PHYSICS_DT;
}

function crossGravityPortals(cube: PlayerState, x: number, portals: readonly GravityPortal[]): void {
  for (let i = firstPast(portals, cube.x); i < portals.length && portals[i].x <= x; i++) {
    if (portals[i].gravity === cube.gravity) continue;
    cube.gravity = portals[i].gravity;
    cube.vy /= 2;
    cube.grounded = false;
  }
}

/**
 * Lands the cube, lets it run off edges, and kills it against walls. Heights in here
 * are measured against gravity, so upside down is not a special case: the soles are
 * always at `feet`, and a floor is always whatever lies below them. A corridor has a
 * solid `ceiling` all along.
 */
function touchSolids(cube: PlayerState, x: number, { blocks, roofs, pits }: Obstacles, ceiling = Infinity): void {
  const { gravity } = cube;
  const left = x - HALF_CUBE;
  const right = x + HALF_CUBE;
  const feet = gravity > 0 ? cube.y : -cube.y - CUBE;
  let floor = -Infinity;
  let overhead = Infinity;

  /** Takes a box into account; returns whether the cube has run into its side. */
  const hitsSide = (bottom: number, top: number): boolean => {
    const near = gravity > 0 ? top : -bottom;
    const far = gravity > 0 ? bottom : -top;
    if (near - feet <= LEDGE_GRACE) floor = Math.max(floor, near);
    else if (feet + CUBE - far <= LEDGE_GRACE) overhead = Math.min(overhead, far);
    else return true;
    return false;
  };

  const pit = pits[firstPast(pits, left, endOf)];
  const isOverPit = pit !== undefined && pit.x0 <= left && pit.x1 >= right;
  let crashed = !isOverPit && hitsSide(-Infinity, 0);
  if (ceiling < Infinity) crashed ||= hitsSide(ceiling, Infinity);
  for (let i = firstPast(blocks, left, endOf); i < blocks.length && blocks[i].x0 < right; i++) {
    crashed ||= hitsSide(blocks[i].bottom ?? -Infinity, blocks[i].top);
  }
  for (let i = firstPast(roofs, left, endOf); i < roofs.length && roofs[i].x0 < right; i++) {
    crashed ||= hitsSide(roofs[i].bottom, roofs[i].top);
  }
  if (crashed || cube.y < -PIT_DEPTH || cube.y > SKY) {
    cube.dead = true;
    return;
  }

  const climb = cube.vy * gravity;
  if (cube.grounded) {
    if (feet > floor + 1e-9) {
      // Ran off an edge.
      cube.grounded = false;
      cube.vy = 0;
    }
  } else if (climb <= 0 && feet <= floor + 1e-9) {
    cube.y = gravity > 0 ? floor : -floor - CUBE;
    cube.vy = 0;
    cube.grounded = true;
    cube.landed = true;
  } else if (climb > 0 && feet + CUBE > overhead) {
    // Bumped its head: that stops the climb, but isn't deadly.
    cube.y = gravity > 0 ? overhead - CUBE : -overhead;
    cube.vy = 0;
  }
}

const startOf = (item: { x0: number }) => item.x0;
const endOf = (item: { x1: number }) => item.x1;

function touchPads(cube: PlayerState, x: number, pads: readonly Pad[]): void {
  for (let i = Math.max(cube.padsUsed, firstPast(pads, x - PAD_HALF_WIDTH)); i < pads.length; i++) {
    const pad = pads[i];
    if (pad.x >= x + PAD_HALF_WIDTH) return;
    if (cube.y < pad.y - LEDGE_GRACE || cube.y > pad.y + PAD_HEIGHT) continue;
    cube.vy = PAD_VELOCITY[pad.kind ?? 'yellow'];
    cube.grounded = false;
    cube.padsUsed = i + 1;
  }
}

function touchOrbs(cube: PlayerState, x: number, orbs: readonly Orb[]): void {
  const reach = ORB_TOUCH;
  for (let i = Math.max(cube.orbsUsed, firstPast(orbs, x - reach)); i < orbs.length; i++) {
    const { x: orbX, y: orbY, kind = 'yellow' } = orbs[i];
    if (orbX >= x + reach) return;
    if (Math.abs(orbY - (cube.y + HALF_CUBE)) >= reach) continue;
    if (kind === 'blue') {
      // Up becomes down, so the way it was jumping is now the way it falls.
      cube.vy = FLIP_VELOCITY * cube.gravity;
      cube.gravity = cube.gravity > 0 ? -1 : 1;
    } else {
      cube.vy = ORB_VELOCITY[kind] * cube.gravity;
    }
    cube.pressReady = false;
    cube.orbsUsed = i + 1;
    return;
  }
}

/** Holding thrusts up, releasing falls. Surfaces are safe to slide along; walls and saws are not. */
function stepShip(ship: PlayerState, x: number, world: Obstacles): void {
  const acceleration = ship.held ? SHIP_LIFT : -SHIP_GRAVITY;
  const vy = clamp(ship.vy + acceleration * PHYSICS_DT, -SHIP_MAX_SPEED, SHIP_MAX_SPEED);
  ship.y += ((ship.vy + vy) / 2) * PHYSICS_DT;
  ship.vy = vy;

  let floor = 0;
  let ceiling = CEILING;
  const { pillars, saws } = world;
  for (let i = firstPast(pillars, x - HALF_CUBE, endOf); i < pillars.length; i++) {
    const { x0, y0, y1 } = pillars[i];
    if (x0 >= x + HALF_CUBE) break;
    if (y1 <= ship.y || y0 >= ship.y + CUBE) continue;
    if (y1 - ship.y <= LEDGE_GRACE) floor = Math.max(floor, y1);
    else if (ship.y + CUBE - y0 <= LEDGE_GRACE) ceiling = Math.min(ceiling, y0);
    else {
      ship.dead = true;
      return;
    }
  }
  if (ship.y <= floor) {
    ship.y = floor;
    ship.vy = Math.max(0, ship.vy);
  } else if (ship.y >= ceiling - CUBE) {
    ship.y = ceiling - CUBE;
    ship.vy = Math.min(0, ship.vy);
  }

  const centerY = ship.y + HALF_CUBE;
  for (let i = firstPast(saws, x - MAX_SAW_REACH); i < saws.length; i++) {
    const saw = saws[i];
    if (saw.x > x + MAX_SAW_REACH) break;
    const dx = Math.max(0, Math.abs(saw.x - x) - HALF_SHIP);
    const dy = Math.max(0, Math.abs(saw.y - centerY) - HALF_SHIP);
    if (Math.hypot(dx, dy) < saw.r * SAW_HITBOX_SCALE) {
      ship.dead = true;
      return;
    }
  }

  if (hitsTunnel(x, centerY, SHIP_RADIUS, world.tunnels)) {
    ship.dead = true;
    return;
  }

  const tilt = -Math.atan2(ship.vy, SCROLL_SPEED);
  ship.rotation += (tilt - ship.rotation) * SHIP_TURN_RATE * PHYSICS_DT;
}

/** The largest saw the generator may place, plus half the ship. */
export const MAX_SAW_RADIUS = 1.5;
const MAX_SAW_REACH = MAX_SAW_RADIUS + HALF_CUBE;

/** Moves as far up or down as it moves forward, so always at 45 degrees, at any speed. */
function stepWave(wave: PlayerState, x: number, world: Obstacles): void {
  const forward = Math.max(0, x - wave.x);
  const centerY = wave.y + HALF_CUBE;
  const moved = clamp(centerY + (wave.held ? forward : -forward), WAVE_RADIUS, CEILING - WAVE_RADIUS);
  wave.vy = (moved - centerY) / PHYSICS_DT;
  wave.y = moved - HALF_CUBE;
  const sliding = moved === WAVE_RADIUS || moved === CEILING - WAVE_RADIUS;
  if (sliding) wave.vy = 0;
  wave.rotation = sliding ? 0 : (wave.held ? -1 : 1) * (Math.PI / 4);
  wave.dead = hitsTunnel(x, moved, WAVE_RADIUS, world.tunnels) || hitsDiamond(x, moved, world.diamonds);
}

/** Whether a circle touches a tunnel wall. */
function hitsTunnel(x: number, y: number, radius: number, tunnels: Obstacles['tunnels']): boolean {
  for (const points of tunnels) {
    if (points[0].x > x + radius) return false;
    if (points[points.length - 1].x < x - radius) continue;
    for (let i = Math.max(1, firstPast(points, x - radius)); i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a.x > x + radius) break;
      if (hitsWall(x, y, radius, a.x, a.floor, b.x, b.floor)) return true;
      // The ceiling is a floor seen upside down.
      if (hitsWall(x, CEILING - y, radius, a.x, CEILING - a.ceiling, b.x, CEILING - b.ceiling)) return true;
    }
  }
  return false;
}

/** Whether a circle touches the solid under the line from (x0, h0) to (x1, h1). Only what is above 0 counts. */
function hitsWall(
  x: number, y: number, radius: number,
  x0: number, h0: number, x1: number, h1: number,
): boolean {
  if (h0 <= 0 && h1 <= 0) return false;
  const slope = (h1 - h0) / (x1 - x0);
  if (h0 < 0) {
    x0 -= h0 / slope;
    h0 = 0;
  } else if (h1 < 0) {
    x1 -= h1 / slope;
    h1 = 0;
  }
  if (x >= x0 && x <= x1 && y <= h0 + slope * (x - x0)) return true;
  const run = x1 - x0;
  const rise = h1 - h0;
  const t = clamp(((x - x0) * run + (y - h0) * rise) / (run * run + rise * rise), 0, 1);
  return Math.hypot(x0 + t * run - x, h0 + t * rise - y) < radius;
}

function hitsDiamond(x: number, y: number, diamonds: readonly Diamond[]): boolean {
  for (let i = firstPast(diamonds, x - CEILING); i < diamonds.length; i++) {
    const diamond = diamonds[i];
    if (diamond.x > x + CEILING) return false;
    if (Math.abs(diamond.x - x) + Math.abs(diamond.y - y) < diamond.r + WAVE_RADIUS * Math.SQRT2) return true;
  }
  return false;
}

function jump(cube: PlayerState): void {
  cube.vy = JUMP_VELOCITY * cube.gravity;
  cube.grounded = false;
  cube.pressReady = false;
}

/**
 * Corners of the shrunk spike triangle, scaled about the drawn triangle's centroid.
 * Heights are measured from the surface the spike is on, towards its tip.
 */
export function spikeHitbox(spike: Spike) {
  const centroidY = SPIKE_HEIGHT / 3;
  return {
    halfWidth: (SPIKE_WIDTH / 2) * SPIKE_HITBOX_SCALE,
    x: spike.x,
    baseY: centroidY - centroidY * SPIKE_HITBOX_SCALE,
    apexY: centroidY + (SPIKE_HEIGHT - centroidY) * SPIKE_HITBOX_SCALE,
  };
}

/** Whether a one-block box touches any spike or spike bed. */
function hitsSpikes(x: number, y: number, { spikes, beds }: Obstacles): boolean {
  const reach = HALF_CUBE + SPIKE_WIDTH;
  for (let i = firstPast(spikes, x - reach); i < spikes.length && spikes[i].x <= x + reach; i++) {
    if (hitsSpike(x, y, spikes[i])) return true;
  }
  for (let i = firstPast(beds, x - HALF_CUBE - MAX_BED_LENGTH, startOf); i < beds.length; i++) {
    const { x0, x1, y: surface = 0, flipped } = beds[i];
    if (x0 >= x + HALF_CUBE) return false;
    const near = flipped ? surface - y - CUBE : y - surface;
    const isLevel = near < BED_HEIGHT * SPIKE_HITBOX_SCALE && near + CUBE > 0;
    if (isLevel && x - HALF_CUBE < x1 - BED_INSET && x + HALF_CUBE > x0 + BED_INSET) return true;
  }
  return false;
}

function hitsSpike(x: number, y: number, spike: Spike): boolean {
  const hit = spikeHitbox(spike);
  const surface = spike.y ?? 0;
  const near = spike.flipped ? surface - y - CUBE : y - surface;
  if (near >= hit.apexY || near + CUBE <= hit.baseY) return false;
  // The triangle narrows upwards, so its widest slice inside the cube is at the
  // cube's near side (or at the triangle's own base if the cube is lower).
  const sliceY = Math.max(near, hit.baseY);
  const sliceHalf = (hit.halfWidth * (hit.apexY - sliceY)) / (hit.apexY - hit.baseY);
  return Math.abs(x - hit.x) < HALF_CUBE + sliceHalf;
}

/** Index of the first item positioned past `x`. */
export function firstPast<T extends { x: number }>(items: readonly T[], x: number): number;
export function firstPast<T>(items: readonly T[], x: number, at: (item: T) => number): number;
export function firstPast<T>(
  items: readonly T[],
  x: number,
  at: (item: T) => number = (item) => (item as { x: number }).x,
): number {
  return lowerBound(items.length, (i) => at(items[i]) > x);
}

/** First index in [0, length] for which a monotonic predicate becomes true. */
export function lowerBound(length: number, isPast: (index: number) => boolean): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (isPast(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * How far the view moves up with the cube. Ordinary jumps stay inside a dead zone and
 * don't move it at all; climbs and drops pull it along smoothly.
 */

import type { PlayerState } from './physics.ts';

/** The player's height above the camera may vary this much before the camera follows. */
const DEAD_ZONE_LOW = 1.2;
const DEAD_ZONE_HIGH = 3.3;
/**
 * Stiffness of the critically damped spring that pulls the camera to where it should be, per
 * second. Unlike a plain ease-out it also eases in, so that no climb or drop starts with a jerk.
 */
const SPRING_RATE = 10;
/** Falls are fast, so the camera heads for where the cube will be this many seconds later. */
const FALL_LOOKAHEAD = 0.16;
/** However fast it moves, the player's height above the camera stays within these. */
const VISIBLE_LOW = -1.4;
const VISIBLE_HIGH = 6.5;

export interface Camera {
  /** Height in blocks. 0 shows the ground where it always was. */
  y: number;
  /** Blocks per second. */
  vy: number;
}

/** Moves the camera on by `dt` seconds. */
export function followCamera(
  camera: Camera,
  { mode, y, vy, gravity }: Pick<PlayerState, 'mode' | 'y' | 'vy' | 'gravity'>,
  dt: number,
): void {
  const before = camera.y;
  // A corridor fits on the screen as it is.
  let target = 0;
  if (mode === 'cube') {
    const fall = gravity > 0 ? Math.min(0, vy) : Math.max(0, vy);
    const ahead = y + fall * FALL_LOOKAHEAD;
    target = Math.max(0, Math.min(Math.max(before, ahead - DEAD_ZONE_HIGH), ahead - DEAD_ZONE_LOW));
  }
  // The exact solution of the spring, so the frame rate makes no difference to it.
  const offset = before - target;
  const pull = camera.vy + SPRING_RATE * offset;
  const decay = Math.exp(-SPRING_RATE * dt);
  const moved = target + (offset + pull * dt) * decay;
  camera.vy = (camera.vy - SPRING_RATE * pull * dt) * decay;
  camera.y = Math.max(0, mode === 'cube' ? Math.min(Math.max(moved, y - VISIBLE_HIGH), y - VISIBLE_LOW) : moved);
  // Held back or dragged along by a limit, it carries on at the speed it really had.
  if (camera.y !== moved) camera.vy = (camera.y - before) / dt;
}

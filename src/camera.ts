/**
 * How far the view moves up with the cube. Ordinary jumps stay inside a dead zone and
 * don't move it at all; climbs and drops pull it along smoothly.
 */

import type { PlayerState } from './physics.ts';

/** The player's height above the camera may vary this much before the camera follows. */
const DEAD_ZONE_LOW = 1.2;
const DEAD_ZONE_HIGH = 3.3;
/** How quickly the camera closes in on where it should be, per second. */
const FOLLOW_RATE = 6.5;
/** Falls are fast, so the camera heads for where the cube will be this many seconds later. */
const FALL_LOOKAHEAD = 0.13;
/** However fast it moves, the player's height above the camera stays within these. */
const VISIBLE_LOW = -1.4;
const VISIBLE_HIGH = 6.5;

/** The camera's height, `dt` seconds after it was at `cameraY`. 0 shows the ground where it always was. */
export function followCamera(
  cameraY: number,
  { mode, y, vy, gravity }: Pick<PlayerState, 'mode' | 'y' | 'vy' | 'gravity'>,
  dt: number,
): number {
  const share = 1 - Math.exp(-FOLLOW_RATE * dt);
  // A corridor fits on the screen as it is.
  if (mode !== 'cube') return cameraY * (1 - share);
  const fall = gravity > 0 ? Math.min(0, vy) : Math.max(0, vy);
  const ahead = y + fall * FALL_LOOKAHEAD;
  const target = Math.max(0, Math.min(Math.max(cameraY, ahead - DEAD_ZONE_HIGH), ahead - DEAD_ZONE_LOW));
  const moved = cameraY + (target - cameraY) * share;
  return Math.max(0, Math.min(Math.max(moved, y - VISIBLE_HIGH), y - VISIBLE_LOW));
}

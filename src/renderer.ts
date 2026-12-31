/**
 * Draws the game to a 2D canvas. Reads game state and never changes it; the only
 * state kept here is decoration (particles and the trail).
 *
 * Neon is faked by stroking shapes several times, wide and faint to thin and
 * bright, with additive blending. Work is ordered by layer, so the brush changes
 * once per layer rather than once per object.
 *
 * Don't merge scattered shapes into one big path to save calls: the browser then
 * rasterises a mask as large as the whole path, for every stroke. Separate rects
 * and small paths are far cheaper (measured at 1080p: 0.6 ms per frame, not 7).
 */

import { energyAt } from './audioAnalyzer.ts';
import type { AudioAnalysis } from './audioAnalyzer.ts';
import { BlockTiles, TILE_CELLS } from './blockArt.ts';
import { patternAt, planDecor } from './decor.ts';
import type { Decor, Direction } from './decor.ts';
import { HIT_STOP, RESTART_DELAY } from './gameEngine.ts';
import type { GameView, Landing } from './gameEngine.ts';
import type { Level, Portal } from './levelGenerator.ts';
import type { SpeedMultiplier } from './levelParts.ts';
import { lookAt } from './palette.ts';
import type { BlockPattern, Look, Motif } from './palette.ts';
import { ParticlePool } from './particles.ts';
import { hash01 } from './phrases.ts';
import {
  BED_HEIGHT,
  CEILING,
  MAX_BED_LENGTH,
  MAX_SAW_RADIUS,
  SCROLL_SPEED,
  SPIKE_HEIGHT,
  SPIKE_WIDTH,
  firstPast,
} from './physics.ts';
import type { Block, Gravity, Mode, OrbKind, Spike, TunnelPoint } from './physics.ts';
import { positionAt, speedAt } from './timeline.ts';

/** Blocks that must fit on screen: enough height for a full stack plus a jump. */
const VIEW_HEIGHT = 11.5;
const MIN_VIEW_WIDTH = 15;
/** Cube position from the left, as a fraction of the screen. */
const CUBE_SCREEN_X = 0.28;
/** Low enough that a corridor's ceiling clears the progress bar. */
const GROUND_SCREEN_Y = 0.77;
/** Blocks drawn past every screen edge, so shake and glow never show a gap. */
const MARGIN = 1.5;

const CUBE_COLOR = '#ffd23f';
const CUBE_DETAIL = '#14213d';
const FONT = '"Arial Black", "Segoe UI Black", system-ui, sans-serif';

/** The grid scrolls at this fraction of the player's speed. */
const GRID_PARALLAX = 0.25;
/** Blocks per grid cell. */
const GRID_CELL = 2;
/** How much a full-strength bass hit enlarges the view: barely enough to feel. */
const CAMERA_PULSE = 0.0045;
/**
 * Share of the bass pulse that reaches the background, ground and other large areas. They must
 * never flash or compete with what the player has to react to.
 */
const BACKGROUND_PULSE = 0.2;

/** Neon halo, widest first: extra stroke width in blocks, and opacity. They add up towards the core. */
const GLOW_LAYERS = [
  [0.56, 0.045],
  [0.4, 0.06],
  [0.26, 0.09],
  [0.14, 0.15],
  [0.06, 0.25],
] as const;

/** Thickness in blocks, and opacity, of each pass over the background grid. */
const GRID_LAYERS = [
  [0.13, 0.05],
  [0.022, 0.24],
] as const;

/** Pads and orbs keep their colours whatever the palette does, so they always read the same. */
const LAUNCH_HUES: Record<OrbKind, number> = { yellow: 48, pink: 322, blue: 208 };
/** Gravity portals: yellow turns the cube upside down, blue back. */
const GRAVITY_HUES: Record<Gravity, number> = { [-1]: 50, 1: 212 };
const ORB_RADIUS = 0.42;
/** Seconds that the ring thrown off by an orb, pad or portal takes to fade. */
const PULSE_SECONDS = 0.4;

const MODE_HUES: Record<Mode, number> = { cube: 130, ship: 318, wave: 190, ball: 350 };
/** One chevron at normal speed, two at 1.5x, three at 2x. */
const SPEED_SIGNS: Record<SpeedMultiplier, { hue: number; chevrons: number }> = {
  1: { hue: 212, chevrons: 1 },
  1.5: { hue: 135, chevrons: 2 },
  2: { hue: 345, chevrons: 3 },
};
const PORTAL_HALF_WIDTH = 0.75;

/** Distant shapes and dust scroll at these fractions of the player's speed. */
const MOTIF_PARALLAX = 0.12;
const MOTIF_SPACING = 7.5;
const MOTE_PARALLAX = 0.4;
const MOTE_COUNT = 24;
/** Blocks from the top of a pit to its bottom, and size of the spikes that line it. */
const PIT_FLOOR = 2.3;
const PIT_SPIKE = 0.62;
/** How far below the ground's surface a pit still lets the background through. */
const PIT_FADE = 0.6;
/** Blocks between the columns that hold up a wide deck, and half their width. */
const SUPPORT_SPACING = 4.5;
const SUPPORT_HALF = 0.3;
/** Decks up to this wide stand on a single, thicker column. */
const PILLAR_WIDTH = 5;
/** Blocks per second at which light travels down columns and conduits. */
const FLOW_SPEED = 5;

const CHECKPOINT_HUE = 135;
/** Half a checkpoint diamond's height, in blocks. */
const CHECKPOINT_SIZE = 0.42;

/** Blocks between the tips of a spike bed. */
const BED_TOOTH = 0.5;
/** The ball is a gear with this many teeth; `BALL_CORE` is how far out the gaps between them reach. */
const BALL_TEETH = 8;
const BALL_CORE = 0.38;
/** Rings that show the way through a slalom, and the gold they are drawn in. */
const RING_HALF_HEIGHT = 1.25;
const RING_HUE = 48;

const SAW_TEETH = 12;
/** Radians per second of song. */
const SAW_SPIN = 5;

const TRAIL_SECONDS = 0.4;
const TRAIL_POINTS = 64;
const TRAIL_INTERVAL = TRAIL_SECONDS / (TRAIL_POINTS - 4);

const LANDING_SECONDS = 0.16;
const SQUASH = 0.2;
const LANDING_SPARKS = 8;
const SPARKS_PER_SECOND = 55;

const SHAKE_SECONDS = 0.28;
/** Largest shake offset, in blocks. */
const SHAKE_SIZE = 0.07;
/** The cube breaks into this many pieces per side. */
const CHUNKS_PER_SIDE = 5;
const EXPLOSION_SPARKS = 14;
/** Everything has burnt out by the time the next attempt starts. */
const EXPLOSION_LIFE = RESTART_DELAY - HIT_STOP;

interface TrailPoint {
  time: number;
  x: number;
  y: number;
}

export class Renderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  /** Low detail: only a plain backdrop and what matters for play. */
  private reducedMotion = false;
  private readonly particles = new ParticlePool(160);

  private readonly tiles: BlockTiles;

  private analysis: AudioAnalysis | null = null;
  /** Decoration of the level drawn last. */
  private decor: Decor | null = null;
  private decoratedLevel: Level | null = null;

  /** Ring buffer; `trailEnd` is the total number of points ever written. */
  private readonly trail: TrailPoint[] = Array.from({ length: TRAIL_POINTS }, () => ({
    time: 0,
    x: 0,
    y: 0,
  }));
  private trailStart = 0;
  private trailEnd = 0;

  private lastSongTime = 0;
  private lastAttempt = 0;
  private lastLanding: Landing | null = null;
  private sparksDue = 0;
  private exploded = false;

  private width = 0;
  private height = 0;
  /** CSS pixels per block. */
  private unit = 1;
  /** Screen y of the ground while the camera is all the way down, and where it is now. */
  private baseY = 0;
  private groundY = 0;
  /** Seconds that this page has been drawing, for movement that has nothing to do with the song. */
  private age = 0;
  /** World x under the cube's fixed screen position. */
  private cameraX = 0;
  /** World x of the screen's edges, plus the margin. Nothing outside is drawn. */
  private leftEdge = 0;
  private rightEdge = 0;
  /** Blocks per second. */
  private speed = SCROLL_SPEED;
  /** Outline width in pixels. */
  private line = 1;
  /** Colours and bass pulse of the current frame; the background gets a weaker pulse. */
  private look: Look = lookAt([], 0);
  private hue = 0;
  private hazardHue = 0;
  private energy = 0;
  private pulse = 0;
  private backPulse = 0;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not available in this browser.');
    this.canvas = canvas;
    this.ctx = ctx;
    this.tiles = new BlockTiles(ctx);
  }

  setTrack(analysis: AudioAnalysis): void {
    this.analysis = analysis;
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
  }

  /**
   * Draws one frame; pass null to draw the empty stage behind the menu.
   * `bass` is the live bass pulse (0..1) and `dt` the seconds since the last frame.
   */
  render(view: GameView | null, bass: number, dt: number): void {
    this.fitToWindow();

    const songTime = view?.songTime ?? 0;
    this.look = lookAt(view?.level.sections ?? [], songTime);
    this.age += dt;
    this.cameraX = view?.x ?? 0;
    this.groundY = this.baseY + (view?.cameraY ?? 0) * this.unit;
    this.leftEdge = this.cameraX - (this.width * CUBE_SCREEN_X) / this.unit - MARGIN;
    this.rightEdge = this.cameraX + (this.width * (1 - CUBE_SCREEN_X)) / this.unit + MARGIN;
    this.speed = view ? speedAt(view.level.timeline, songTime) : SCROLL_SPEED;
    this.line = Math.max(2, this.unit * 0.05);
    this.hue = this.look.main;
    this.hazardHue = this.look.hazard;
    this.energy = this.reducedMotion ? 0 : this.smoothEnergy(songTime);
    this.pulse = this.reducedMotion ? 0 : bass;
    this.backPulse = this.pulse * BACKGROUND_PULSE;
    this.updateEffects(view, dt);

    const { ctx } = this;
    ctx.save();
    this.moveCamera(view);
    this.drawBackdrop(view);
    if (view) {
      const decor = this.decorOf(view.level);
      if (!this.reducedMotion) this.drawHangings(decor);
      this.drawAttempt(view);
      this.drawPits(view);
      if (!this.reducedMotion) this.drawArrows(decor);
      this.drawPortals(view, 'behind');
      if (!this.reducedMotion) this.drawRings(view, decor, 'behind');
      this.drawBlocks(view, decor);
      this.drawRoofs(view, decor);
      this.drawBeds(view);
      this.drawSpikes(view);
      this.drawPillars(view, decor);
      for (const tunnel of view.level.tunnels) this.drawTunnel(tunnel, patternAt(decor, tunnel[0].x));
      this.drawDiamonds(view, decor);
      this.drawSaws(view);
      this.drawCeilings(view);
    }
    this.drawGround(view);
    if (view) {
      this.drawPads(view);
      this.drawOrbs(view);
      this.drawCheckpoints(view);
      if (view.mode !== 'wave') this.drawTrail(view);
      this.drawZigzag(view);
      this.drawLanding(view);
      this.drawPulses(view);
      if (isBroken(view)) this.drawShockwave(view);
      else if (view.mode === 'ship') this.drawShip(view);
      else if (view.mode === 'wave') this.drawWave(view);
      else if (view.mode === 'ball') this.drawBall(view);
      else this.drawCube(view);
      if (!this.reducedMotion) this.drawRings(view, this.decorOf(view.level), 'in front');
      this.drawPortals(view, 'in front');
      this.drawParticles();
    }
    ctx.restore();

    if (view) this.drawProgress(view);
  }

  private fitToWindow(): void {
    const { canvas, ctx } = this;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    this.width = canvas.clientWidth;
    this.height = canvas.clientHeight;
    const pixelWidth = Math.round(this.width * ratio);
    const pixelHeight = Math.round(this.height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.unit = Math.min(this.height / VIEW_HEIGHT, this.width / MIN_VIEW_WIDTH);
    this.baseY = Math.round(this.height * GROUND_SCREEN_Y);
    this.tiles.setCellSize(this.unit * ratio);
  }

  private decorOf(level: Level): Decor {
    if (!this.decor || level !== this.decoratedLevel) {
      this.decor = planDecor(level);
      this.decoratedLevel = level;
    }
    return this.decor;
  }

  private screenX(x: number): number {
    return this.width * CUBE_SCREEN_X + (x - this.cameraX) * this.unit;
  }

  private screenY(y: number): number {
    return this.groundY - y * this.unit;
  }

  /** Section energy, blended between section centres so brightness doesn't jump. */
  private smoothEnergy(time: number): number {
    const sections = this.analysis?.sections;
    if (!sections?.length) return 0;
    const span = sections[0].end - sections[0].start;
    const at = time / span - 0.5;
    const blend = at - Math.floor(at);
    const from = energyAt(sections, (Math.floor(at) + 0.5) * span);
    const to = energyAt(sections, (Math.floor(at) + 1.5) * span);
    return from + (to - from) * blend;
  }

  // Effects -----------------------------------------------------------------

  private updateEffects(view: GameView | null, dt: number): void {
    // Song time runs backwards when a level starts over. Dying right after a
    // checkpoint may not turn it back at all, but does begin a new attempt.
    if (!view || view.songTime < this.lastSongTime || view.attempt !== this.lastAttempt) {
      this.trailStart = this.trailEnd;
      this.particles.clear();
      this.lastLanding = null;
      this.exploded = false;
    }
    this.lastSongTime = view?.songTime ?? 0;
    this.lastAttempt = view?.attempt ?? 0;
    if (!view || (view.status === 'dead' && !isBroken(view))) return; // Hit-stop freezes everything.

    this.particles.update(dt);
    if (view.status === 'running') {
      if (view.mode !== 'wave') this.recordTrail(view);
      this.emitSparks(view, dt);
    } else if (view.status === 'dead' && !this.exploded) {
      this.exploded = true;
      this.explode(view);
    }
  }

  private recordTrail(view: GameView): void {
    const newest = this.trail[(this.trailEnd + TRAIL_POINTS - 1) % TRAIL_POINTS];
    if (this.trailEnd > this.trailStart && view.songTime - newest.time < TRAIL_INTERVAL) return;
    const point = this.trail[this.trailEnd++ % TRAIL_POINTS];
    point.time = view.songTime;
    point.x = view.x;
    point.y = view.y;
    this.trailStart = Math.max(this.trailStart, this.trailEnd - TRAIL_POINTS);
  }

  private emitSparks(view: GameView, dt: number): void {
    const color = `hsl(${this.hue} 100% 80%)`;
    if (view.landing && view.landing !== this.lastLanding) {
      const { x, y, gravity } = view.landing;
      for (let i = 0; i < LANDING_SPARKS; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        this.spawnSpark(x + side * 0.45, y, gravity, this.speed * 0.5 + side * random(2, 6), color);
      }
    }
    this.lastLanding = view.landing;

    const thrusting = view.mode === 'ship' && view.held;
    if (!view.grounded && !thrusting) return;
    this.sparksDue += SPARKS_PER_SECOND * dt;
    for (; this.sparksDue >= 1; this.sparksDue--) {
      if (thrusting) {
        // Out of the back of the ship, falling behind it.
        const vx = this.speed * random(0.2, 0.6);
        this.particles.spawn(
          view.x - 0.6, view.y + 0.4 + random(-0.12, 0.12), vx, random(-5, 1),
          random(0.07, 0.15), 0, random(0.2, 0.4), `hsl(${random(20, 50)} 100% 65%)`,
        );
      } else this.spawnSpark(view.x - random(0.3, 0.5), feetOf(view), view.gravity, random(-1, 5), color);
    }
  }

  private spawnSpark(x: number, y: number, gravity: Gravity, vx: number, color: string): void {
    this.particles.spawn(x, y + 0.04 * gravity, vx, random(1.5, 5) * gravity, random(0.05, 0.1), 0, random(0.15, 0.35), color);
  }

  /** Breaks the cube into a grid of squares flying outwards, plus a few loose sparks. */
  private explode(view: GameView): void {
    const centerY = view.y + 0.5;
    const glow = `hsl(${this.hue} 100% 70%)`;
    for (let i = 0; i < CHUNKS_PER_SIDE ** 2; i++) {
      const dx = ((i % CHUNKS_PER_SIDE) + 0.5) / CHUNKS_PER_SIDE - 0.5;
      const dy = (Math.floor(i / CHUNKS_PER_SIDE) + 0.5) / CHUNKS_PER_SIDE - 0.5;
      const angle = Math.atan2(dy, dx) + random(-0.5, 0.5);
      const speed = random(4, 13);
      this.particles.spawn(
        view.x + dx,
        centerY + dy,
        Math.cos(angle) * speed,
        Math.sin(angle) * speed + 3,
        random(0.16, 0.34),
        random(-14, 14),
        EXPLOSION_LIFE * random(0.65, 1),
        i % 3 === 0 ? glow : CUBE_COLOR,
      );
    }
    for (let i = 0; i < EXPLOSION_SPARKS; i++) {
      const angle = random(0, Math.PI * 2);
      const speed = random(9, 18);
      this.particles.spawn(
        view.x,
        centerY,
        Math.cos(angle) * speed,
        Math.sin(angle) * speed,
        random(0.06, 0.12),
        0,
        EXPLOSION_LIFE * random(0.4, 0.8),
        '#fff',
      );
    }
  }

  /** Bass zoom around the cube's feet, and shake once the hit-stop lets go. */
  private moveCamera(view: GameView | null): void {
    const { ctx, unit, baseY } = this;
    const pivotX = this.width * CUBE_SCREEN_X;
    const zoom = 1 + CAMERA_PULSE * this.pulse;
    let shakeX = 0;
    let shakeY = 0;
    if (view && isBroken(view) && !this.reducedMotion) {
      const t = view.sinceDeath - HIT_STOP;
      const size = SHAKE_SIZE * unit * Math.max(0, 1 - t / SHAKE_SECONDS) ** 2;
      shakeX = Math.cos(t * 60) * size;
      shakeY = Math.sin(t * 77 + 1) * size;
    }
    ctx.translate(pivotX + shakeX, baseY + shakeY);
    ctx.scale(zoom, zoom);
    ctx.translate(-pivotX, -baseY);
  }

  // World -------------------------------------------------------------------

  /**
   * Draws a soft halo by calling `stroke` once per layer, with the brush set up.
   * Fill the shapes afterwards to keep their insides clean.
   */
  private drawGlow(hue: number, strength: number, stroke: () => void): void {
    const { ctx, unit } = this;
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `hsl(${hue} 100% 55%)`;
    for (const [width, alpha] of GLOW_LAYERS) {
      ctx.globalAlpha = Math.min(1, alpha * strength);
      ctx.lineWidth = width * unit;
      stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * Strokes one straight line between world positions. A zigzag of separate lines
   * is far cheaper than one long path, and with square caps its right-angled
   * corners still come out sharp.
   */
  private strokeLine(x0: number, y0: number, x1: number, y1: number): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(this.screenX(x0), this.screenY(y0));
    ctx.lineTo(this.screenX(x1), this.screenY(y1));
    ctx.stroke();
  }

  private drawBackdrop(view: GameView | null): void {
    const { ctx, width, height, unit, hue, backPulse, energy } = this;
    const margin = MARGIN * unit;
    // The distance also moves less when the camera climbs.
    const horizon = this.baseY + (this.groundY - this.baseY) * GRID_PARALLAX;
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, `hsl(${hue} 45% 3%)`);
    sky.addColorStop(1, `hsl(${hue} 45% ${7 + 2 * energy + 3 * backPulse}%)`);
    // Everything further down is behind the ground, or in the dark of a pit.
    const bottom = Math.min(height + margin, this.groundY + PIT_FADE * unit);
    ctx.fillStyle = sky;
    ctx.fillRect(-margin, -margin, width + 2 * margin, bottom + margin);
    if (this.reducedMotion) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const cell = GRID_CELL * unit;
    const scroll = this.cameraX * unit * GRID_PARALLAX;
    const firstColumn = Math.floor((scroll - margin) / cell);
    const lastColumn = Math.ceil((scroll + width + margin) / cell);
    // Down to the ground, which is lower than the horizon while the camera is up.
    const firstRow = -Math.ceil((Math.min(height, this.groundY) - horizon) / cell);
    const lastRow = Math.ceil((horizon + margin) / cell);

    // A scattering of lit tiles. Chosen by position, so they scroll with the grid.
    ctx.fillStyle = `hsl(${hue} 50% 50%)`;
    ctx.globalAlpha = 0.02 + 0.015 * energy + 0.05 * backPulse;
    for (let column = firstColumn; column < lastColumn; column++) {
      for (let row = firstRow; row < lastRow; row++) {
        if (!isLitTile(column, row)) continue;
        ctx.fillRect(column * cell - scroll, horizon - (row + 1) * cell, cell, cell);
      }
    }

    const brightness = 0.35 + 0.15 * energy + 0.5 * backPulse;
    ctx.fillStyle = `hsl(${hue} 55% 55%)`;
    for (const [thickness, alpha] of GRID_LAYERS) {
      const line = Math.max(1, thickness * unit);
      ctx.globalAlpha = alpha * brightness;
      for (let column = firstColumn; column <= lastColumn; column++) {
        ctx.fillRect(column * cell - scroll - line / 2, -margin, line, bottom + margin);
      }
      for (let row = firstRow; row <= lastRow; row++) {
        ctx.fillRect(-margin, horizon - row * cell - line / 2, width + 2 * margin, line);
      }
    }
    ctx.restore();

    const { look } = this;
    if (look.blend < 1) this.drawMotif(look.previous.motif, 1 - look.blend, horizon);
    this.drawMotif(look.biome.motif, look.blend, horizon);
    this.drawMotes(view);
  }

  /** Large, very faint shapes far away that turn slowly. */
  private drawMotif(motif: Motif, strength: number, horizon: number): void {
    const { ctx, width, unit, hue, backPulse, energy } = this;
    const spacing = MOTIF_SPACING * unit;
    const scroll = this.cameraX * unit * MOTIF_PARALLAX;
    const last = Math.ceil((scroll + width) / spacing) + 1;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = `hsl(${hue} 50% 60%)`;
    for (let i = Math.floor(scroll / spacing) - 1; i <= last; i++) {
      const size = unit * (1 + 1.5 * hash01(i, 1));
      ctx.save();
      ctx.translate((i + 0.7 * hash01(i, 2)) * spacing - scroll, horizon - unit * (2.2 + 5 * hash01(i, 3)));
      // Chevrons point up, towards the drop; the others turn.
      if (motif !== 'chevrons') ctx.rotate(this.age * 0.12 * (i % 2 === 0 ? 1 : -1) + i);
      for (const [line, alpha] of [[0.3, 0.02], [0.07, 0.07]]) {
        ctx.lineWidth = line * unit;
        ctx.globalAlpha = strength * alpha * (0.6 + 0.4 * energy + backPulse);
        strokeMotif(ctx, motif, size);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Floating specks of light, nearer than the grid. */
  private drawMotes(view: GameView | null): void {
    const { ctx, width, height, unit, hue, backPulse, energy } = this;
    const span = width + 2 * unit;
    const lift = ((view?.cameraY ?? 0) * unit * MOTE_PARALLAX) % height;
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `hsl(${hue} 50% 70%)`;
    for (let i = 0; i < MOTE_COUNT; i++) {
      const depth = 0.4 + 0.6 * hash01(i, 11);
      const x = hash01(i, 12) * span - this.cameraX * unit * MOTE_PARALLAX * depth;
      const y = hash01(i, 13) * height + lift * depth - this.age * unit * 0.25 * depth;
      const twinkle = 0.5 + 0.5 * Math.sin(this.age * (0.8 + hash01(i, 14)) + i);
      const size = unit * 0.075 * depth;
      const left = wrap(x, span) - unit;
      const top = wrap(y, height);
      ctx.globalAlpha = (0.1 + 0.1 * energy + 0.3 * backPulse) * twinkle * depth;
      ctx.fillRect(left - size / 2, top - size / 2, size, size);
      ctx.globalAlpha *= 0.22;
      ctx.fillRect(left - size * 1.5, top - size * 1.5, size * 3, size * 3);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Chains with a lamp at the end, and conduits with light running through them. */
  private drawHangings({ hangings }: Decor): void {
    const { ctx, unit, hue, backPulse } = this;
    const top = -MARGIN * unit;
    const flow = -((this.age * FLOW_SPEED * unit) % (2.4 * unit));
    ctx.strokeStyle = `hsl(${hue} 30% 35%)`;
    for (let i = firstPast(hangings, this.leftEdge); i < hangings.length && hangings[i].x <= this.rightEdge; i++) {
      const { kind } = hangings[i];
      const x = this.screenX(hangings[i].x);
      const y = this.screenY(hangings[i].y);
      if (y <= top) continue;
      const stroke = (width: number, alpha: number, dash: number[], offset = 0) => {
        ctx.lineWidth = width * unit;
        ctx.globalAlpha = alpha;
        ctx.setLineDash(dash.map((length) => length * unit));
        // Measured from the lower end, so that links don't slide when the camera moves.
        ctx.lineDashOffset = offset;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, top);
        ctx.stroke();
      };
      if (kind === 'chain') {
        stroke(0.16, 0.25, [0.2, 0.14]);
        stroke(0.05, 0.3, []);
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.25 + 0.3 * backPulse;
        ctx.fillStyle = `hsl(${hue} 50% 65%)`;
        ctx.fillRect(x - unit * 0.12, y, unit * 0.24, unit * 0.24);
        ctx.globalAlpha = 0.05 + 0.1 * backPulse;
        ctx.fillRect(x - unit * 0.3, y - unit * 0.18, unit * 0.6, unit * 0.6);
      } else {
        stroke(0.26, 0.18, []);
        stroke(0.08, 0.2 + 0.3 * backPulse, [0.7, 1.7], -flow);
      }
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    ctx.globalAlpha = 1;
  }

  /** Arrows that point where to go next, lighting up one after another. */
  private drawArrows({ arrows }: Decor): void {
    const { ctx, unit, hue } = this;
    const turns: Record<Direction, number> = { on: 0, up: -Math.PI / 2, down: Math.PI / 2 };
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `hsl(${hue} 60% 65%)`;
    ctx.lineJoin = 'miter';
    for (let i = firstPast(arrows, this.leftEdge); i < arrows.length && arrows[i].x <= this.rightEdge; i++) {
      ctx.save();
      ctx.translate(this.screenX(arrows[i].x), this.screenY(arrows[i].y));
      ctx.rotate(turns[arrows[i].direction]);
      for (let k = 0; k < 3; k++) {
        const lit = wrap(this.age * 2.2 - k / 3, 1);
        const x = (k - 1) * 0.42 * unit;
        ctx.beginPath();
        ctx.moveTo(x - 0.16 * unit, -0.4 * unit);
        ctx.lineTo(x + 0.16 * unit, 0);
        ctx.lineTo(x - 0.16 * unit, 0.4 * unit);
        for (const [width, alpha] of [[0.3, 0.05], [0.1, 0.3]]) {
          ctx.lineWidth = width * unit;
          ctx.globalAlpha = alpha * (0.45 + 0.75 * (1 - lit));
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Calls `paint` with the screen x of both ends of every stretch of ground in view. */
  private eachGround(view: GameView | null, paint: (left: number, width: number) => void): void {
    const pits = view?.level.pits ?? [];
    let from = this.leftEdge;
    for (let i = firstPast(pits, from, (pit) => pit.x1); i < pits.length && pits[i].x0 < this.rightEdge; i++) {
      if (pits[i].x0 > from) paint(this.screenX(from), (pits[i].x0 - from) * this.unit);
      from = pits[i].x1;
    }
    if (from < this.rightEdge) paint(this.screenX(from), (this.rightEdge - from) * this.unit);
  }

  /** The dark inside of every pit, with spikes along the bottom that nobody lives to touch. */
  private drawPits(view: GameView): void {
    const { ctx, unit, groundY, height, hue, hazardHue, backPulse } = this;
    const { pits } = view.level;
    const margin = MARGIN * unit;
    if (groundY > height + margin) return;
    const bottom = groundY + PIT_FLOOR * unit;
    const top = groundY - PIT_FADE * unit;
    for (let i = firstPast(pits, this.leftEdge, (pit) => pit.x1); i < pits.length; i++) {
      const x0 = Math.max(this.leftEdge, pits[i].x0);
      const x1 = Math.min(this.rightEdge, pits[i].x1);
      if (x0 >= this.rightEdge) return;
      const left = this.screenX(x0);
      const width = (x1 - x0) * unit;
      const depth = ctx.createLinearGradient(0, top, 0, bottom);
      depth.addColorStop(0, `hsl(${hue} 80% 3% / 0)`);
      depth.addColorStop((2 * PIT_FADE) / (PIT_FLOOR + PIT_FADE), `hsl(${hue} 80% 3%)`);
      depth.addColorStop(1, `hsl(${hazardHue} 90% ${13 + 9 * backPulse}%)`);
      ctx.fillStyle = depth;
      ctx.fillRect(left, top, width, bottom - top);
      ctx.fillStyle = `hsl(${hazardHue} 80% 5%)`;
      ctx.fillRect(left, bottom, width, Math.max(0, height - bottom + margin));

      // One low strip, so drawing it as a single path stays cheap.
      const count = Math.max(1, Math.round((pits[i].x1 - pits[i].x0) / PIT_SPIKE));
      const size = (pits[i].x1 - pits[i].x0) / count;
      const first = Math.max(0, Math.floor((x0 - pits[i].x0) / size));
      const last = Math.min(count, Math.ceil((x1 - pits[i].x0) / size));
      ctx.beginPath();
      ctx.moveTo(this.screenX(pits[i].x0 + first * size), bottom);
      for (let k = first; k < last; k++) {
        const x = this.screenX(pits[i].x0 + k * size);
        const tip = PIT_SPIKE * unit * (k % 3 === 1 ? 1.5 : 1);
        ctx.lineTo(x + (size * unit) / 2, bottom - tip);
        ctx.lineTo(x + size * unit, bottom);
      }
      ctx.fillStyle = '#05060a';
      ctx.fill();
      ctx.strokeStyle = `hsl(${hazardHue} 100% 65% / ${0.65 + 0.35 * backPulse})`;
      ctx.lineWidth = Math.max(1, unit * 0.04);
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }

  private drawGround(view: GameView | null): void {
    const { ctx, height, groundY, unit, hue, backPulse } = this;
    const margin = MARGIN * unit;
    if (groundY > height + margin) return;
    const depth = Math.max(0, height - groundY + margin);
    const soil = ctx.createLinearGradient(0, groundY, 0, groundY + 2.6 * unit);
    soil.addColorStop(0, `hsl(${hue} 80% ${9 + 7 * backPulse}%)`);
    soil.addColorStop(1, `hsl(${hue} 80% 3%)`);
    const seamColor = `hsl(${hue} 100% 65% / ${0.1 + 0.2 * backPulse})`;
    const seam = Math.max(1, unit * 0.025);
    const spacing = 2;
    const reach = unit * (0.5 + 0.7 * backPulse);
    const glow = ctx.createLinearGradient(0, groundY - reach, 0, groundY + reach);
    glow.addColorStop(0, `hsl(${hue} 100% 55% / 0)`);
    glow.addColorStop(0.5, `hsl(${hue} 100% 55% / ${0.24 + 0.28 * backPulse})`);
    glow.addColorStop(1, `hsl(${hue} 100% 55% / 0)`);
    const line = Math.max(2, unit * 0.045);

    this.eachGround(view, (left, width) => {
      ctx.fillStyle = soil;
      ctx.fillRect(left, groundY, width, depth);
      ctx.fillStyle = seamColor;
      const step = spacing * unit;
      const origin = this.screenX(0);
      for (let x = origin + Math.ceil((left - origin) / step) * step; x < left + width; x += step) {
        ctx.fillRect(x - seam / 2, groundY, seam, depth);
      }
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = glow;
      ctx.fillRect(left, groundY - reach, width, reach * 2);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = `hsl(${hue} 100% 92%)`;
      ctx.fillRect(left, groundY - line / 2, width, line);
      // The edges of pits, where the ground just ends.
      ctx.fillRect(left, groundY, line, depth);
      ctx.fillRect(left + width - line, groundY, line, depth);
    });
  }

  /**
   * Fills a box, given in blocks, with the faces of blocks. They are stretched a little
   * so that a whole number fits, because the beat decides how long a deck is.
   */
  private fillFaces(x0: number, x1: number, bottom: number, top: number, pattern: BlockPattern): void {
    const { ctx, unit, tiles } = this;
    const { cellSize } = tiles;
    const cells = Math.max(1, Math.round(x1 - x0));
    const cell = (x1 - x0) / cells;
    // Whole tiles that are off the screen are left out.
    const first = Math.max(0, Math.floor((this.leftEdge - x0) / cell / TILE_CELLS) * TILE_CELLS);
    const last = Math.min(cells, Math.ceil((this.rightEdge - x0) / cell));
    if (first >= last) return;
    ctx.save();
    ctx.translate(this.screenX(x0 + first * cell), this.screenY(top));
    ctx.scale((cell * unit) / cellSize, unit / cellSize);
    // The tiles are as good as life-size, and smoothing makes large fills three times as slow.
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = tiles.get(pattern, this.hue);
    ctx.fillRect(0, 0, (last - first) * cellSize, (top - bottom) * cellSize);
    ctx.restore();
  }

  private drawBlocks(view: GameView, decor: Decor): void {
    const { ctx, unit, groundY, hue, line, pulse } = this;
    const { blocks } = view.level;
    const first = firstPast(blocks, this.leftEdge, (block) => block.x1);
    let last = first;
    while (last < blocks.length && blocks[last].x0 <= this.rightEdge) last++;
    if (last === first) return;

    this.drawSupports(blocks, first, last);

    // The outlines of solid ones run on below the surface, where the ground is painted over them.
    const strokeBlocks = () => {
      for (let i = first; i < last; i++) {
        const { x0, x1, top, bottom = -1 } = blocks[i];
        ctx.strokeRect(
          this.screenX(x0) + line / 2, this.screenY(top) + line / 2,
          (x1 - x0) * unit - line, (top - bottom) * unit - line,
        );
      }
    };
    ctx.lineJoin = 'miter';
    this.drawGlow(hue, 1 + 0.8 * pulse, strokeBlocks);
    for (let i = first; i < last; i++) {
      const { x0, x1, top, bottom = 0 } = blocks[i];
      this.fillFaces(x0, x1, bottom, top, patternAt(decor, x0));
    }
    // Tall ones fade into the dark towards the ground.
    const shade = ctx.createLinearGradient(0, this.screenY(3), 0, groundY);
    shade.addColorStop(0, `hsl(${hue} 90% 3% / 0)`);
    shade.addColorStop(1, `hsl(${hue} 90% 3% / 0.75)`);
    ctx.fillStyle = shade;
    for (let i = first; i < last; i++) {
      const { x0, x1, top, bottom } = blocks[i];
      if (bottom === undefined) ctx.fillRect(this.screenX(x0), this.screenY(top), (x1 - x0) * unit, top * unit);
    }

    ctx.strokeStyle = `hsl(${hue} 100% 80% / 0.8)`;
    ctx.lineWidth = line * 0.8;
    strokeBlocks();
    for (let i = first; i < last; i++) this.drawRunway(blocks[i].x0, blocks[i].x1, blocks[i].top, 1);
  }

  /** A bright line along the edge that the cube runs on, with light spilling from it onto the blocks. */
  private drawRunway(x0: number, x1: number, y: number, gravity: Gravity): void {
    const { ctx, unit, hue, pulse } = this;
    const left = this.screenX(x0);
    const width = (x1 - x0) * unit;
    const edge = this.screenY(y);
    for (const [thickness, alpha] of [[0.34, 0.1], [0.2, 0.18], [0.09, 1]]) {
      const height = thickness * unit;
      ctx.fillStyle = `hsl(${hue} 100% ${alpha === 1 ? 93 : 65}% / ${Math.min(1, alpha * (1 + 0.8 * pulse))})`;
      ctx.fillRect(left, gravity > 0 ? edge : edge - height, width, height);
    }
  }

  /** Dark columns from floating decks down into the void, with light running down inside them. */
  private drawSupports(blocks: readonly Block[], first: number, last: number): void {
    const { ctx, unit, hue, height, backPulse } = this;
    const end = Math.min(height + MARGIN * unit, this.screenY(-PIT_FLOOR));
    const each = (paint: (x: number, y: number, half: number, length: number) => void) => {
      for (let i = first; i < last; i++) {
        const { x0, x1, bottom } = blocks[i];
        if (bottom === undefined) continue;
        const y = this.screenY(bottom);
        if (y >= end) continue;
        const span = x1 - x0;
        const count = span <= PILLAR_WIDTH ? 1 : Math.round(span / SUPPORT_SPACING);
        const half = (count === 1 ? Math.min(0.75, span * 0.28) : SUPPORT_HALF) * unit;
        for (let k = 0; k < count; k++) {
          const x = x0 + ((k + 0.5) * span) / count;
          if (x > this.leftEdge && x < this.rightEdge) paint(this.screenX(x), y, half, end - y);
        }
      }
    };
    ctx.fillStyle = `hsl(${hue} 70% 7%)`;
    each((x, y, half, length) => {
      ctx.fillRect(x - half, y, half * 2, length);
      // A wider foot right under the deck.
      ctx.fillRect(x - half * 1.5, y, half * 3, unit * 0.22);
    });
    ctx.fillStyle = `hsl(${hue} 90% 40% / 0.75)`;
    const rim = Math.max(1, unit * 0.04);
    each((x, y, half, length) => {
      ctx.fillRect(x - half, y, rim, length);
      ctx.fillRect(x + half - rim, y, rim, length);
      for (let brace = y + unit; brace < y + length; brace += unit) ctx.fillRect(x - half, brace, half * 2, rim);
    });

    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `hsl(${hue} 100% 60% / ${0.12 + 0.3 * backPulse})`;
    each((x, y, half, length) => ctx.fillRect(x - half * 0.4, y, half * 0.8, length));
    ctx.fillStyle = `hsl(${hue} 80% 65% / 0.3)`;
    const spacing = 2.5 * unit;
    const flow = this.reducedMotion ? 0 : (this.age * FLOW_SPEED * unit) % spacing;
    each((x, y, half, length) => {
      for (let light = flow; light < length; light += spacing) {
        ctx.fillRect(x - half * 0.4, y + light, half * 0.8, Math.min(unit * 0.45, length - light));
      }
    });
    ctx.globalCompositeOperation = 'source-over';
  }

  /** The structures that upside-down cubes run along. */
  private drawRoofs(view: GameView, decor: Decor): void {
    const { ctx, unit, hue, line } = this;
    const { roofs } = view.level;
    const first = firstPast(roofs, this.leftEdge, (roof) => roof.x1);
    let last = first;
    while (last < roofs.length && roofs[last].x0 <= this.rightEdge) last++;
    if (last === first) return;
    const strokeRoofs = () => {
      for (let i = first; i < last; i++) {
        const { x0, x1, bottom, top } = roofs[i];
        ctx.strokeRect(
          this.screenX(x0) + line / 2, this.screenY(top) + line / 2,
          (x1 - x0) * unit - line, (top - bottom) * unit - line,
        );
      }
    };
    ctx.lineJoin = 'miter';
    this.drawGlow(hue, 1 + 0.8 * this.pulse, strokeRoofs);
    for (let i = first; i < last; i++) {
      const { x0, x1, bottom, top } = roofs[i];
      this.fillFaces(x0, x1, bottom, top, patternAt(decor, x0));
    }
    ctx.strokeStyle = `hsl(${hue} 100% 80% / 0.8)`;
    ctx.lineWidth = line * 0.8;
    strokeRoofs();
    for (let i = first; i < last; i++) this.drawRunway(roofs[i].x0, roofs[i].x1, roofs[i].bottom, -1);
  }

  private drawSpikes(view: GameView): void {
    const { ctx, unit, hazardHue, line, leftEdge, rightEdge } = this;
    const { spikes } = view.level;
    const firstSpike = firstPast(spikes, leftEdge);
    if (firstSpike === spikes.length || spikes[firstSpike].x > rightEdge) return;
    const half = (SPIKE_WIDTH / 2) * unit - line / 2;
    const tall = SPIKE_HEIGHT * unit - line;
    const eachSpike = (paint: (spike: Spike) => void) => {
      for (let i = firstSpike; i < spikes.length && spikes[i].x <= rightEdge; i++) {
        const { x, y = 0, flipped } = spikes[i];
        ctx.save();
        ctx.translate(this.screenX(x), this.screenY(y));
        if (flipped) ctx.scale(1, -1);
        ctx.beginPath();
        ctx.moveTo(-half, 0);
        ctx.lineTo(0, -tall);
        ctx.lineTo(half, 0);
        ctx.closePath();
        paint(spikes[i]);
        ctx.restore();
      }
    };
    ctx.lineJoin = 'round';
    this.drawGlow(hazardHue, 1.3 * (1 + 0.8 * this.pulse), () => eachSpike(() => ctx.stroke()));
    const body = ctx.createLinearGradient(0, -tall, 0, 0);
    body.addColorStop(0, '#05060a');
    body.addColorStop(1, `hsl(${hazardHue} 90% 30%)`);
    eachSpike(() => {
      ctx.fillStyle = body;
      ctx.fill();
      ctx.strokeStyle = `hsl(${hazardHue} 100% 88%)`;
      ctx.lineWidth = line;
      ctx.stroke();
    });
  }

  /** Rows of small spikes on the side that the ball has to stay away from. */
  private drawBeds(view: GameView): void {
    const { ctx, unit, hazardHue, line, leftEdge, rightEdge } = this;
    const { beds } = view.level;
    const tall = BED_HEIGHT * unit - line / 2;
    ctx.lineJoin = 'round';
    for (let i = firstPast(beds, leftEdge - MAX_BED_LENGTH, (bed) => bed.x0); i < beds.length; i++) {
      const { x0, x1, y = 0, flipped } = beds[i];
      if (x0 > rightEdge) break;
      if (x1 < leftEdge) continue;
      const count = Math.max(1, Math.round((x1 - x0) / BED_TOOTH));
      const tooth = ((x1 - x0) * unit) / count;
      ctx.save();
      ctx.translate(this.screenX(x0), this.screenY(y));
      if (flipped) ctx.scale(1, -1);
      // One low strip, so drawing it as a single path stays cheap.
      ctx.beginPath();
      ctx.moveTo(0, 0);
      for (let k = 0; k < count; k++) {
        ctx.lineTo((k + 0.5) * tooth, -tall);
        ctx.lineTo((k + 1) * tooth, 0);
      }
      ctx.closePath();
      this.drawGlow(hazardHue, 0.9 * (1 + 0.8 * this.pulse), () => ctx.stroke());
      const body = ctx.createLinearGradient(0, -tall, 0, 0);
      body.addColorStop(0, '#05060a');
      body.addColorStop(1, `hsl(${hazardHue} 90% 30%)`);
      ctx.fillStyle = body;
      ctx.fill();
      ctx.strokeStyle = `hsl(${hazardHue} 100% 88%)`;
      ctx.lineWidth = line * 0.8;
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Golden rings in the gaps of a slalom. Like portals, they are flown through. */
  private drawRings(view: GameView, { rings }: Decor, side: 'behind' | 'in front'): void {
    const { ctx, unit } = this;
    const from = side === 'behind' ? Math.PI / 2 : -Math.PI / 2;
    for (let i = firstPast(rings, this.leftEdge); i < rings.length && rings[i].x <= this.rightEdge; i++) {
      const x = this.screenX(rings[i].x);
      const y = this.screenY(rings[i].y);
      const isPassed = rings[i].x < view.x;
      const arch = () => {
        ctx.beginPath();
        ctx.ellipse(x, y, unit * 0.42, unit * RING_HALF_HEIGHT, 0, from, from + Math.PI);
        ctx.stroke();
      };
      ctx.lineCap = 'butt';
      this.drawGlow(RING_HUE, isPassed ? 0.4 : 0.9 + 0.8 * this.pulse, arch);
      ctx.globalAlpha = isPassed ? 0.35 : 0.9;
      ctx.strokeStyle = `hsl(${RING_HUE} 100% 70%)`;
      ctx.lineWidth = unit * 0.1;
      arch();
      ctx.globalAlpha = 1;
    }
  }

  /** Pillars of ship corridors. Where one meets the ground or ceiling, that is painted over it. */
  private drawPillars(view: GameView, decor: Decor): void {
    const { ctx, unit, hue, line } = this;
    const { pillars } = view.level;
    const first = firstPast(pillars, this.leftEdge, (pillar) => pillar.x1);
    let last = first;
    while (last < pillars.length && pillars[last].x0 <= this.rightEdge) last++;
    if (last === first) return;

    const eachPillar = (paint: (x: number, y: number, width: number, height: number) => void) => {
      for (let i = first; i < last; i++) {
        const { x0, x1, y0, y1 } = pillars[i];
        const bottom = y0 === 0 ? -0.5 : y0;
        const top = y1 === CEILING ? CEILING + 0.5 : y1;
        paint(this.screenX(x0), this.screenY(top), (x1 - x0) * unit, (top - bottom) * unit);
      }
    };
    const outline = () =>
      eachPillar((x, y, width, height) => ctx.strokeRect(x + line / 2, y + line / 2, width - line, height - line));
    ctx.lineJoin = 'miter';
    this.drawGlow(hue, 1 + 0.8 * this.pulse, outline);
    for (let i = first; i < last; i++) {
      const { x0, x1, y0, y1 } = pillars[i];
      this.fillFaces(x0, x1, y0 === 0 ? -0.5 : y0, y1 === CEILING ? CEILING + 0.5 : y1, patternAt(decor, x0));
    }
    ctx.strokeStyle = `hsl(${hue} 100% 88%)`;
    ctx.lineWidth = line;
    outline();
  }

  /** The solid masses above and below a tunnel. */
  private drawTunnel(points: readonly TunnelPoint[], pattern: BlockPattern): void {
    if (points[0].x > this.rightEdge || points[points.length - 1].x < this.leftEdge) return;
    const { ctx, hue, line } = this;
    const first = Math.max(0, firstPast(points, this.leftEdge) - 1);
    const last = Math.min(points.length - 1, firstPast(points, this.rightEdge));

    const walls = ['floor', 'ceiling'] as const;
    ctx.fillStyle = this.tiles.get(pattern, hue);
    for (const wall of walls) {
      const base = this.screenY(wall === 'floor' ? -0.5 : CEILING + 0.5);
      ctx.beginPath();
      ctx.moveTo(this.screenX(points[first].x), base);
      for (let i = first; i <= last; i++) ctx.lineTo(this.screenX(points[i].x), this.screenY(points[i][wall]));
      ctx.lineTo(this.screenX(points[last].x), base);
      ctx.save();
      // The faces stay fixed to the level, not to the screen.
      const corner = Math.floor(this.leftEdge / TILE_CELLS) * TILE_CELLS;
      ctx.translate(this.screenX(corner), this.screenY(0));
      ctx.scale(this.unit / this.tiles.cellSize, this.unit / this.tiles.cellSize);
      ctx.imageSmoothingEnabled = false;
      ctx.fill();
      ctx.restore();
    }

    const strokeWalls = () => {
      for (const wall of walls) {
        for (let i = first; i < last; i++) {
          this.strokeLine(points[i].x, points[i][wall], points[i + 1].x, points[i + 1][wall]);
        }
      }
    };
    ctx.lineCap = 'square';
    this.drawGlow(hue, 1 + 0.8 * this.pulse, strokeWalls);
    ctx.strokeStyle = `hsl(${hue} 100% 88%)`;
    ctx.lineWidth = line * 1.3;
    strokeWalls();
    ctx.lineCap = 'butt';
  }

  /** The solid diamonds in the rooms of a wave tunnel. */
  private drawDiamonds(view: GameView, decor: Decor): void {
    const { ctx, unit, hue, line, tiles } = this;
    const { diamonds } = view.level;
    for (let i = firstPast(diamonds, this.leftEdge - CEILING / 2); i < diamonds.length; i++) {
      const { x, y, r } = diamonds[i];
      if (x - r > this.rightEdge) return;
      const centerX = this.screenX(x);
      const centerY = this.screenY(y);
      const trace = (size: number) => {
        ctx.beginPath();
        ctx.moveTo(centerX, centerY - size);
        ctx.lineTo(centerX + size, centerY);
        ctx.lineTo(centerX, centerY + size);
        ctx.lineTo(centerX - size, centerY);
        ctx.closePath();
      };
      ctx.lineJoin = 'miter';
      this.drawGlow(hue, 1.2 + 0.8 * this.pulse, () => {
        trace(r * unit);
        ctx.stroke();
      });
      trace(r * unit);
      ctx.save();
      // Turned with the diamond, so the faces line up with its sides.
      ctx.translate(centerX, centerY);
      ctx.rotate(Math.PI / 4);
      ctx.scale(unit / tiles.cellSize, unit / tiles.cellSize);
      ctx.fillStyle = tiles.get(patternAt(decor, x), hue);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = `hsl(${hue} 100% 88%)`;
      ctx.lineWidth = line * 1.3;
      ctx.stroke();
      trace(r * unit * (0.35 + 0.1 * this.pulse));
      ctx.fillStyle = `hsl(${hue} 100% 75% / 0.8)`;
      ctx.fill();
    }
  }

  /** Blades turn with the song, so they stop with it too, and swell on each kick. */
  private drawSaws(view: GameView): void {
    const { ctx, unit, hazardHue, line } = this;
    const { saws } = view.level;
    for (let i = firstPast(saws, this.leftEdge - MAX_SAW_RADIUS); i < saws.length; i++) {
      const { x, y, r } = saws[i];
      if (x - r > this.rightEdge) break;
      const centerX = this.screenX(x);
      const centerY = this.screenY(y);
      const radius = r * unit * (1 + 0.06 * this.pulse);
      this.drawGlow(hazardHue, 1.3 * (1 + 0.8 * this.pulse), () => {
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius * 0.9, 0, Math.PI * 2);
        ctx.stroke();
      });

      const turn = view.songTime * SAW_SPIN * (i % 2 === 0 ? 1 : -1);
      ctx.beginPath();
      for (let tooth = 0; tooth < SAW_TEETH; tooth++) {
        const angle = turn + (tooth / SAW_TEETH) * Math.PI * 2;
        const back = angle + (0.75 / SAW_TEETH) * Math.PI * 2;
        ctx.lineTo(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius);
        ctx.lineTo(centerX + Math.cos(back) * radius * 0.78, centerY + Math.sin(back) * radius * 0.78);
      }
      ctx.closePath();
      ctx.fillStyle = `hsl(${hazardHue} 70% 10%)`;
      ctx.fill();
      ctx.lineJoin = 'round';
      ctx.lineWidth = line;
      ctx.strokeStyle = `hsl(${hazardHue} 100% 88%)`;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = `hsl(${hazardHue} 100% 65%)`;
      ctx.fill();
    }
  }

  /** The slab over every part that is a corridor, a mirror image of the ground. */
  private drawCeilings(view: GameView): void {
    const { ctx, unit, hue, backPulse } = this;
    const { parts, timeline } = view.level;
    const y = this.screenY(CEILING);
    const top = -MARGIN * unit;
    for (const part of parts) {
      if (part.mode === 'cube') continue;
      const x0 = Math.max(this.leftEdge, positionAt(timeline, part.start));
      const x1 = Math.min(this.rightEdge, positionAt(timeline, part.end));
      if (x0 >= x1) continue;
      const left = this.screenX(x0);
      const width = (x1 - x0) * unit;
      ctx.fillStyle = `hsl(${hue} 80% ${9 + 7 * backPulse}%)`;
      ctx.fillRect(left, top, width, y - top);

      ctx.globalCompositeOperation = 'lighter';
      const reach = unit * (0.5 + 0.7 * backPulse);
      const glow = ctx.createLinearGradient(0, y, 0, y + reach);
      glow.addColorStop(0, `hsl(${hue} 100% 55% / ${0.24 + 0.28 * backPulse})`);
      glow.addColorStop(1, `hsl(${hue} 100% 55% / 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(left, y, width, reach);
      ctx.globalCompositeOperation = 'source-over';
      const line = Math.max(2, unit * 0.045);
      ctx.fillStyle = `hsl(${hue} 100% 92%)`;
      ctx.fillRect(left, y - line / 2, width, line);
    }
  }

  private drawPads(view: GameView): void {
    const { ctx, unit } = this;
    const { pads } = view.level;
    for (let i = firstPast(pads, this.leftEdge); i < pads.length && pads[i].x <= this.rightEdge; i++) {
      const x = this.screenX(pads[i].x);
      const y = this.screenY(pads[i].y);
      const { kind = 'yellow' } = pads[i];
      const hue = LAUNCH_HUES[kind];
      const size = kind === 'pink' ? 0.7 : 1;
      const flash = view.launch?.kind === 'pad' && view.launch.index === i ? pulseFade(view, view.launch) : 0;
      const height = unit * (0.24 + 0.2 * flash) * size;
      const dome = () => {
        ctx.beginPath();
        ctx.ellipse(x, y, unit * 0.45, height, 0, Math.PI, Math.PI * 2);
        ctx.closePath();
      };
      this.drawGlow(hue, 1.2 + 0.8 * this.pulse + 2 * flash, () => {
        dome();
        ctx.stroke();
      });
      // A beam pointing up, which says "launch" from a distance.
      const reach = unit * (1.1 + 0.4 * this.pulse + 2.5 * flash) * size;
      const beam = ctx.createLinearGradient(0, y - reach, 0, y);
      beam.addColorStop(0, `hsl(${hue} 100% 60% / 0)`);
      beam.addColorStop(1, `hsl(${hue} 100% 60% / ${0.35 + 0.4 * flash})`);
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = beam;
      ctx.fillRect(x - unit * 0.4, y - reach, unit * 0.8, reach);
      ctx.globalCompositeOperation = 'source-over';
      dome();
      ctx.fillStyle = `hsl(${hue} 100% ${62 + 30 * flash}%)`;
      ctx.fill();
    }
  }

  private drawOrbs(view: GameView): void {
    const { ctx, unit } = this;
    const { orbs } = view.level;
    for (let i = firstPast(orbs, this.leftEdge); i < orbs.length && orbs[i].x <= this.rightEdge; i++) {
      const x = this.screenX(orbs[i].x);
      const y = this.screenY(orbs[i].y);
      const isUsed = i < view.orbsUsed;
      const { kind = 'yellow' } = orbs[i];
      const hue = LAUNCH_HUES[kind];
      const radius = unit * ORB_RADIUS * (1 + 0.12 * this.pulse) * (kind === 'pink' ? 0.85 : 1);
      const circle = (r: number) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
      };
      this.drawGlow(hue, isUsed ? 0.5 : 1.3 + 0.8 * this.pulse, () => {
        circle(radius);
        ctx.stroke();
      });
      ctx.globalAlpha = isUsed ? 0.4 : 1;
      circle(radius);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = unit * 0.07;
      ctx.stroke();
      circle(radius * 0.62);
      ctx.fillStyle = `hsl(${hue} 100% 62%)`;
      ctx.fill();
      if (kind === 'blue') {
        // Two arrowheads, up and down: this one turns the world over.
        const size = radius * 0.34;
        ctx.fillStyle = '#fff';
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(x, y + side * size * 1.5);
          ctx.lineTo(x + size, y + side * size * 0.35);
          ctx.lineTo(x - size, y + side * size * 0.35);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  /** Green diamonds where the player was. The one that is used next is the brightest. */
  private drawCheckpoints(view: GameView): void {
    const { ctx, unit } = this;
    const { checkpoints } = view;
    for (let i = firstPast(checkpoints, this.leftEdge); i < checkpoints.length; i++) {
      const { x, y } = checkpoints[i];
      if (x > this.rightEdge) return;
      const isNext = i === checkpoints.length - 1;
      const centerX = this.screenX(x);
      const centerY = this.screenY(y + 0.5);
      const diamond = (size: number) => {
        ctx.beginPath();
        ctx.moveTo(centerX, centerY - size);
        ctx.lineTo(centerX + size * 0.72, centerY);
        ctx.lineTo(centerX, centerY + size);
        ctx.lineTo(centerX - size * 0.72, centerY);
        ctx.closePath();
      };
      const size = unit * CHECKPOINT_SIZE * (isNext ? 1 + 0.12 * this.pulse : 0.8);
      ctx.lineJoin = 'miter';
      this.drawGlow(CHECKPOINT_HUE, isNext ? 1.8 + this.pulse : 0.6, () => {
        diamond(size);
        ctx.stroke();
      });
      ctx.globalAlpha = isNext ? 1 : 0.5;
      diamond(size);
      ctx.fillStyle = `hsl(${CHECKPOINT_HUE} 100% 45%)`;
      ctx.fill();
      ctx.strokeStyle = `hsl(${CHECKPOINT_HUE} 100% 90%)`;
      ctx.lineWidth = this.line;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  /** The player flies through a gate: its far side is drawn before the player, its near side after. */
  private drawPortals(view: GameView, side: 'behind' | 'in front'): void {
    const { portals, gravity, roofs } = view.level;
    for (let i = firstPast(gravity, this.leftEdge); i < gravity.length && gravity[i].x <= this.rightEdge; i++) {
      const { x, gravity: direction } = gravity[i];
      // From the ground up to the ceiling that goes with it.
      const half = (roofs[firstPast(roofs, x, (roof) => roof.x1)]?.bottom ?? CEILING) / 2;
      this.drawGate(this.screenX(x), this.screenY(half), half - 0.1, GRAVITY_HUES[direction], side);
      if (side === 'behind') this.drawGravitySign(this.screenX(x), this.screenY(half), direction);
    }
    for (let i = firstPast(portals, this.leftEdge); i < portals.length; i++) {
      const portal = portals[i];
      if (portal.x - PORTAL_HALF_WIDTH > this.rightEdge) return;
      const x = this.screenX(portal.x);
      const [centerY, halfHeight] = portalShape(portal);
      const y = this.screenY(centerY);
      if (portal.changesMode) this.drawGate(x, y, halfHeight, MODE_HUES[portal.mode], side);
      if (portal.changesSpeed && side === 'behind') this.drawChevrons(x, y, portal.speed);
    }
  }

  /** One half of a glowing ring that is seen almost from the side. */
  private drawGate(x: number, y: number, halfHeight: number, hue: number, side: 'behind' | 'in front'): void {
    const { ctx, unit } = this;
    const from = side === 'behind' ? Math.PI / 2 : -Math.PI / 2;
    const arch = () => {
      ctx.beginPath();
      ctx.ellipse(x, y, unit * PORTAL_HALF_WIDTH, unit * halfHeight, 0, from, from + Math.PI);
      ctx.stroke();
    };
    if (side === 'behind') {
      ctx.beginPath();
      ctx.ellipse(x, y, unit * PORTAL_HALF_WIDTH, unit * halfHeight, 0, 0, Math.PI * 2);
      ctx.fillStyle = `hsl(${hue} 100% 60% / ${0.16 + 0.14 * this.pulse})`;
      ctx.fill();
    }
    this.drawGlow(hue, 1.6 + 1.2 * this.pulse, arch);
    ctx.strokeStyle = `hsl(${hue} 100% 60%)`;
    ctx.lineWidth = unit * 0.2;
    arch();
    ctx.strokeStyle = `hsl(${hue} 100% 92%)`;
    ctx.lineWidth = unit * 0.07;
    arch();
  }

  /** Arrowheads inside a gravity portal, moving the way the cube is about to fall. */
  private drawGravitySign(x: number, y: number, gravity: Gravity): void {
    const { ctx, unit } = this;
    const size = unit * 0.32;
    ctx.fillStyle = `hsl(${GRAVITY_HUES[gravity]} 100% 88%)`;
    for (let k = 0; k < 3; k++) {
      const share = wrap(this.age * 0.8 + k / 3, 1);
      const tip = y + gravity * unit * 2.6 * (share - 0.5);
      ctx.globalAlpha = Math.sin(share * Math.PI);
      ctx.beginPath();
      ctx.moveTo(x, tip + gravity * size);
      ctx.lineTo(x + size, tip);
      ctx.lineTo(x - size, tip);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawChevrons(x: number, y: number, speed: SpeedMultiplier): void {
    const { ctx, unit } = this;
    const { hue, chevrons } = SPEED_SIGNS[speed];
    const size = unit * 0.6;
    const spacing = unit * 0.55;
    const each = () => {
      for (let i = 0; i < chevrons; i++) {
        const left = x + (i - (chevrons - 1) / 2) * spacing - size / 2;
        ctx.beginPath();
        ctx.moveTo(left, y - size);
        ctx.lineTo(left + size, y);
        ctx.lineTo(left, y + size);
        ctx.stroke();
      }
    };
    ctx.lineJoin = 'miter';
    this.drawGlow(hue, 1.6 + 1.2 * this.pulse, each);
    ctx.strokeStyle = `hsl(${hue} 100% 60%)`;
    ctx.lineWidth = unit * 0.24;
    each();
    ctx.strokeStyle = `hsl(${hue} 100% 94%)`;
    ctx.lineWidth = unit * 0.08;
    each();
  }

  /** Rings thrown off by the orb last used and the portal last crossed. */
  private drawPulses(view: GameView): void {
    const { launch, level } = view;
    if (launch) {
      const fade = pulseFade(view, launch);
      const { x, y, kind = 'yellow' } = launch.kind === 'orb' ? level.orbs[launch.index] : level.pads[launch.index];
      if (fade > 0) this.drawRing(x, y, ORB_RADIUS, launch.kind === 'orb' ? 1.9 : 1.2, LAUNCH_HUES[kind], fade);
    }
    if (view.flippedAt !== null) {
      const fade = pulseFade(view, { time: view.flippedAt });
      // The ball turns over all the time, so it makes less of a show of it.
      const growth = view.mode === 'ball' ? 0.9 : 2.4;
      if (fade > 0) this.drawRing(view.x, view.y + 0.5, 0.6, growth, GRAVITY_HUES[view.gravity], fade);
    }
    const portal = level.portals[firstPast(level.portals, view.x) - 1];
    if (!portal) return;
    const fade = pulseFade(view, portal);
    if (fade === 0) return;
    const [centerY] = portalShape(portal);
    const hue = portal.changesMode ? MODE_HUES[portal.mode] : SPEED_SIGNS[portal.speed].hue;
    this.drawRing(portal.x, centerY, 1, 4, hue, fade);
  }

  /** `fade` runs from 1 to 0 as the ring grows by `growth` blocks. */
  private drawRing(x: number, y: number, radius: number, growth: number, hue: number, fade: number): void {
    const { ctx, unit } = this;
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `hsl(${hue} 100% 65%)`;
    ctx.beginPath();
    ctx.arc(this.screenX(x), this.screenY(y), unit * (radius + growth * (1 - fade ** 2)), 0, Math.PI * 2);
    ctx.globalAlpha = 0.3 * fade;
    ctx.lineWidth = unit * 0.5 * fade;
    ctx.stroke();
    ctx.globalAlpha = fade;
    ctx.lineWidth = unit * 0.12 * fade;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  // Player ------------------------------------------------------------------

  /** A tapering ribbon through the cube's recent positions, fading out along its length. */
  private drawTrail(view: GameView): void {
    let first = this.trailStart;
    while (first < this.trailEnd && this.trailAt(first).time < view.songTime - TRAIL_SECONDS) first++;
    if (this.trailEnd - first < 2) return;

    const { ctx } = this;
    // With the cube gone the ribbon has a blunt end, so clear it quickly.
    const fade = isBroken(view) ? explosionFade(view) ** 4 : 1;
    const tail = this.screenX(positionAt(view.level.timeline, view.songTime - TRAIL_SECONDS));
    const color = ctx.createLinearGradient(tail, 0, this.screenX(view.x), 0);
    color.addColorStop(0, `hsl(${this.hue} 100% 55% / 0)`);
    color.addColorStop(1, `hsl(${this.hue} 100% 65%)`);
    ctx.fillStyle = color;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.22 * fade;
    this.fillRibbon(view, first, 0.46);
    ctx.globalAlpha = 0.5 * fade;
    this.fillRibbon(view, first, 0.2);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private trailAt(index: number): TrailPoint {
    return this.trail[index % TRAIL_POINTS];
  }

  /** `halfWidth` is in blocks, at the cube's end of the ribbon. */
  private fillRibbon(view: GameView, first: number, halfWidth: number): void {
    const { ctx } = this;
    ctx.beginPath();
    // Out along the upper edge, then back along the lower one.
    for (let i = first; i <= this.trailEnd; i++) this.ribbonEdge(view, i, first, halfWidth);
    for (let i = this.trailEnd; i >= first; i--) this.ribbonEdge(view, i, first, -halfWidth);
    ctx.fill();
  }

  private ribbonEdge(view: GameView, index: number, first: number, offset: number): void {
    // The cube itself is the newest point.
    const at = (i: number) => (i >= this.trailEnd ? view : this.trailAt(i));
    const point = at(index);
    const before = at(Math.max(first, index - 1));
    const after = at(Math.min(this.trailEnd, index + 1));
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const length = Math.hypot(dx, dy) || 1;
    const age = index >= this.trailEnd ? 0 : (view.songTime - this.trailAt(index).time) / TRAIL_SECONDS;
    const width = offset * (1 - Math.min(1, age));
    this.ctx.lineTo(
      this.screenX(point.x - (dy / length) * width),
      this.screenY(point.y + 0.5 + (dx / length) * width),
    );
  }

  /** The wave's trail: straight lines between its turns, kept sharp at every corner. */
  private drawZigzag(view: GameView): void {
    const { corners } = view;
    if (corners.length === 0) return;
    const { ctx, unit, hue } = this;
    // After the wave's last portal the trail stays behind and fades.
    const isFlying = view.mode === 'wave';
    const age = isFlying ? 0 : (view.songTime - corners[corners.length - 1].time) / TRAIL_SECONDS;
    const fade = isBroken(view) ? explosionFade(view) ** 2 : 1 - age;
    if (fade <= 0) return;

    let first = corners.length - 1;
    while (first > 0 && corners[first].x > this.leftEdge) first--;
    const strokeTrail = () => {
      for (let i = first; i < corners.length; i++) {
        const from = corners[i];
        const to = i + 1 < corners.length ? corners[i + 1] : isFlying ? view : from;
        if (to !== from) this.strokeLine(from.x, from.y + 0.5, to.x, to.y + 0.5);
      }
    };
    ctx.lineCap = 'square';
    this.drawGlow(hue, (1.8 + this.pulse) * fade, strokeTrail);
    ctx.globalAlpha = fade;
    ctx.strokeStyle = `hsl(${hue} 100% 60%)`;
    ctx.lineWidth = unit * 0.2;
    strokeTrail();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = unit * 0.08;
    strokeTrail();
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /** 1 at touchdown, fading to 0. */
  private landingImpact(view: GameView): number {
    if (!view.landing) return 0;
    const age = Math.max(0, view.songTime - view.landing.time) / LANDING_SECONDS;
    return Math.max(0, 1 - age) ** 2;
  }

  /** A streak of light on the surface where the cube touched down. */
  private drawLanding(view: GameView): void {
    const impact = this.landingImpact(view);
    if (!view.landing || impact === 0) return;
    const { ctx, unit } = this;
    const x = this.screenX(view.landing.x);
    const y = this.screenY(view.landing.y);
    const reach = unit * (2.2 - 0.8 * impact);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(reach, unit * 0.22);
    const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    light.addColorStop(0, `hsl(${this.hue} 100% 90% / ${impact})`);
    light.addColorStop(0.4, `hsl(${this.hue} 100% 60% / ${0.5 * impact})`);
    light.addColorStop(1, `hsl(${this.hue} 100% 55% / 0)`);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = light;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  private drawCube(view: GameView): void {
    const { ctx, unit } = this;
    const impact = this.landingImpact(view);
    const squash = this.reducedMotion ? 0 : SQUASH * impact;

    ctx.save();
    // Squash towards the surface, not along the cube's own, rotated, axes.
    ctx.translate(this.screenX(view.x), this.screenY(feetOf(view)));
    ctx.scale(unit * (1 + squash * 0.7), unit * (1 - squash));
    ctx.translate(0, -0.5 * view.gravity);
    ctx.rotate(view.rotation);

    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = CUBE_COLOR;
    ctx.lineJoin = 'round';
    for (const [width, alpha] of GLOW_LAYERS) {
      ctx.globalAlpha = alpha * (1 + 0.8 * this.pulse);
      ctx.lineWidth = width * 1.3;
      ctx.strokeRect(-0.48, -0.48, 0.96, 0.96);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    this.paintFace();

    // The cube is only drawn while dead during the hit-stop.
    const flash = view.status === 'dead' ? 0.9 : 0.55 * impact;
    if (flash > 0) {
      ctx.globalAlpha = flash;
      ctx.fillStyle = '#fff';
      ctx.fillRect(-0.5, -0.5, 1, 1);
    }
    ctx.restore();
  }

  /** The cube's face, one block wide and centred on the origin. */
  private paintFace(): void {
    const { ctx } = this;
    ctx.fillStyle = '#fff';
    ctx.fillRect(-0.5, -0.5, 1, 1);
    ctx.fillStyle = CUBE_COLOR;
    ctx.fillRect(-0.45, -0.45, 0.9, 0.9);
    ctx.fillStyle = CUBE_DETAIL;
    ctx.fillRect(-0.26, -0.24, 0.17, 0.2);
    ctx.fillRect(0.09, -0.24, 0.17, 0.2);
    ctx.fillRect(-0.26, 0.12, 0.52, 0.13);
  }

  /** Fills and outlines the current path in block units, with a halo in the cube's colour. */
  private paintHull(view: GameView, trace: () => void): void {
    const { ctx } = this;
    trace();
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = CUBE_COLOR;
    for (const [width, alpha] of GLOW_LAYERS) {
      ctx.globalAlpha = alpha * (1 + 0.8 * this.pulse);
      ctx.lineWidth = width * 1.3;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    // Drawn dead only during the hit-stop, when it flashes white.
    ctx.fillStyle = view.status === 'dead' ? '#fff' : CUBE_COLOR;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 0.06;
    ctx.stroke();
  }

  /** The cube rides in a small rocket whose flame shows when the engine is on. */
  private drawShip(view: GameView): void {
    const { ctx, unit } = this;
    ctx.save();
    ctx.translate(this.screenX(view.x), this.screenY(view.y + 0.5));
    ctx.scale(unit, unit);
    ctx.rotate(view.rotation);

    if (view.held && view.status === 'running') {
      const length = 0.75 + 0.2 * Math.sin(view.songTime * 90) + 0.3 * this.pulse;
      const flame = ctx.createLinearGradient(-0.6, 0, -0.6 - length, 0);
      flame.addColorStop(0, '#fff');
      flame.addColorStop(0.3, 'hsl(45 100% 60%)');
      flame.addColorStop(1, 'hsl(15 100% 50% / 0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = flame;
      ctx.beginPath();
      ctx.moveTo(-0.6, 0);
      ctx.lineTo(-0.6 - length, 0.2);
      ctx.lineTo(-0.6, 0.38);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }

    ctx.save();
    ctx.translate(0, -0.14);
    ctx.scale(0.58, 0.58);
    this.paintFace();
    ctx.restore();
    this.paintHull(view, () => {
      ctx.beginPath();
      ctx.moveTo(0.82, 0.14);
      ctx.lineTo(0.42, 0.04);
      ctx.lineTo(-0.45, 0.04);
      ctx.lineTo(-0.72, -0.24);
      ctx.lineTo(-0.64, 0.36);
      ctx.lineTo(-0.35, 0.47);
      ctx.lineTo(0.4, 0.42);
      ctx.closePath();
    });
    ctx.fillStyle = CUBE_DETAIL;
    ctx.fillRect(-0.4, 0.2, 0.75, 0.09);
    ctx.restore();
  }

  private drawWave(view: GameView): void {
    const { ctx, unit } = this;
    ctx.save();
    ctx.translate(this.screenX(view.x), this.screenY(view.y + 0.5));
    ctx.scale(unit, unit);
    ctx.rotate(view.rotation);
    this.paintHull(view, () => {
      ctx.beginPath();
      ctx.moveTo(0.42, 0);
      ctx.lineTo(-0.3, -0.32);
      ctx.lineTo(-0.14, 0);
      ctx.lineTo(-0.3, 0.32);
      ctx.closePath();
    });
    ctx.restore();
  }

  /** A gear with a star inside, which show how fast and which way it turns. */
  private drawBall(view: GameView): void {
    const { ctx, unit } = this;
    ctx.save();
    ctx.translate(this.screenX(view.x), this.screenY(view.y + 0.5));
    ctx.scale(unit, unit);
    ctx.rotate(view.rotation);
    this.paintHull(view, () => {
      ctx.beginPath();
      for (let tooth = 0; tooth < BALL_TEETH; tooth++) {
        const step = (Math.PI * 2) / BALL_TEETH;
        for (const [share, radius] of [[0, BALL_CORE], [0.2, 0.5], [0.5, 0.5], [0.7, BALL_CORE]]) {
          const angle = (tooth + share) * step;
          ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
        }
      }
      ctx.closePath();
    });
    ctx.fillStyle = CUBE_DETAIL;
    ctx.beginPath();
    ctx.arc(0, 0, 0.29, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    for (let point = 0; point < 8; point++) {
      const angle = (point / 8) * Math.PI * 2;
      const radius = point % 2 === 0 ? 0.26 : 0.09;
      ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawShockwave(view: GameView): void {
    const { ctx, unit } = this;
    const fade = explosionFade(view);
    if (fade === 0) return;
    const t = view.sinceDeath - HIT_STOP;
    const line = unit * 0.1 * fade;
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `hsl(${this.hue} 100% 65%)`;
    ctx.beginPath();
    ctx.arc(this.screenX(view.x), this.screenY(view.y + 0.5), unit * (0.5 + 9 * t), 0, Math.PI * 2);
    ctx.globalAlpha = 0.25 * fade;
    ctx.lineWidth = line + unit * 0.4 * fade;
    ctx.stroke();
    ctx.globalAlpha = 0.9 * fade;
    ctx.lineWidth = line;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawParticles(): void {
    const { ctx, unit } = this;
    const { items, count } = this.particles;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
      const p = items[i];
      const fade = p.life / p.maxLife;
      const x = this.screenX(p.x);
      const y = this.screenY(p.y);
      const half = (p.size * unit * (0.4 + 0.6 * fade)) / 2;
      ctx.fillStyle = p.color;
      ctx.globalAlpha = 0.22 * fade;
      this.fillSquare(x, y, half * 2, p.angle);
      ctx.globalAlpha = fade;
      this.fillSquare(x, y, half, p.angle);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private fillSquare(x: number, y: number, half: number, angle: number): void {
    const { ctx } = this;
    if (angle === 0) {
      ctx.fillRect(x - half, y - half, half * 2, half * 2);
      return;
    }
    // The corners are (c, s) turned by quarter turns.
    const c = Math.cos(angle) * half * Math.SQRT2;
    const s = Math.sin(angle) * half * Math.SQRT2;
    ctx.beginPath();
    ctx.moveTo(x + c, y + s);
    ctx.lineTo(x - s, y + c);
    ctx.lineTo(x - c, y - s);
    ctx.lineTo(x + s, y - c);
    ctx.fill();
  }

  /** Written into the world at the start line, so it scrolls away by itself. */
  private drawAttempt(view: GameView): void {
    const { ctx, unit } = this;
    const x = this.screenX(5);
    if (x < -unit * 6) return;
    const y = this.screenY(5);
    const text = `Attempt ${view.attempt}`;
    ctx.font = `${unit * 0.95}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    this.drawGlow(this.hue, 1, () => ctx.strokeText(text, x, y));
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x, y);
  }

  // HUD ---------------------------------------------------------------------

  private drawProgress(view: GameView): void {
    const { ctx } = this;
    const barWidth = Math.min(420, this.width * 0.5);
    const barHeight = 10;
    const x = (this.width - barWidth) / 2;
    const y = 18;
    ctx.fillStyle = 'rgb(0 0 0 / 0.5)';
    ctx.beginPath();
    ctx.roundRect(x, y, barWidth, barHeight, barHeight / 2);
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = `hsl(${this.hue} 100% 62%)`;
    ctx.fillRect(x, y, barWidth * view.progress, barHeight);
    ctx.restore();
    ctx.strokeStyle = 'rgb(255 255 255 / 0.75)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.font = `15px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(`${Math.floor(view.progress * 100)}%`, x + barWidth + 12, y + barHeight / 2 + 1);
  }
}

/** Height of the side of the cube that is down as far as gravity is concerned. */
function feetOf({ y, gravity }: GameView): number {
  return gravity > 0 ? y : y + 1;
}

/** Strokes a background shape of about `size` pixels around the origin. */
function strokeMotif(ctx: CanvasRenderingContext2D, motif: Motif, size: number): void {
  const polygon = (corners: number, radius: number) => {
    ctx.beginPath();
    for (let i = 0; i < corners; i++) {
      const angle = (i / corners) * Math.PI * 2;
      ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    }
    ctx.closePath();
    ctx.stroke();
  };
  const arc = (radius: number, from: number, to: number) => {
    ctx.beginPath();
    ctx.arc(0, 0, radius, from, to);
    ctx.stroke();
  };
  if (motif === 'rings') {
    arc(size, 0, Math.PI * 2);
    arc(size * 0.6, 0, Math.PI * 2);
  } else if (motif === 'diamonds') {
    polygon(4, size);
    polygon(4, size * 0.55);
  } else if (motif === 'hexagons') {
    polygon(6, size * 1.1);
    polygon(3, size * 0.6);
  } else if (motif === 'arcs') {
    arc(size, 0, Math.PI * 1.2);
    arc(size * 0.7, Math.PI, Math.PI * 1.9);
  } else {
    for (const y of [-0.5, 0.1, 0.7]) {
      ctx.beginPath();
      ctx.moveTo(-size, (y + 0.5) * size);
      ctx.lineTo(0, (y - 0.3) * size);
      ctx.lineTo(size, (y + 0.5) * size);
      ctx.stroke();
    }
  }
}

/** Remainder that is never negative. */
function wrap(value: number, size: number): number {
  return ((value % size) + size) % size;
}

/** Whether the hit-stop is over and the cube is in pieces. */
function isBroken(view: GameView): boolean {
  return view.status === 'dead' && view.sinceDeath >= HIT_STOP;
}

/** 1 as the cube breaks, falling to 0 as the next attempt starts. */
function explosionFade(view: GameView): number {
  return Math.max(0, 1 - (view.sinceDeath - HIT_STOP) / EXPLOSION_LIFE);
}

/** 1 when something happened, falling to 0 over PULSE_SECONDS. */
function pulseFade(view: GameView, { time }: { time: number }): number {
  return Math.max(0, 1 - Math.max(0, view.songTime - time) / PULSE_SECONDS);
}

/** Centre height and half height, in blocks. Tall enough that nobody can miss a portal. */
function portalShape(portal: Portal): [centerY: number, halfHeight: number] {
  return portal.tall ? [CEILING / 2, CEILING / 2 - 0.1] : [2.4, 2.3];
}

/** A fixed, irregular pattern covering about one tile in six. */
function isLitTile(column: number, row: number): boolean {
  const hash = Math.imul(column, 374761393) ^ Math.imul(row + 1, 668265263);
  return (Math.imul(hash ^ (hash >>> 13), 1274126177) >>> 16) % 6 === 0;
}

/** For decoration only; nothing that affects play may be random. */
function random(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

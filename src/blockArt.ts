/**
 * The faces of blocks: bevelled squares with a pattern in the middle. Each one is
 * painted once into a small tile, which is then repeated over any number of blocks
 * with a single fill, so detail costs nothing per frame.
 */

import { hash01 } from './phrases.ts';
import type { BlockPattern } from './palette.ts';

/** Cells along each side of a tile. More than one, so that neighbours can differ. */
export const TILE_CELLS = 2;
/** Hues are rounded to this many degrees, so that fades don't need a tile per frame. */
const HUE_STEP = 5;
/** All patterns in a few colours each; a fade adds some more. */
const MAX_TILES = 80;

export class BlockTiles {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tiles = new Map<string, CanvasPattern>();
  private cell = 0;

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  /** Pixels per cell. Changing it repaints every tile. */
  setCellSize(pixels: number): void {
    const cell = Math.max(8, Math.round(pixels));
    if (cell === this.cell) return;
    this.cell = cell;
    this.tiles.clear();
  }

  get cellSize(): number {
    return this.cell;
  }

  get(pattern: BlockPattern, hue: number): CanvasPattern {
    const rounded = (Math.round(hue / HUE_STEP) * HUE_STEP) % 360;
    const key = `${pattern} ${rounded}`;
    let tile = this.tiles.get(key);
    if (!tile) {
      if (this.tiles.size >= MAX_TILES) this.tiles.clear();
      tile = this.paint(pattern, rounded);
      this.tiles.set(key, tile);
    }
    return tile;
  }

  private paint(pattern: BlockPattern, hue: number): CanvasPattern {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = this.cell * TILE_CELLS;
    const ctx = canvas.getContext('2d');
    const { cell } = this;
    if (ctx) {
      for (let row = 0; row < TILE_CELLS; row++) {
        for (let column = 0; column < TILE_CELLS; column++) {
          ctx.save();
          ctx.setTransform(cell, 0, 0, cell, column * cell, row * cell);
          paintCell(ctx, pattern, hue, column + row * TILE_CELLS);
          ctx.restore();
        }
      }
    }
    // Only null for an image without any pixels.
    return this.ctx.createPattern(canvas, 'repeat') as CanvasPattern;
  }
}

/** Paints one face in the unit square. */
function paintCell(ctx: CanvasRenderingContext2D, pattern: BlockPattern, hue: number, index: number): void {
  const color = (lightness: number, alpha = 1, saturation = 90) => `hsl(${hue} ${saturation}% ${lightness}% / ${alpha})`;
  ctx.fillStyle = color(9);
  ctx.fillRect(0, 0, 1, 1);

  // The bevel: lit from above left.
  const edge = 0.09;
  const bevel = (points: readonly (readonly [number, number])[], fill: string) => {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  bevel([[0, 0], [1, 0], [1 - edge, edge], [edge, edge]], color(38));
  bevel([[0, 0], [edge, edge], [edge, 1 - edge], [0, 1]], color(26));
  bevel([[1, 0], [1, 1], [1 - edge, 1 - edge], [1 - edge, edge]], color(6));
  bevel([[0, 1], [edge, 1 - edge], [1 - edge, 1 - edge], [1, 1]], color(4));
  const face = ctx.createLinearGradient(0, edge, 0, 1 - edge);
  face.addColorStop(0, color(19));
  face.addColorStop(1, color(11));
  ctx.fillStyle = face;
  ctx.fillRect(edge, edge, 1 - 2 * edge, 1 - 2 * edge);

  ctx.beginPath();
  ctx.rect(edge, edge, 1 - 2 * edge, 1 - 2 * edge);
  ctx.clip();
  ctx.lineWidth = 0.045;
  ctx.strokeStyle = color(55, 0.75);
  ctx.fillStyle = color(62, 0.85);

  const line = (...points: number[]) => {
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.stroke();
  };
  const square = (inset: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(inset, inset, 1 - 2 * inset, 1 - 2 * inset);
  };

  if (pattern === 'grid') {
    ctx.strokeStyle = color(50, 0.45);
    line(0.5, 0, 0.5, 1);
    line(0, 0.5, 1, 0.5);
    ctx.strokeStyle = color(58, 0.8);
    ctx.strokeRect(0.27, 0.27, 0.46, 0.46);
    square(0.43, color(70, 0.9));
  } else if (pattern === 'stripes') {
    ctx.lineWidth = 0.13;
    ctx.strokeStyle = color(48, 0.5);
    // Neighbours lean opposite ways, which makes arrowheads of every four.
    const lean = (index % TILE_CELLS) * 2 - 1;
    for (let offset = -1; offset <= 1.01; offset += 1 / 3) {
      line(0.5 - 0.5 * lean + lean * offset, 1, 0.5 - 0.5 * lean + lean * (offset + 1), 0);
    }
  } else if (pattern === 'circuit') {
    const [a, b] = [0.3 + 0.12 * hash01(index, 1), 0.6 + 0.12 * hash01(index, 2)];
    if (index % 3 === 0) line(0, a, a, a, b, b, 1, b);
    else line(a, 0, a, a, b, b, b, 1);
    ctx.strokeStyle = color(50, 0.4);
    line(0, b, 1 - b, b, 1 - b, 1);
    for (const [x, y] of [[a, a], [b, b]]) {
      ctx.beginPath();
      ctx.arc(x, y, 0.075, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (pattern === 'glow') {
    // Squares inside squares, brighter towards the middle.
    for (const [inset, alpha] of [[0.17, 0.12], [0.23, 0.18], [0.29, 0.28], [0.35, 0.45]]) square(inset, color(55, alpha));
    square(0.4, color(82, 0.9));
  } else {
    const diamond = (size: number) => {
      ctx.beginPath();
      ctx.moveTo(0.5, 0.5 - size);
      ctx.lineTo(0.5 + size, 0.5);
      ctx.lineTo(0.5, 0.5 + size);
      ctx.lineTo(0.5 - size, 0.5);
      ctx.closePath();
    };
    diamond(0.33);
    ctx.stroke();
    diamond(index % 3 === 0 ? 0.17 : 0.09);
    ctx.fill();
  }
}

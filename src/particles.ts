/** A fixed-size pool of square particles in world units (blocks, y up). */

const GRAVITY = 22;
const BOUNCE = 0.4;

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  /** Radians, and radians per second. */
  angle: number;
  spin: number;
  /** Seconds left, and seconds it started with. */
  life: number;
  maxLife: number;
  color: string;
}

export class ParticlePool {
  /** Slots are reused, never reallocated. Only the first `count` are alive. */
  readonly items: readonly Particle[];
  count = 0;

  constructor(capacity: number) {
    this.items = Array.from({ length: capacity }, () => ({
      x: 0, y: 0, vx: 0, vy: 0, size: 0, angle: 0, spin: 0, life: 0, maxLife: 1, color: '#fff',
    }));
  }

  /** Does nothing when the pool is full. */
  spawn(
    x: number,
    y: number,
    vx: number,
    vy: number,
    size: number,
    spin: number,
    life: number,
    color: string,
  ): void {
    if (this.count === this.items.length) return;
    const p = this.items[this.count++];
    p.x = x;
    p.y = y;
    p.vx = vx;
    p.vy = vy;
    p.size = size;
    p.angle = 0;
    p.spin = spin;
    p.life = life;
    p.maxLife = life;
    p.color = color;
  }

  update(dt: number): void {
    const items = this.items as Particle[];
    for (let i = this.count - 1; i >= 0; i--) {
      const p = items[i];
      p.life -= dt;
      if (p.life <= 0) {
        // Swap the dead particle with the last live one.
        const last = --this.count;
        items[i] = items[last];
        items[last] = p;
        continue;
      }
      p.vy -= GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      if (p.y < 0) {
        p.y = 0;
        p.vy = Math.abs(p.vy) * BOUNCE;
      }
    }
  }

  clear(): void {
    this.count = 0;
  }
}

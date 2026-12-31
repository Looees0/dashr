/** Deterministic synthetic drums, so tests know exactly where every hit is. */

export const SAMPLE_RATE = 44100;

export interface Hit {
  time: number;
  kind: 'kick' | 'snare' | 'pluck';
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function synthesize(hits: readonly Hit[], duration: number, gain = 0.6): Float32Array {
  const out = new Float32Array(Math.round(duration * SAMPLE_RATE));
  const random = seededRandom(1);
  for (const hit of hits) {
    const start = Math.round(hit.time * SAMPLE_RATE);
    const length = Math.round(0.25 * SAMPLE_RATE);
    let phase = 0;
    for (let i = 0; i < length && start + i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      let sample: number;
      if (hit.kind === 'kick') {
        phase += (2 * Math.PI * (50 + 90 * Math.exp(-t * 40))) / SAMPLE_RATE;
        sample = Math.sin(phase) * Math.exp(-t * 14);
      } else if (hit.kind === 'snare') {
        sample = ((random() * 2 - 1) * 0.6 + Math.sin(2 * Math.PI * 330 * t) * 0.5) * Math.exp(-t * 22);
      } else {
        sample = Math.sin(2 * Math.PI * 660 * t) * Math.exp(-t * 18) * 0.6;
      }
      out[start + i] += sample * gain;
    }
  }
  return out;
}

/** Kick on every beat, snare on 2 and 4 offset by half a beat, for `duration` seconds. */
export function fourOnTheFloor(bpm: number, duration: number): Hit[] {
  const hits: Hit[] = [];
  const beat = 60 / bpm;
  for (let i = 0; i * beat < duration - 0.3; i++) {
    hits.push({ time: 0.1 + i * beat, kind: 'kick' });
    if (i % 2 === 1) hits.push({ time: 0.1 + (i + 0.5) * beat, kind: 'snare' });
  }
  return hits;
}

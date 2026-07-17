export function hash32(value: number): number {
  let hash = value | 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x21f0aaad);
  hash = Math.imul(hash ^ (hash >>> 15), 0x735a2d97);
  return (hash ^ (hash >>> 15)) >>> 0;
}

export function hashCoordinates(x: number, z: number, seed: number): number {
  return hash32(seed ^ Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495));
}

export function hashUnit(x: number, z: number, seed: number): number {
  return hashCoordinates(x, z, seed) / 0x100000000;
}

export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}

function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
}

function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

export function valueNoise2D(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smoothstep(x - x0);
  const tz = smoothstep(z - z0);
  const a = hashUnit(x0, z0, seed) * 2 - 1;
  const b = hashUnit(x0 + 1, z0, seed) * 2 - 1;
  const c = hashUnit(x0, z0 + 1, seed) * 2 - 1;
  const d = hashUnit(x0 + 1, z0 + 1, seed) * 2 - 1;
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
}

export function combineWorldSeed(baseSeed: number, values: readonly number[]): number {
  let result = hash32(baseSeed);
  for (const value of values) result = hash32(result ^ hash32(value));
  return result;
}

// Seeded generator (mulberry32), so that a failing random case can be repeated.
export function randomSource(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const text = (pieces: readonly string[], max: number) =>
    Array.from({ length: 1 + Math.floor(next() * max) }, () => pick(pieces)).join('');
  return { next, pick, text };
}

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JavaRandom } from '../src/javaRandom.js';

const golden: { seed: string; values: (number | string)[] }[] = JSON.parse(
  readFileSync(new URL('../golden/data/rng.json', import.meta.url), 'utf8'),
);
const BOUNDS = [1, 2, 3, 9, 10, 16, 51, 1000, 20000, 1 << 30, 0x7fffffff, 1500000001];

/** Parses Java's Double.toHexString output, e.g. "0x1.8p-1". */
function parseJavaHex(s: string): number {
  if (s === '0.0') return 0;
  const m = /^0x([01])\.([0-9a-f]+)p(-?\d+)$/.exec(s);
  if (!m) throw new Error(`unexpected hex double ${s}`);
  const mantissa = parseInt(m[1] + m[2], 16) / 16 ** m[2].length;
  return mantissa * 2 ** Number(m[3]);
}

describe('JavaRandom matches java.util.Random', () => {
  for (const { seed, values } of golden) {
    it(`seed ${seed}`, () => {
      const r = new JavaRandom(seed);
      values.forEach((expected, i) => {
        switch (i % 5) {
          case 0: expect(r.nextInt()).toBe(expected); break;
          case 1: expect(r.nextInt(BOUNDS[Math.trunc(i / 5) % BOUNDS.length])).toBe(expected); break;
          case 2: expect(r.nextBoolean() ? 1 : 0).toBe(expected); break;
          case 3: expect(r.nextDouble()).toBe(parseJavaHex(expected as string)); break;
          default: expect(r.nextFloat()).toBe(parseJavaHex(expected as string)); break;
        }
      });
    });
  }

  it('round-trips its state', () => {
    const a = new JavaRandom(99);
    a.nextInt();
    const b = new JavaRandom();
    b.setState(a.getState());
    for (let i = 0; i < 100; i++) expect(b.nextInt(1000)).toBe(a.nextInt(1000));
  });
});

/**
 * Bit-exact port of java.util.Random (the 48-bit linear congruential generator).
 *
 * The Java app used `new Random()` and `Math.random()` everywhere. Matching Java's
 * generator exactly is what lets the golden tests compare this port with the Java
 * code step by step on the same seed. The 48-bit state is kept as two 24-bit halves
 * so every intermediate value stays an exact integer in a double.
 */
const TWO_24 = 0x1000000;
const MULT_HI = 0x5de; // 0x5DEECE66D >> 24
const MULT_LO = 0xece66d; // 0x5DEECE66D & 0xFFFFFF
const ADDEND = 0xb;
const MASK_48 = (1n << 48n) - 1n;

export class JavaRandom {
  private hi = 0;
  private lo = 0;

  constructor(seed: number | bigint | string = 0) {
    this.setSeed(seed);
  }

  /** Same as java.util.Random#setSeed: the seed is scrambled with the multiplier. */
  setSeed(seed: number | bigint | string): void {
    const s = (BigInt(seed) ^ 0x5deece66dn) & MASK_48;
    this.setState(s);
  }

  /** The raw 48-bit internal state, as a decimal string (JSON-safe). */
  getState(): string {
    return (BigInt(this.hi) * BigInt(TWO_24) + BigInt(this.lo)).toString();
  }

  /** Restores a state from {@link getState}. No scrambling is applied. */
  setState(state: bigint | string): void {
    const s = BigInt(state) & MASK_48;
    this.hi = Number(s >> 24n);
    this.lo = Number(s & 0xffffffn);
  }

  /** java.util.Random#next(bits), for 1 <= bits <= 32. */
  next(bits: number): number {
    const p = this.lo * MULT_LO + ADDEND;
    const carry = Math.floor(p / TWO_24);
    const newLo = p - carry * TWO_24;
    const newHi = (this.hi * MULT_LO + this.lo * MULT_HI + carry) % TWO_24;
    this.hi = newHi;
    this.lo = newLo;
    const state = newHi * TWO_24 + newLo;
    return Math.floor(state / 2 ** (48 - bits)) | 0;
  }

  nextInt(bound?: number): number {
    if (bound === undefined) return this.next(32);
    if (!(bound > 0) || !Number.isInteger(bound) || bound > 0x7fffffff) {
      throw new RangeError(`bound must be a positive 32-bit integer, got ${bound}`);
    }
    let r = this.next(31);
    const m = bound - 1;
    if ((bound & m) === 0) {
      // Power of two: Java computes (int)((bound * (long) r) >> 31).
      return Math.floor(r / (0x80000000 / bound));
    }
    for (let u = r; ((u - (r = u % bound) + m) | 0) < 0; u = this.next(31));
    return r;
  }

  nextBoolean(): boolean {
    return this.next(1) !== 0;
  }

  nextFloat(): number {
    return this.next(24) / TWO_24;
  }

  nextDouble(): number {
    return (this.next(26) * 0x8000000 + this.next(27)) * 2 ** -53;
  }
}

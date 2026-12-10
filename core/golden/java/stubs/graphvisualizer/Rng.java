package graphvisualizer;

import java.util.Random;

/**
 * One shared, seeded generator. generate.mjs rewrites every `new Random()` and
 * `Math.random()` in the copied core sources to use it, which is the only change
 * made to the original logic.
 */
public final class Rng {
    private static Random shared = new Random(0);
    public static void init(long seed) { shared = new Random(seed); }
    public static Random get() { return shared; }
}

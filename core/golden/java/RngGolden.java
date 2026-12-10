package graphvisualizer;

import java.util.Random;

/** Prints java.util.Random sequences that test/javaRandom.test.ts must reproduce. */
public class RngGolden {
    public static void main(String[] args) {
        long[] seeds = {0L, 1L, 42L, -7L, 123456789012345L, Long.MIN_VALUE};
        int[] bounds = {1, 2, 3, 9, 10, 16, 51, 1000, 20000, 1 << 30, 0x7fffffff, 1500000001};
        StringBuilder sb = new StringBuilder("[\n");
        for (int si = 0; si < seeds.length; si++) {
            Random r = new Random(seeds[si]);
            StringBuilder v = new StringBuilder();
            for (int i = 0; i < 40; i++) {
                if (i > 0) v.append(',');
                switch (i % 5) {
                    case 0: v.append(r.nextInt()); break;
                    case 1: v.append(r.nextInt(bounds[(i / 5) % bounds.length])); break;
                    case 2: v.append(r.nextBoolean() ? 1 : 0); break;
                    case 3: v.append('"').append(Double.toHexString(r.nextDouble())).append('"'); break;
                    default: v.append('"').append(Double.toHexString(r.nextFloat())).append('"'); break;
                }
            }
            sb.append("  {\"seed\": \"").append(seeds[si]).append("\", \"values\": [").append(v).append("]}");
            sb.append(si < seeds.length - 1 ? ",\n" : "\n");
        }
        sb.append("]\n");
        System.out.print(sb);
    }
}

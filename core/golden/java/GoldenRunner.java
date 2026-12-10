package graphvisualizer;

import SwingElements.Base;
import SwingElements.Canvas;
import java.awt.Color;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Runs the original Java simulation core headlessly for one scenario and prints a JSON
 * golden file: a hash of the canonical state after every step, plus the full canonical
 * state at step 0 and at the last step. The canonical format must stay identical to
 * Simulation.canonical() in core/src/simulation.ts.
 *
 * Args are key=value pairs; see core/golden/scenarios.json.
 */
public class GoldenRunner {

    public static void main(String[] args) throws Exception {
        Map<String, String> a = new HashMap<>();
        for (String s : args) {
            int eq = s.indexOf('=');
            a.put(s.substring(0, eq), s.substring(eq + 1));
        }
        int size = Integer.parseInt(a.get("size"));
        long seed = Long.parseLong(a.get("seed"));
        int steps = Integer.parseInt(a.get("steps"));
        int mode = Integer.parseInt(a.get("mode"));

        Rng.init(seed);
        Graph.TRIM = Boolean.parseBoolean(a.getOrDefault("trim", "true"));
        Graph.CONSUME = Boolean.parseBoolean(a.getOrDefault("consume", "false"));
        Graph.MUTATE_COLOR = Boolean.parseBoolean(a.getOrDefault("mutateColor", "true"));
        Graph.MUTATE_HEALTH = Boolean.parseBoolean(a.getOrDefault("mutateHealth", "true"));
        Canvas.curveEnabled = Boolean.parseBoolean(a.getOrDefault("curves", "false"));
        GraphTuple.setDepthBasedColorInterval(Integer.parseInt(a.getOrDefault("depthColorInterval", "1")));

        Base base = new Base();
        Graph g = new Graph(size, size, base);
        Base.graph = g;
        g.setMode(mode);
        String counts = "," + a.getOrDefault("seedCounts", "1,2,4,8") + ",";
        g.setSeed1(counts.contains(",1,"));
        g.setSeed2(counts.contains(",2,"));
        g.setSeed4(counts.contains(",4,"));
        g.setSeed8(counts.contains(",8,"));
        g.initializeGrid();
        g.refreshSeed();

        if (a.containsKey("family")) {
            // row1,col1,row2,col2,startHealth,colorHex,mutationPercentage,reproductionClock
            String[] f = a.get("family").split(",");
            GraphTupleInfo gti = new GraphTupleInfo(Integer.parseInt(f[4]), new Color(Integer.parseInt(f[5], 16)),
                    Integer.parseInt(f[6]), Integer.parseInt(f[7]));
            g.createNewFamily(g.getNode(Integer.parseInt(f[1]), Integer.parseInt(f[0])),
                    g.getNode(Integer.parseInt(f[3]), Integer.parseInt(f[2])), gti);
        }
        int randomLines = Integer.parseInt(a.getOrDefault("randomLines", "0"));
        for (int r = 0; r < randomLines; r++) {
            // Body of EventScheduler.Events.GenerateRandomLineEvent.takeAction, with the shared RNG.
            GraphTupleInfo temp = GraphTupleInfo.generateRandomGTI(base);
            Random rand = Rng.get();
            int x1 = rand.nextInt(g.getGraphWidth());
            int y1 = rand.nextInt(g.getGraphHeight());
            int x2 = Math.max(0, rand.nextInt(x1 - (x1 - 1) + 1) + (x1 - 1));
            int y2 = Math.max(0, rand.nextInt(y1 - (y1 - 1) + 1) + (y1 - 1));
            g.connector(g.getNode(x1, y1), g.getNode(x2, y2), temp);
        }

        StringBuilder hashes = new StringBuilder();
        String first = canonical(g);
        hashes.append('"').append(hash(first)).append('"');
        String last = first;
        for (int s = 1; s <= steps; s++) {
            g.takeStep();
            last = canonical(g);
            hashes.append(",\"").append(hash(last)).append('"');
        }
        StringBuilder out = new StringBuilder();
        out.append("{\n  \"hashes\": [").append(hashes).append("],\n");
        out.append("  \"first\": ").append(jsonString(first)).append(",\n");
        out.append("  \"last\": ").append(jsonString(last)).append("\n}\n");
        System.out.print(out);
    }

    static String canonical(Graph g) throws Exception {
        GraphNode[][] m = g.getMatrix();
        StringBuilder sb = new StringBuilder();
        sb.append("step=").append(g.getStepCount()).append(" nng=").append(g.getNoNewGrowth() ? 1 : 0)
                .append(" rng=").append(rngState());
        StringBuilder food = new StringBuilder("food=");
        StringBuilder regen = new StringBuilder("regen=");
        for (int i = 0; i < m.length; i++) {
            for (int j = 0; j < m[i].length; j++) {
                if (i + j > 0) { food.append(','); regen.append(','); }
                food.append(m[i][j].getFood());
                regen.append(intField(m[i][j], GraphNode.class, "regenRate"));
            }
        }
        sb.append('\n').append(food).append('\n').append(regen);
        for (int i = 0; i < m.length; i++) {
            for (int j = 0; j < m[i].length; j++) {
                GraphNode n = m[i][j];
                if (n.getNumberOfConnections() == 0) continue;
                sb.append('\n').append(i).append(',').append(j);
                for (int k = 0; k < n.getNumberOfConnections(); k++) {
                    GraphTuple t = n.getConnection(k);
                    GraphNode to = t.getToLocation();
                    sb.append(' ').append(to.getILoc()).append(',').append(to.getJLoc())
                            .append(',').append(t.getHealth()).append(',').append(t.getStartHealth())
                            .append(',').append(t.getReproductionClock()).append(',').append(t.getStartReproductionClock())
                            .append(',').append(t.getMutatePercentage()).append(',').append(t.getFamily())
                            .append(',').append(intField(t, GraphTuple.class, "depthColorIndex"))
                            .append(',').append(String.format("%06x", t.getColor().getRGB() & 0xffffff))
                            .append(',').append(boolField(t, GraphTuple.class, "edge") ? 1 : 0)
                            .append(',').append(t.redundant ? 1 : 0)
                            .append(',').append(t.getCurveDirection())
                            .append(',').append(Math.round(t.getCurveSeverity() * 1e9));
                }
            }
        }
        return sb.toString();
    }

    static long rngState() throws Exception {
        Field f = Random.class.getDeclaredField("seed");
        f.setAccessible(true);
        return ((AtomicLong) f.get(Rng.get())).get();
    }

    static int intField(Object o, Class<?> c, String name) throws Exception {
        Field f = c.getDeclaredField(name);
        f.setAccessible(true);
        return f.getInt(o);
    }

    static boolean boolField(Object o, Class<?> c, String name) throws Exception {
        Field f = c.getDeclaredField(name);
        f.setAccessible(true);
        return f.getBoolean(o);
    }

    static String hash(String s) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 8; i++) sb.append(String.format("%02x", d[i]));
        return sb.toString();
    }

    static String jsonString(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\"";
    }
}

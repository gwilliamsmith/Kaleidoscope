# @kaleidoscope/core

Headless TypeScript port of the Kaleidoscope simulation core (`src/graphvisualizer/Graph.java`,
`GraphNode`, `GraphTuple`, `GraphTupleInfo`). No UI, no DOM, no dependencies. Seeded and
deterministic, and checked step for step against the original Java code.

```ts
import { Simulation } from '@kaleidoscope/core';

const sim = Simulation.create({ rows: 101, cols: 101, seed: 42, settings: { mode: 'depth' } });
sim.refreshSeed();                       // reset + white out + place 1/2/4/8 symmetric seed lines
const diff = sim.step();                 // { added, removed, noNewGrowth }
for (const line of sim.lines()) { /* fromRow, fromCol, toRow, toCol, color (0xRRGGBB), ... */ }
const save = sim.snapshot();             // plain JSON, includes the RNG state
const copy = Simulation.fromSnapshot(save); // continues the exact same run
```

## API

| Java | TypeScript |
| --- | --- |
| `new Graph(...)` + `initializeGrid()` | `Simulation.create({ rows, cols, seed, settings })` |
| `takeStep()` | `step(): StepDiff` |
| `reset()`, `refreshSeed()`, `generateSeeds()` | same names |
| `setMode(int)`, `TRIM`, `CONSUME`, `MUTATE_COLOR`, `MUTATE_HEALTH`, `Canvas.curveEnabled`, `DEPTH_COLOR_INTERVAL`, `seed1/2/4/8` | `settings` / `setSettings()` / `setMode()` |
| `connector(n1, n2, gti)` (PlaceLineEvent) | `connect(r1, c1, r2, c2, info)` |
| `createNewFamily(...)` | `createNewFamily(r1, c1, r2, c2, info)` |
| `GraphTupleInfo.generateRandomGTI` | `randomLineInfo()` |
| `GenerateRandomLineEvent` | `placeRandomLine()` |
| `getNoNewGrowth()` | `noNewGrowth` (true when buildQueue found nothing to grow this step) |
| `nodeIsEdge` / `nodeIsMiddle` (default node colors) | `nodeKind(row, col)`, plus `nodesWhite` after `refreshSeed()` |
| `new Random()` everywhere | `sim.rng`, a bit-exact `java.util.Random` port |

Rows and columns: `row` is Java's `iLoc` (first matrix index), `col` is `jLoc`.

## Storage

Every Java node keeps an ordered list of directed line halves; each undirected line is two
halves with their own health, reproduction clock and depth-color index, and a node's first half
is its "parent line". Nodes touch at most 8 neighbours, so halves are stored in fixed 8-slot
blocks per node across typed arrays (struct of arrays). A 201x201 grid with ~50k lines steps in
about 1 ms on Node 22.

## Golden tests

`npm test` runs the TypeScript core against recorded runs of the Java core.

- `golden/scenarios.json` lists the scenarios (all four growth modes, odd and even grids, every
  seeding path, consume, curves, no-trim, user family lines, random lines).
- `npm run golden` (needs a JDK) copies the original Java sources from `src/graphvisualizer`,
  makes exactly two mechanical rewrites, compiles them with headless stubs for the Swing classes
  (`golden/java/stubs`), runs each scenario, and writes `golden/data/*.json`:
  - `new Random()` becomes `graphvisualizer.Rng.get()` (one shared seeded `java.util.Random`)
  - `Math.random()` becomes `graphvisualizer.Rng.get().nextDouble()`
- Each step compares a hash of the full canonical state: every line half (health, clocks,
  mutation %, family, depth index, color, flags, curve), node food, and the RNG state.
  `golden/data/rng.json` checks the generator itself.

The Java app never seeded its randomness, so "same seed" has to mean "the Java logic drawing from
one seeded `java.util.Random`". The rewrite changes where numbers come from, not the logic or
the distributions.

## Java quirks kept on purpose

The port reproduces these so the golden tests can match. Each one could be fixed later as a
deliberate behaviour change.

- Growth mode never resets a line's reproduction clock, so a ready line reproduces every step.
- One-seed on odd grids uses `nextInt(9)` over 8 cases, so 1 in 9 refreshes places no seed.
- Even grids: the one-seed case never picks the bottom-right diagonal, the two-seed case always
  uses the same diagonal, and eight seeds are never chosen.
- Mutation mode's mutate step skips the edge check the other modes do.
- Seed lines have mutation 0 and family 0, so mutation mode only differs from regular once a
  line with a mutation percentage is placed (e.g. with `createNewFamily`).
- A parent's depth-color index keeps counting after children wrap back to 0.
- `consume` only gives nodes random food when the grid is created; `reset()` keeps node food.

## Divergences from Java

- `outlineGrid` mixes up rows and columns in Java, which only works for square grids. This port
  outlines any rectangle; it is identical to Java when `rows === cols`.
- `generateSeeds` loops forever in Java when no seed count is allowed; here it places nothing.
- `randomLineInfo` clamps the 1-in-4-billion `Integer.MIN_VALUE` health instead of throwing.

## Not ported (UI or app concerns)

Node colors, Camera / picture saving, cycle counters, the event scheduler, family color
gradients, statistics, `getAverageColor`, and `.lsv` file loading.

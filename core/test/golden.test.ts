/**
 * Golden tests: the TypeScript core must reproduce the original Java core step for step.
 * Expected data comes from golden/generate.mjs, which runs the Java sources in src/ on the
 * same seeds. Each step compares a hash of the full canonical state (every line half with
 * health, clocks, colors, family, depth index; node food; and the RNG state).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS helper shared with the Java generator
import { expandScenarios } from '../golden/scenarios.mjs';
import { Simulation } from '../src/index.js';
import type { GrowthMode, SeedCount } from '../src/index.js';

interface Scenario {
  id: string;
  size: number;
  seed: number;
  steps: number;
  mode: GrowthMode;
  trim: boolean;
  consume: boolean;
  mutateColor: boolean;
  mutateHealth: boolean;
  curves: boolean;
  depthColorInterval: number;
  seedCounts: SeedCount[];
  randomLines: number;
  family: [number, number, number, number, number, string, number, number] | null;
}

interface Golden {
  hashes: string[];
  first: string;
  last: string;
}

const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);

/** Mirrors the setup in golden/java/GoldenRunner.java. */
export function buildScenario(s: Scenario): Simulation {
  const sim = Simulation.create({
    rows: s.size,
    cols: s.size,
    seed: s.seed,
    settings: {
      mode: s.mode,
      trim: s.trim,
      consume: s.consume,
      mutateColor: s.mutateColor,
      mutateHealth: s.mutateHealth,
      curves: s.curves,
      depthColorInterval: s.depthColorInterval,
      seedCounts: s.seedCounts,
    },
  });
  sim.refreshSeed();
  if (s.family) {
    const [r1, c1, r2, c2, startHealth, color, mutationPercentage, reproductionClock] = s.family;
    sim.createNewFamily(r1, c1, r2, c2, { startHealth, color: parseInt(color, 16), mutationPercentage, reproductionClock });
  }
  for (let i = 0; i < s.randomLines; i++) sim.placeRandomLine();
  return sim;
}

function firstDiff(expected: string, actual: string): string {
  const e = expected.split('\n');
  const a = actual.split('\n');
  for (let i = 0; i < Math.max(e.length, a.length); i++) {
    if (e[i] !== a[i]) return `line ${i}\n  java: ${e[i]}\n  ts:   ${a[i]}`;
  }
  return 'no textual difference';
}

const scenarios: Scenario[] = expandScenarios();

describe('golden: TypeScript core matches the Java core', () => {
  for (const s of scenarios) {
    it(s.id, () => {
      const golden: Golden = JSON.parse(readFileSync(new URL(`../golden/data/${s.id}.json`, import.meta.url), 'utf8'));
      expect(golden.hashes.length).toBe(s.steps + 1);
      const sim = buildScenario(s);
      let text = sim.canonical();
      if (text !== golden.first) throw new Error(`step 0 differs: ${firstDiff(golden.first, text)}`);
      for (let step = 1; step <= s.steps; step++) {
        sim.step();
        text = sim.canonical();
        if (hash(text) !== golden.hashes[step]) {
          const detail = step === s.steps ? firstDiff(golden.last, text) : 'rerun with a shorter steps count to get a text diff';
          throw new Error(`state differs from Java at step ${step}: ${detail}`);
        }
      }
      expect(text).toBe(golden.last);
    });
  }
});

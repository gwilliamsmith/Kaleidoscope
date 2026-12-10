#!/usr/bin/env node
// Regenerates core/golden/data/*.json by running the ORIGINAL Java core (src/graphvisualizer)
// headlessly. Needs a JDK (javac/java on PATH). Usage: node core/golden/generate.mjs
//
// The Java sources are copied to a temp dir with exactly two mechanical rewrites so a run
// is reproducible from a seed:
//   new Random()   -> graphvisualizer.Rng.get()             (one shared seeded java.util.Random)
//   Math.random()  -> graphvisualizer.Rng.get().nextDouble() (same distribution as Math.random)
// Swing-only classes (Base, Canvas, Camera, FamilyAverageColorGradient, EventScheduler)
// are replaced by the headless stubs in java/stubs.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandScenarios } from './scenarios.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoSrc = join(here, '..', '..', 'src', 'graphvisualizer');
const CORE_FILES = ['Graph', 'GraphNode', 'GraphTuple', 'GraphTupleInfo', 'GrowthMode', 'MyQueue', 'QueueNode', 'GraphNodeColors'];
const MODES = { regular: 0, mutation: 1, depth: 2, growth: 3 };

const work = mkdtempSync(join(tmpdir(), 'kaleido-golden-'));
try {
  const srcDir = join(work, 'src');
  cpSync(join(here, 'java', 'stubs'), srcDir, { recursive: true });
  mkdirSync(join(srcDir, 'graphvisualizer'), { recursive: true });
  for (const f of CORE_FILES) {
    const text = readFileSync(join(repoSrc, `${f}.java`), 'utf8')
      .replace(/new Random\(\)/g, 'graphvisualizer.Rng.get()')
      .replace(/Math\.random\(\)/g, 'graphvisualizer.Rng.get().nextDouble()');
    writeFileSync(join(srcDir, 'graphvisualizer', `${f}.java`), text);
  }
  for (const f of ['GoldenRunner', 'RngGolden']) {
    cpSync(join(here, 'java', `${f}.java`), join(srcDir, 'graphvisualizer', `${f}.java`));
  }
  const sources = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.java')) sources.push(p);
    }
  };
  walk(srcDir);
  const classes = join(work, 'classes');
  execFileSync('javac', ['-nowarn', '-encoding', 'UTF-8', '-d', classes, ...sources], { stdio: 'inherit' });

  const outDir = join(here, 'data');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const javaArgs = ['--add-opens', 'java.base/java.util=ALL-UNNAMED', '-Djava.awt.headless=true', '-cp', classes];
  writeFileSync(join(outDir, 'rng.json'), execFileSync('java', [...javaArgs, 'graphvisualizer.RngGolden'], { encoding: 'utf8' }));
  for (const s of expandScenarios()) {
    const args = [
      `size=${s.size}`, `seed=${s.seed}`, `steps=${s.steps}`, `mode=${MODES[s.mode]}`,
      `trim=${s.trim}`, `consume=${s.consume}`, `mutateColor=${s.mutateColor}`, `mutateHealth=${s.mutateHealth}`,
      `curves=${s.curves}`, `depthColorInterval=${s.depthColorInterval}`, `seedCounts=${s.seedCounts.join(',')}`,
      `randomLines=${s.randomLines}`,
    ];
    if (s.family) args.push(`family=${s.family.join(',')}`);
    const out = execFileSync(
      'java',
      [...javaArgs, 'graphvisualizer.GoldenRunner', ...args],
      { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    writeFileSync(join(outDir, `${s.id}.json`), out);
    process.stdout.write(`${s.id}\n`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

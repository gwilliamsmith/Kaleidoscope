// Expands golden/scenarios.json into one fully-defaulted scenario per seed.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function expandScenarios() {
  const { scenarios } = JSON.parse(readFileSync(join(here, 'scenarios.json'), 'utf8'));
  return scenarios.flatMap((s) =>
    s.seeds.map((seed) => ({
      trim: true,
      consume: false,
      mutateColor: true,
      mutateHealth: true,
      curves: false,
      depthColorInterval: 1,
      seedCounts: [1, 2, 4, 8],
      randomLines: 0,
      family: null,
      ...s,
      seed,
      id: `${s.name}-seed${seed}`,
    })),
  );
}

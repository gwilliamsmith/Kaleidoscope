/**
 * Save/load the full run as a JSON file. Replaces the Java .lsv text format
 * (SaveStateActionListener / LoadStateActionListener).
 *
 * A save holds the run config (seed, size, settings) plus the core's own
 * snapshot, the schedule, camera options and view state. The snapshot is
 * opaque here: the core owns its shape and must include RNG state so a loaded
 * run continues exactly as it would have.
 */
import type { RunConfig } from './types';
import { isScheduledEvent, type ScheduledEvent } from './scheduler';
import type { CameraOptions } from './camera';

export const SAVE_FORMAT = 'kaleidoscope-save';
export const SAVE_VERSION = 1;

export interface SaveFile {
  format: typeof SAVE_FORMAT;
  version: number;
  savedAt: string;
  config: RunConfig;
  stepCount: number;
  snapshot: unknown;
  schedule: ScheduledEvent[];
  camera?: CameraOptions;
  view?: Record<string, unknown>;
}

export class SaveFormatError extends Error {}

export function buildSave(parts: Omit<SaveFile, 'format' | 'version' | 'savedAt'>, now = new Date()): SaveFile {
  return { format: SAVE_FORMAT, version: SAVE_VERSION, savedAt: now.toISOString(), ...parts };
}

export function serializeSave(save: SaveFile): string {
  return JSON.stringify(save);
}

function isRunConfig(x: unknown): x is RunConfig {
  const c = x as RunConfig;
  return (
    !!c &&
    Number.isInteger(c.seed) &&
    c.seed >= 0 &&
    c.seed <= 0xffffffff &&
    Number.isInteger(c.cols) &&
    c.cols > 0 &&
    Number.isInteger(c.rows) &&
    c.rows > 0 &&
    !!c.settings &&
    typeof c.settings === 'object' &&
    !Array.isArray(c.settings)
  );
}

/** Parse and validate. Throws SaveFormatError with a message fit to show the user. */
export function parseSave(text: string): SaveFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SaveFormatError('This file is not valid JSON.');
  }
  const d = data as Partial<SaveFile>;
  if (!d || d.format !== SAVE_FORMAT) throw new SaveFormatError('This is not a Kaleidoscope save file.');
  if (typeof d.version !== 'number' || d.version > SAVE_VERSION)
    throw new SaveFormatError(`This save is from a newer version (v${d.version}). Please update the app.`);
  if (!isRunConfig(d.config)) throw new SaveFormatError('The save file has a missing or invalid run config.');
  if (typeof d.stepCount !== 'number') throw new SaveFormatError('The save file is missing its step count.');
  if (d.snapshot === undefined) throw new SaveFormatError('The save file has no simulation state.');
  const schedule = Array.isArray(d.schedule) ? d.schedule.filter(isScheduledEvent) : [];
  return {
    format: SAVE_FORMAT,
    version: d.version,
    savedAt: typeof d.savedAt === 'string' ? d.savedAt : '',
    config: d.config,
    stepCount: d.stepCount,
    snapshot: d.snapshot,
    schedule,
    camera: d.camera,
    view: d.view,
  };
}

export function saveFileName(save: SaveFile): string {
  return `kaleidoscope-${save.config.seed.toString(16).padStart(8, '0')}-step${save.stepCount}.json`;
}

/** Trigger a browser download of any blob. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSave(save: SaveFile): void {
  downloadBlob(new Blob([serializeSave(save)], { type: 'application/json' }), saveFileName(save));
}

/** Open a file picker and resolve with the chosen file's text, or null if cancelled. */
export function pickTextFile(accept = '.json,.lsv,application/json'): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      resolve(f ? { name: f.name, text: await f.text() } : null);
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

/* ------------------------------------------------------------------ */
/* Legacy .lsv import                                                  */
/* ------------------------------------------------------------------ */

export interface LegacyLine {
  /** Java writes (to i, to j, from i, from j) as stored on GraphNode (iLoc, jLoc). */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  red: number;
  green: number;
  blue: number;
  health: number;
  startHealth: number;
  mutatePercentage: number;
  reproductionClock: number;
  startReproductionClock: number;
  edge: boolean;
  curve: boolean;
  curveDirection: number;
  curveSeverity: number;
}

export interface LegacySave {
  cols: number;
  rows: number;
  /** The two numbers on the first line, as written. */
  header: [number, number];
  globals: {
    spacing?: number;
    pointSize?: number;
    stepCount?: number;
    stepTime?: number;
    zoomLevel?: number;
    cycleBase?: number;
    cycleCount?: number;
    trim?: boolean;
    mutateColor?: boolean;
    mutateHealth?: boolean;
    growthMode?: number;
  };
  /** Unique lines (each Java line is written once per end). */
  lines: LegacyLine[];
  /** Every row as written: one directed half per row, in the Java node and connection order. */
  halves: LegacyLine[];
}

const GLOBAL_KEYS: Record<string, [keyof LegacySave['globals'], 'int' | 'bool']> = {
  Spacing: ['spacing', 'int'],
  'Point size': ['pointSize', 'int'],
  'Step count': ['stepCount', 'int'],
  'Step time': ['stepTime', 'int'],
  'Zoom level': ['zoomLevel', 'int'],
  'Cycle base': ['cycleBase', 'int'],
  'Cycle count': ['cycleCount', 'int'],
  Trim: ['trim', 'bool'],
  'Mutate Color': ['mutateColor', 'bool'],
  'Mutate Health': ['mutateHealth', 'bool'],
  'Growth Type': ['growthMode', 'int'],
};

/**
 * Parse a Java .lsv file into neutral data. The Java writer records each line
 * once per endpoint node, so duplicates are removed here.
 *
 * GUESS: the first header number is columns and the second rows, following
 * LoadStateActionListener.loadGridSize (SaveState writes matrix.length first).
 * The core still has to turn `lines` into its own state; .lsv holds no seed
 * or RNG state, so an imported run won't be reproducible from a share link.
 */
export function parseLsv(text: string): LegacySave {
  const rows = text.split(/\r?\n/);
  const header = rows[0]?.trim().split(/\s+/).map(Number);
  if (!header || header.length < 2 || header.some((n) => !Number.isInteger(n) || n <= 0))
    throw new SaveFormatError('This .lsv file has an invalid grid size line.');
  const globals: LegacySave['globals'] = {};
  let i = 1;
  for (; i < rows.length; i++) {
    const m = /^([^:]+):(.*)$/.exec(rows[i]);
    if (!m) break;
    const def = GLOBAL_KEYS[m[1]];
    if (!def) continue;
    const v = m[2].trim();
    (globals as Record<string, unknown>)[def[0]] = def[1] === 'bool' ? v === 'true' : Number(v);
  }
  const seen = new Set<string>();
  const lines: LegacyLine[] = [];
  const halves: LegacyLine[] = [];
  for (; i < rows.length; i++) {
    const t = rows[i].trim().split(/\s+/);
    if (t.length < 16) continue;
    const n = t.map(Number);
    const [x1, y1, x2, y2] = n;
    const line: LegacyLine = {
      x1,
      y1,
      x2,
      y2,
      red: n[4],
      green: n[5],
      blue: n[6],
      health: n[7],
      startHealth: n[8],
      mutatePercentage: n[9],
      reproductionClock: n[10],
      startReproductionClock: n[11],
      edge: t[12] === 'true',
      curve: t[13] === 'true',
      curveDirection: n[14],
      curveSeverity: n[15],
    };
    halves.push(line);
    const key = [x1, y1, x2, y2].join(',');
    const rev = [x2, y2, x1, y1].join(',');
    if (seen.has(key) || seen.has(rev)) continue;
    seen.add(key);
    lines.push(line);
  }
  return { cols: header[0], rows: header[1], header: [header[0], header[1]], globals, lines, halves };
}

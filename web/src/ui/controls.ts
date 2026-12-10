import { MAX_SPEED, type App } from '../app';
import { randomSeed } from '../features';
import { DEFAULT_SETTINGS, type GrowthMode, type RunConfig, type SeedCount } from '../sim';

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

/**
 * Speed slider is logarithmic: 0..99 maps to 0.5..10,000 steps per second and
 * the far right (100) is "Max": as many steps as fit in each frame.
 */
const MIN_SPS = 0.5;
const MAX_SPS = 10_000;
const sliderToSpeed = (v: number) => (v >= 100 ? MAX_SPEED : MIN_SPS * Math.pow(MAX_SPS / MIN_SPS, v / 99));
const speedToSlider = (s: number) =>
  s >= MAX_SPEED ? 100 : Math.min(99, (99 * Math.log(s / MIN_SPS)) / Math.log(MAX_SPS / MIN_SPS));

/**
 * Wire the side panel. `startRun` should go through Features.startRun so
 * per-run state (auto-capture cooldown) resets too.
 */
export function mountControls(app: App, startRun: (config: RunConfig) => void): void {
  const play = $<HTMLButtonElement>('play');
  const speed = $<HTMLInputElement>('speed');
  const speedOut = $<HTMLOutputElement>('speed-out');
  const mode = $<HTMLSelectElement>('mode');
  const seed = $<HTMLInputElement>('seed');
  const seedCount = $<HTMLSelectElement>('seed-count');
  const rows = $<HTMLInputElement>('rows');
  const cols = $<HTMLInputElement>('cols');
  const crop = $<HTMLInputElement>('crop');

  const syncInputsFromConfig = () => {
    const c = app.config;
    mode.value = c.settings.mode ?? DEFAULT_SETTINGS.mode;
    seed.value = String(c.seed);
    const counts = c.settings.seedCounts;
    seedCount.value = counts && counts.length === 1 ? String(counts[0]) : 'any';
    rows.value = String(c.rows);
    cols.value = String(c.cols);
  };

  const formConfig = (): RunConfig => {
    const settings = { ...app.config.settings, mode: mode.value as GrowthMode };
    if (seedCount.value === 'any') delete settings.seedCounts;
    else settings.seedCounts = [Number(seedCount.value) as SeedCount];
    return {
      seed: clampInt(seed.value, 0, 0xffffffff, app.config.seed),
      rows: clampInt(rows.value, 10, 1000, app.config.rows),
      cols: clampInt(cols.value, 10, 1000, app.config.cols),
      settings,
    };
  };

  const reseed = () => startRun({ ...formConfig(), seed: randomSeed() });
  const restart = () => startRun(formConfig());

  play.addEventListener('click', () => app.toggle());
  $('step').addEventListener('click', () => {
    app.pause();
    app.stepOnce();
  });
  speed.addEventListener('input', () => app.setSpeed(sliderToSpeed(Number(speed.value))));
  mode.addEventListener('change', () => app.setMode(mode.value as GrowthMode));
  $('reseed').addEventListener('click', reseed);
  $('restart').addEventListener('click', restart);
  $('zoom-in').addEventListener('click', () => app.renderer.zoomCenter(1.25));
  $('zoom-out').addEventListener('click', () => app.renderer.zoomCenter(0.8));
  $('fit').addEventListener('click', () => app.renderer.fit());
  $('export').addEventListener('click', async () => {
    const step = app.sim.stepCount;
    const blob = await app.toBlob({ cropToPattern: crop.checked });
    downloadBlob(blob, `kaleidoscope-${app.config.seed}-${app.sim.mode}-step${step}.png`);
  });

  // Keyboard shortcuts (ignored while typing in a field).
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case ' ': app.toggle(); break;
      case 's': case 'S': case '.': app.pause(); app.stepOnce(); break;
      case 'r': case 'R': reseed(); break;
      case 'f': case 'F': app.renderer.fit(); break;
      case '+': case '=': app.renderer.zoomCenter(1.25); break;
      case '-': case '_': app.renderer.zoomCenter(0.8); break;
      default: return;
    }
    e.preventDefault();
  });

  // Stats + button state.
  const statStep = $('stat-step');
  const statLines = $('stat-lines');
  const statDirty = $('stat-dirty');
  let lastSim = app.sim;
  const refresh = () => {
    if (app.sim !== lastSim) {
      lastSim = app.sim;
      syncInputsFromConfig();
    }
    play.textContent = app.isRunning() ? 'Pause' : 'Play';
    const target = app.speed >= MAX_SPEED ? 'Max' : `${formatSpeed(app.speed)} steps/s`;
    // Show the measured rate when it falls short of the setting.
    speedOut.textContent =
      app.isRunning() && app.actualSpeed > 0 && app.actualSpeed < app.speed * 0.9
        ? `${target} (${formatSpeed(app.actualSpeed)}/s actual)`
        : target;
    statStep.textContent = String(app.sim.stepCount);
    statLines.textContent = String(app.renderer.lineCount);
    statDirty.textContent = String(app.renderer.lastDirtyCells);
  };
  app.onChange(refresh);

  speed.value = String(Math.round(speedToSlider(app.speed)));
  syncInputsFromConfig();
  refresh();
}

/** Mouse/touch: drag to pan, wheel or pinch to zoom, double-click to fit. */
export function mountCanvasInput(app: App): void {
  const canvas = app.renderer.canvas;
  const r = app.renderer;
  const cellOut = $('stat-cell');
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;

  const local = (e: { clientX: number; clientY: number }) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    canvas.classList.add('dragging');
    if (pointers.size === 2) pinchDist = distance([...pointers.values()]);
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);
    const cell = r.cellAt(p.x, p.y);
    cellOut.textContent = cell ? `(${cell.col}, ${cell.row})` : '–';
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      r.panBy(p.x - prev.x, p.y - prev.y);
    } else if (pointers.size === 2) {
      const pts = [...pointers.values()];
      const d = distance(pts);
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      if (pinchDist > 0) r.zoomAt(d / pinchDist, mid.x, mid.y);
      pinchDist = d;
    }
  });
  const end = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (pointers.size === 0) canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => (cellOut.textContent = '–'));
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const p = local(e);
      // Trackpad pinch arrives as ctrl+wheel with small deltas.
      const k = e.ctrlKey ? 0.01 : 0.0015;
      r.zoomAt(Math.exp(-e.deltaY * k), p.x, p.y);
    },
    { passive: false },
  );
  canvas.addEventListener('dblclick', () => r.fit());
  new ResizeObserver(() => r.invalidateView()).observe(canvas);
}

function distance(pts: { x: number; y: number }[]): number {
  return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
}

function clampInt(v: string, lo: number, hi: number, fallback: number): number {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}

function formatSpeed(s: number): string {
  return s < 10 ? s.toFixed(1) : Math.round(s).toLocaleString('en-US');
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

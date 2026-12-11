import { MAX_SPEED, type App, type Symmetry } from '../app';
import { randomSeed } from '../features';
import { DARK_OVERLAY_COLORS, DEFAULT_OVERLAY_COLORS, drawOverlay, type Cell, type OverlayColors, type OverlayState } from '../render/overlay';
import { DEFAULT_SETTINGS, type GrowthMode, type LineInfo, type RunConfig, type SeedCount, type SimSettings } from '../sim';
import { loadPrefs, savePrefs } from '../prefs';
import { densityColor, foodColor, terrainColor } from '../evolution';
import type { GroundMode } from '../render/ground';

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

export type Tool = 'pan' | 'draw';

/** UI state shared by the panel, the canvas input and the overlay. */
export class UiState {
  tool: Tool = 'pan';
  overlay: OverlayState = { showNodes: true, drawMode: false, hover: null, anchor: null, mirrors: [] };
  overlayColors: OverlayColors = DARK_OVERLAY_COLORS;
  /** Set while waiting for the user to click a node (scheduler "Pick on grid"). */
  pick: ((cell: Cell | null) => void) | null = null;
  private readonly listeners = new Set<() => void>();
  onChange(fn: () => void): void {
    this.listeners.add(fn);
  }
  emit(): void {
    for (const l of this.listeners) l();
  }
}

/**
 * Wire the side panel and toolbar. `startRun` should go through
 * Features.startRun so per-run state (auto-capture cooldown) resets too.
 */
export function mountControls(
  app: App,
  ui: UiState,
  startRun: (config: RunConfig) => void,
  saveState?: () => void,
): void {
  const prefs = loadPrefs();
  const root = $('app');
  const play = $<HTMLButtonElement>('play');
  const playLabel = $('play-label');
  const playIcon = play.querySelector('.play-icon') as HTMLElement;
  const speed = $<HTMLInputElement>('speed');
  const speedOut = $<HTMLOutputElement>('speed-out');
  const mode = $('mode');
  const seed = $<HTMLInputElement>('seed');
  const seedCountBoxes = [...$('seed-counts').querySelectorAll<HTMLInputElement>('input')];
  const rows = $<HTMLInputElement>('rows');
  const cols = $<HTMLInputElement>('cols');
  const crop = $<HTMLInputElement>('crop');
  const tool = $('tool');
  const nodesBtn = $<HTMLButtonElement>('nodes');
  const undoBtn = $<HTMLButtonElement>('undo');
  const editedNote = $('edited-note');
  const zoomLabel = $<HTMLOutputElement>('zoom-out-label');
  const curves = $<HTMLInputElement>('set-curves');
  const mutationRate = $<HTMLInputElement>('mutation-rate');
  const mutationRateOut = $<HTMLOutputElement>('mutation-rate-out');
  const depthInterval = $<HTMLSelectElement>('set-depth-interval');
  const lineScale = $<HTMLInputElement>('line-scale');
  const lineScaleOut = $<HTMLOutputElement>('line-scale-out');
  const showUserEdges = $<HTMLInputElement>('show-user-edges');
  const exportScale = $<HTMLSelectElement>('export-scale');
  const exportSize = $<HTMLOutputElement>('export-size');
  const brushCycle = $<HTMLInputElement>('brush-cycle');
  const brushHealth = $<HTMLInputElement>('brush-health');
  const cyclesWrap = $('stat-cycles-wrap');
  const cyclesOut = $('stat-cycles');
  const rules: [string, keyof SimSettings][] = [
    ['set-trim', 'trim'],
    ['set-mutate-color', 'mutateColor'],
    ['set-mutate-health', 'mutateHealth'],
    ['set-consume', 'consume'],
  ];

  // Theme: remembered per browser, dark by default (guess).
  const applyTheme = (theme: string) => {
    document.documentElement.dataset.theme = theme;
    $('theme').textContent = theme === 'dark' ? '☀︎' : '☾';
    const css = getComputedStyle(document.documentElement);
    const dark = theme === 'dark';
    app.renderer.stageColor = css.getPropertyValue('--stage').trim() || '#12141b';
    app.renderer.setCanvasTheme(dark, css.getPropertyValue('--grid').trim() || (dark ? '#07080b' : '#ffffff'));
    ui.overlayColors = dark ? DARK_OVERLAY_COLORS : DEFAULT_OVERLAY_COLORS;
    app.renderer.invalidateView();
  };
  applyTheme(localStorage.getItem('kaleidoscope.theme') ?? 'dark');
  $('theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('kaleidoscope.theme', next);
    applyTheme(next);
  });

  // Toast for app.notify (scheduler events, warnings).
  const toast = $('toast');
  let toastTimer = 0;
  app.notify = (msg: string) => {
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.hidden = true), 3000);
  };

  const togglePanel = () => {
    root.classList.toggle('panel-hidden');
    // The canvas resizes after the grid transition.
    setTimeout(() => app.renderer.invalidateView(), 220);
  };

  const setTool = (t: Tool) => {
    ui.tool = t;
    ui.overlay.drawMode = t === 'draw';
    if (t !== 'draw') {
      ui.overlay.anchor = null;
      ui.overlay.mirrors = [];
    }
    ui.emit();
  };

  const syncInputsFromConfig = () => {
    const c = app.config;
    seed.value = String(c.seed);
    const counts = c.settings.seedCounts ?? DEFAULT_SETTINGS.seedCounts;
    for (const b of seedCountBoxes) b.checked = counts.includes(Number(b.value) as SeedCount);
    rows.value = String(c.rows);
    cols.value = String(c.cols);
  };

  const formConfig = (): RunConfig => {
    const settings = { ...app.config.settings, mode: app.sim.mode };
    const counts = seedCountBoxes.filter((b) => b.checked).map((b) => Number(b.value) as SeedCount);
    if (counts.length === 0 || counts.length === 4) delete settings.seedCounts;
    else settings.seedCounts = counts;
    return {
      seed: clampInt(seed.value, 0, 0xffffffff, app.config.seed),
      rows: clampInt(rows.value, 10, 1000, app.config.rows),
      cols: clampInt(cols.value, 10, 1000, app.config.cols),
      settings,
    };
  };

  const begin = (config: RunConfig) => {
    savePrefs({ rows: config.rows, cols: config.cols, settings: config.settings });
    startRun(config);
  };
  const reseed = () => begin({ ...formConfig(), seed: randomSeed() });
  const restart = () => begin(formConfig());
  const saveSettings = () => savePrefs({ settings: app.config.settings });
  const undo = () => {
    if (app.undo()) {
      ui.overlay.anchor = null;
      ui.overlay.mirrors = [];
      ui.emit();
    }
  };

  play.addEventListener('click', () => app.toggle());
  $('step').addEventListener('click', () => {
    app.pause();
    app.stepOnce();
  });
  speed.addEventListener('input', () => {
    app.setSpeed(sliderToSpeed(Number(speed.value)));
    savePrefs({ speed: app.speed });
  });
  for (const b of mode.querySelectorAll<HTMLButtonElement>('button')) {
    b.addEventListener('click', () => {
      app.setMode(b.dataset.value as GrowthMode);
      saveSettings();
    });
  }
  for (const b of tool.querySelectorAll<HTMLButtonElement>('button')) {
    b.addEventListener('click', () => setTool(b.dataset.value as Tool));
  }
  for (const [id, key] of rules) {
    const el = $<HTMLInputElement>(id);
    el.addEventListener('change', () => {
      app.setSettings({ [key]: el.checked });
      saveSettings();
      if (key === 'consume') app.notify?.('Consume takes effect when you restart the run.');
    });
  }
  mutationRate.addEventListener('input', () => {
    app.setMutationRate(Math.round((MUTATION_STEPS[Number(mutationRate.value)] ?? 0) * 200));
    saveSettings();
  });
  curves.addEventListener('change', () => {
    app.setSettings({ curves: curves.checked });
    saveSettings();
  });
  depthInterval.addEventListener('change', () => {
    app.setSettings({ depthColorInterval: Number(depthInterval.value) });
    saveSettings();
  });
  // Seed symmetry: kept in the run config; used by the next New seed / Restart / Add seeds.
  for (const b of seedCountBoxes) {
    b.addEventListener('change', () => {
      if (!seedCountBoxes.some((x) => x.checked)) {
        b.checked = true;
        app.notify?.('Keep at least one seed pattern.');
        return;
      }
      const counts = seedCountBoxes.filter((x) => x.checked).map((x) => Number(x.value) as SeedCount);
      app.setSettings({ seedCounts: counts });
      saveSettings();
    });
  }
  $('add-seeds').addEventListener('click', () => app.addSeeds());

  // Cycle length (Java CustomLineForm "Cycle Base?"): the brush health becomes the cycle length.
  const syncCycle = () => app.setCycleBase(brushCycle.checked ? clampInt(brushHealth.value, 1, 100000, 50) : 0);
  brushCycle.addEventListener('change', syncCycle);
  brushHealth.addEventListener('change', () => {
    if (brushCycle.checked) syncCycle();
  });

  // View: line thickness and user-placed edge lines.
  const applyLineScale = () => {
    const v = Number(lineScale.value) / 100;
    app.renderer.lineScale = v;
    lineScaleOut.textContent = `${Math.round(v * 100)}%`;
  };
  lineScale.value = String(Math.round((prefs.lineScale ?? 1) * 100));
  applyLineScale();
  lineScale.addEventListener('input', () => {
    applyLineScale();
    savePrefs({ lineScale: app.renderer.lineScale });
  });
  showUserEdges.checked = prefs.showUserEdges ?? true;
  app.renderer.showUserEdges = showUserEdges.checked;
  showUserEdges.addEventListener('change', () => {
    app.renderer.showUserEdges = showUserEdges.checked;
    savePrefs({ showUserEdges: showUserEdges.checked });
  });
  if (typeof prefs.showNodes === 'boolean') ui.overlay.showNodes = prefs.showNodes;
  if (typeof prefs.speed === 'number' && prefs.speed > 0) app.setSpeed(prefs.speed);

  // Export resolution (replaces Java's "Calculate grid size": any size, sharp).
  if (prefs.exportScale && [1, 2, 4, 8].includes(prefs.exportScale)) exportScale.value = String(prefs.exportScale);
  const updateExportSize = () => {
    const k = Number(exportScale.value);
    const p = app.renderer.cellPitch;
    const w = (app.sim.cols - 1) * p * k;
    const h = (app.sim.rows - 1) * p * k;
    exportSize.textContent = `${w.toLocaleString('en-US')} × ${h.toLocaleString('en-US')} px`;
  };
  exportScale.addEventListener('change', () => {
    updateExportSize();
    savePrefs({ exportScale: Number(exportScale.value) });
  });

  // Draw card fields are remembered too.
  const brushIds = ['brush-color', 'brush-symmetry', 'brush-health', 'brush-clock', 'brush-mutation', 'brush-edge'];
  for (const id of brushIds) {
    const el = $<HTMLInputElement>(id);
    const v = prefs.brush?.[id];
    if (typeof v === 'boolean' && el.type === 'checkbox') el.checked = v;
    else if (typeof v === 'string' && el.type !== 'checkbox') el.value = v;
    el.addEventListener('change', () => {
      const brush: Record<string, string | boolean> = {};
      for (const k of brushIds) {
        const e = $<HTMLInputElement>(k);
        brush[k] = e.type === 'checkbox' ? e.checked : e.value;
      }
      savePrefs({ brush });
    });
  }
  $('reseed').addEventListener('click', reseed);
  $('restart').addEventListener('click', restart);
  $('undo').addEventListener('click', undo);
  $('clear').addEventListener('click', () => {
    app.clearGrid();
    setTool('draw');
  });
  $('zoom-in').addEventListener('click', () => app.renderer.zoomCenter(1.25));
  $('zoom-out').addEventListener('click', () => app.renderer.zoomCenter(0.8));
  $('fit').addEventListener('click', () => app.renderer.fit());
  $('toggle-panel').addEventListener('click', togglePanel);
  const toggleNodes = () => {
    ui.overlay.showNodes = !ui.overlay.showNodes;
    savePrefs({ showNodes: ui.overlay.showNodes });
    ui.emit();
  };
  nodesBtn.addEventListener('click', toggleNodes);

  // Ground layer: colour nodes by Evolution terrain or food.
  const groundSel = $<HTMLSelectElement>('ground');
  const groundLegend = $('ground-legend');
  const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
  // Density: lines per node averaged over the node and its 8 neighbours (works in every mode).
  const DENSITY_TOP = 4;
  let densityGrid: Float32Array | null = null;
  let densityStep = -1;
  let densitySim: unknown = null;
  const densitySample = (row: number, col: number): number => {
    const sim = app.sim;
    const rows = sim.rows;
    const cols = sim.cols;
    if (!densityGrid || densityGrid.length !== rows * cols || densityStep !== sim.stepCount || densitySim !== sim || (row === 0 && col === 0)) {
      const raw = new Float32Array(rows * cols);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) raw[r * cols + c] = sim.linesAt(r, c);
      const out = new Float32Array(rows * cols);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          let sum = 0;
          let n = 0;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              const rr = r + dr;
              const cc = c + dc;
              if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
              sum += raw[rr * cols + cc];
              n++;
            }
          }
          out[r * cols + c] = sum / n / DENSITY_TOP;
        }
      }
      densityGrid = out;
      densityStep = sim.stepCount;
      densitySim = sim;
    }
    return densityGrid[row * sim.cols + col];
  };
  const setGround = (mode: GroundMode) => {
    groundSel.value = mode;
    if (mode === 'off') ui.overlay.ground = undefined;
    else if (mode === 'terrain') ui.overlay.ground = { mode, sample: (r, c) => app.sim.terrainAt(r, c), color: terrainColor };
    else if (mode === 'food') ui.overlay.ground = { mode, sample: (r, c) => { const f = app.sim.evoFoodAt(r, c); return f == null ? null : f / app.sim.evoFoodTop; }, color: foodColor };
    else ui.overlay.ground = { mode, sample: densitySample, color: densityColor };
    groundLegend.hidden = mode === 'off';
    if (mode !== 'off') {
      const col = mode === 'terrain' ? terrainColor : mode === 'food' ? foodColor : densityColor;
      groundLegend.querySelector('i')!.setAttribute('style', `background:linear-gradient(90deg,${hex(col(0))},${hex(col(0.5))},${hex(col(1))})`);
      groundLegend.querySelector('.lo')!.textContent = mode === 'terrain' ? 'barren' : mode === 'food' ? 'empty' : '0';
      groundLegend.querySelector('.hi')!.textContent = mode === 'terrain' ? 'rich' : mode === 'food' ? 'full' : `${DENSITY_TOP}+`;
    }
    savePrefs({ ground: mode });
    app.renderer.invalidateView();
  };
  groundSel.addEventListener('change', () => setGround(groundSel.value as GroundMode));
  const GROUND_CYCLE: GroundMode[] = ['off', 'terrain', 'food', 'density'];
  const cycleGround = () => setGround(GROUND_CYCLE[(GROUND_CYCLE.indexOf(groundSel.value as GroundMode) + 1) % GROUND_CYCLE.length]);
  setGround(loadPrefs().ground ?? 'off');
  $('export').addEventListener('click', async () => {
    const step = app.sim.stepCount;
    const blob = await app.toBlob({ cropToPattern: crop.checked, scale: Number(exportScale.value) });
    downloadBlob(blob, `kaleidoscope-${app.config.seed}-${app.sim.mode}-step${step}.png`);
  });

  // Keyboard shortcuts (ignored while typing in a field).
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('input:not([type=range]):not([type=checkbox]), select, textarea')) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
      undo();
      e.preventDefault();
      return;
    }
    // Java: Ctrl+S saved the state.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && saveState) {
      saveState();
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case ' ': app.toggle(); break;
      case 's': case 'S': case '.': case 'ArrowRight': app.pause(); app.stepOnce(); break;
      case 'r': case 'R': reseed(); break;
      case 'f': case 'F': app.renderer.fit(); break;
      case '+': case '=': case 'q': case 'Q': app.renderer.zoomCenter(1.25); break;
      case '-': case '_': case 'a': case 'A': app.renderer.zoomCenter(0.8); break;
      case 'd': case 'D': setTool(ui.tool === 'draw' ? 'pan' : 'draw'); break;
      case 'v': case 'V': setTool('pan'); break;
      case 'g': case 'G': toggleNodes(); break;
      case 't': case 'T': cycleGround(); break;
      case '[': togglePanel(); break;
      case 'Escape':
        if (ui.pick) {
          const done = ui.pick;
          ui.pick = null;
          app.renderer.canvas.classList.remove('picking');
          done(null);
          break;
        }
        if (!ui.overlay.anchor) return;
        ui.overlay.anchor = null;
        ui.overlay.mirrors = [];
        ui.emit();
        break;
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
    const running = app.isRunning();
    playLabel.textContent = running ? 'Pause' : 'Play';
    playIcon.textContent = running ? '❚❚' : '▶';
    const target = app.speed >= MAX_SPEED ? 'Max' : `${formatSpeed(app.speed)} steps/s`;
    // Show the measured rate when it falls short of the setting.
    speedOut.textContent =
      running && app.actualSpeed > 0 && app.actualSpeed < app.speed * 0.9
        ? `${target} (${formatSpeed(app.actualSpeed)}/s actual)`
        : target;
    for (const b of mode.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-checked', String(b.dataset.value === app.sim.mode));
    }
    for (const [id, key] of rules) $<HTMLInputElement>(id).checked = Boolean(app.sim.settings[key]);
    curves.checked = app.sim.settings.curves;
    const pct = app.sim.settings.mutationRate / 200;
    mutationRate.value = String(nearestStep(pct));
    mutationRateOut.textContent = `${formatPct(pct)}${app.sim.mode === 'mutation' || app.sim.mode === 'evolution' ? '' : ' (Mutation and Evolve modes)'}`;
    depthInterval.value = String(app.sim.settings.depthColorInterval);
    if (brushCycle.checked && app.cycleBase === 0) queueMicrotask(syncCycle);
    cyclesWrap.hidden = app.cycleBase <= 0;
    if (app.cycleBase > 0) cyclesOut.textContent = app.cycles.toLocaleString();
    updateExportSize();
    statStep.textContent = app.sim.stepCount.toLocaleString();
    statLines.textContent = app.renderer.lineCount.toLocaleString();
    statDirty.textContent = app.renderer.lastDirtyCells.toLocaleString();
    undoBtn.disabled = !app.canUndo;
    editedNote.hidden = !app.edited;
  };
  app.onChange(refresh);

  const refreshUi = () => {
    for (const b of tool.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-checked', String(b.dataset.value === ui.tool));
    }
    nodesBtn.setAttribute('aria-pressed', String(ui.overlay.showNodes));
    app.renderer.canvas.classList.toggle('draw', ui.tool === 'draw');
    app.renderer.invalidateView();
  };
  ui.onChange(refreshUi);

  // Zoom readout, updated after each present.
  const renderer = app.renderer;
  const prevOverlay = renderer.overlay;
  renderer.overlay = (ctx) => {
    prevOverlay?.(ctx);
    const px = renderer.cellPitch * renderer.view.scale;
    zoomLabel.textContent = `${px < 10 ? px.toFixed(1) : Math.round(px)} px`;
  };

  // Keep fitted grids clear of the floating toolbar and HUD.
  app.renderer.fitInsets = { top: 60, right: 0, bottom: 52, left: 0 };

  speed.value = String(Math.round(speedToSlider(app.speed)));
  syncInputsFromConfig();
  refresh();
  refreshUi();
}

/** Line settings for drawn lines, read from the Draw card. */
export function brushInfo(): { info: LineInfo; symmetry: Symmetry } {
  const color = Number.parseInt($<HTMLInputElement>('brush-color').value.slice(1), 16) || 0;
  return {
    info: {
      startHealth: clampInt($<HTMLInputElement>('brush-health').value, 1, 100000, 50),
      reproductionClock: clampInt($<HTMLInputElement>('brush-clock').value, 1, 100000, 1),
      mutationPercentage: Math.round(clampNum($<HTMLInputElement>('brush-mutation').value, 0, 100, 0) * 200),
      color,
      edge: $<HTMLInputElement>('brush-edge').checked,
    },
    symmetry: Number($<HTMLSelectElement>('brush-symmetry').value) as Symmetry,
  };
}

/**
 * Mouse/touch on the canvas.
 * Pan tool: drag to pan. Draw tool: click a node, then click or drag through
 * neighbours to lay lines (right or middle drag pans). Both: wheel or pinch
 * zooms, double-click fits (pan tool).
 */
export function mountCanvasInput(app: App, ui: UiState): void {
  const canvas = app.renderer.canvas;
  const r = app.renderer;
  const cellOut = $('stat-cell');
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  /** Pointer that is drawing (left button in draw mode). */
  let drawPointer: number | null = null;
  let strokeEdits = 0;
  let pressedOnAnchor = false;
  let movedSincePress = false;

  r.overlay = (ctx) => drawOverlay(ctx, r, ui.overlay, ui.overlayColors);

  const local = (e: { clientX: number; clientY: number }) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const setAnchor = (c: Cell | null) => {
    ui.overlay.anchor = c;
    ui.overlay.mirrors = c ? app.mirrorsOf(c, brushInfo().symmetry).slice(1) : [];
    r.invalidateView();
  };

  /** Lay lines from the anchor toward `target`, one neighbour at a time. */
  const drawTo = (target: Cell) => {
    if (!ui.overlay.anchor) return;
    let a: Cell = ui.overlay.anchor;
    const { info, symmetry } = brushInfo();
    while (a.row !== target.row || a.col !== target.col) {
      const next: Cell = { row: a.row + Math.sign(target.row - a.row), col: a.col + Math.sign(target.col - a.col) };
      if (strokeEdits === 0) app.beginEdit();
      strokeEdits++;
      app.drawLine(a, next, info, symmetry);
      a = next;
    }
    setAnchor(a);
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    if (ui.pick && e.button === 0) {
      const done = ui.pick;
      ui.pick = null;
      canvas.classList.remove('picking');
      done(r.cellAt(p.x, p.y));
      return;
    }
    if (ui.tool === 'draw' && e.button === 0 && pointers.size === 0) {
      const cell = r.cellAt(p.x, p.y);
      if (!cell) return;
      drawPointer = e.pointerId;
      strokeEdits = 0;
      movedSincePress = false;
      const a = ui.overlay.anchor;
      pressedOnAnchor = !!a && a.row === cell.row && a.col === cell.col;
      if (a && !pressedOnAnchor && isNeighbour(a, cell)) drawTo(cell);
      else if (!pressedOnAnchor) setAnchor(cell);
      return;
    }
    pointers.set(e.pointerId, p);
    canvas.classList.add('dragging');
    if (pointers.size === 2) pinchDist = distance([...pointers.values()]);
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);
    const cell = r.cellAt(p.x, p.y);
    if (cell) {
      const t = app.sim.terrainAt(cell.row, cell.col);
      const f = app.sim.evoFoodAt(cell.row, cell.col);
      cellOut.textContent = `${cell.col}, ${cell.row} · ${app.sim.linesAt(cell.row, cell.col)} lines` + (t == null ? '' : ` · ground ${Math.round(t * 100)}%`) + (f == null ? '' : ` · food ${f.toFixed(1)}`);
    } else cellOut.textContent = '–';
    const h = ui.overlay.hover;
    if ((h?.row !== cell?.row || h?.col !== cell?.col) && (ui.tool === 'draw' || ui.overlay.showNodes || ui.pick)) {
      ui.overlay.hover = cell;
      r.invalidateView();
    }
    if (e.pointerId === drawPointer) {
      const a = ui.overlay.anchor;
      if (cell && a && (cell.row !== a.row || cell.col !== a.col)) {
        movedSincePress = true;
        drawTo(cell);
      }
      return;
    }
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
    if (e.pointerId === drawPointer) {
      drawPointer = null;
      // Clicking the start node again without drawing ends the chain.
      if (pressedOnAnchor && !movedSincePress) setAnchor(null);
      return;
    }
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (pointers.size === 0) canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => {
    cellOut.textContent = '–';
    if (ui.overlay.hover) {
      ui.overlay.hover = null;
      r.invalidateView();
    }
  });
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
  canvas.addEventListener('dblclick', () => {
    if (ui.tool === 'pan') r.fit();
  });
  // Symmetry changes move the mirror markers.
  $('brush-symmetry').addEventListener('change', () => setAnchor(ui.overlay.anchor));
  // A new run or undo invalidates the anchor if it fell off the grid.
  app.onChange(() => {
    const a = ui.overlay.anchor;
    if (a && (a.row >= app.sim.rows || a.col >= app.sim.cols)) setAnchor(null);
  });
  new ResizeObserver(() => r.invalidateView()).observe(canvas);
}

function isNeighbour(a: Cell, b: Cell): boolean {
  return Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col)) === 1;
}

/** Mutation rate slider stops, in percent per reproduction. */
const MUTATION_STEPS = [0, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 35, 50, 75, 100];

function nearestStep(pct: number): number {
  let best = 0;
  for (let i = 1; i < MUTATION_STEPS.length; i++) {
    if (Math.abs(MUTATION_STEPS[i] - pct) < Math.abs(MUTATION_STEPS[best] - pct)) best = i;
  }
  return best;
}

function formatPct(p: number): string {
  return `${p < 1 && p > 0 ? p.toFixed(2).replace(/0$/, '') : Math.round(p * 10) / 10}%`;
}

function clampNum(v: string, lo: number, hi: number, fallback: number): number {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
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

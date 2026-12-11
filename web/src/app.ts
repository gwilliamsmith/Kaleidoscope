/**
 * App controller: owns the simulation, the renderer and the run loop.
 * UI code and the add-on features (save/share, auto-capture, scheduler) talk
 * to this object instead of to each other. Implements the features' AppHandle.
 */
import type { AppHandle } from './features';
import type { LegacySave } from './features/save';
import { createRun, Simulation, watchMutations, type GrowthMode, type LineInfo, type RunConfig, type SimSettings, type SimSnapshot, type StepDiff } from './sim';
import { Renderer, type View } from './render/renderer';

export type StepListener = (sim: Simulation, diff: StepDiff) => void;

/**
 * Stepping gets a time budget per animation frame and stops early when it runs
 * out, so any speed keeps the page responsive. The budget adapts: it shrinks when
 * frames run late (the browser needs the rest of the frame to composite) and
 * creeps back up while they're on time, settling near the most the display's
 * refresh rate allows.
 */
const MIN_BUDGET_MS = 2;
/** Most of a frame that stepping may take. */
const MAX_BUDGET_SHARE = 0.75;
/**
 * When drawing is slow, draw less often instead of stepping less: a new picture
 * waits until at least this many times the last draw's duration has passed, so
 * drawing takes at most about 1 / (1 + DRAW_SPACING) of the time.
 */
const DRAW_SPACING = 2;
/** Highest settable speed. Far above what a frame can fit, so it means "as fast as possible". */
export const MAX_SPEED = 100_000;
/** Share links can ask to fast-forward; cap it like features/share.ts does. */
const MAX_FAST_FORWARD = 100_000;
/** How many drawing edits Undo can go back. */
const MAX_UNDO = 50;

export type Symmetry = 1 | 2 | 4 | 8;

export interface GridPoint {
  row: number;
  col: number;
}

export class App implements AppHandle {
  private _sim!: Simulation;
  private _config!: RunConfig;
  readonly renderer: Renderer;
  /** Steps per second while running. */
  speed = 20;
  private running = false;
  private carry = 0;
  private lastTime = 0;
  /** Time the last frame spent drawing (flush + present), in ms. */
  private drawMs = 0;
  private lastDraw = 0;
  /** Current per-frame stepping budget (ms) and the shortest frame seen (≈ refresh interval). */
  private budgetMs = 8;
  private frameMs = 1000 / 60;
  /** Recent frame intervals; the refresh interval is taken as their minimum. */
  private readonly recentFrames = new Float64Array(60).fill(1000 / 60);
  private recentIndex = 0;
  /** Measured steps per second while running (for the HUD). */
  actualSpeed = 0;
  private rateSteps = 0;
  private rateStart = 0;
  private readonly stepListeners = new Set<StepListener>();
  private readonly changeListeners = new Set<() => void>();
  notify?: (msg: string) => void;
  /** Set by main.ts (features hooks). */
  outputStats?: () => void;
  importLegacy?: (save: LegacySave) => void;
  /** While > 0, out-of-step sim changes don't rebuild the picture (see batch()). */
  private batching = 0;
  private batchDirty = false;
  private undoStack: SimSnapshot[] = [];
  /** True once the user has drawn on or cleared this run (share links can't replay that). */
  edited = false;
  /**
   * Java Graph.cycleBase: steps per "cycle", set from a drawn line's health
   * ("Set cycle length"). 0 = no cycle counter. Cleared by a new run, like Java's reset().
   */
  cycleBase = 0;

  constructor(canvas: HTMLCanvasElement, config: RunConfig, stepTo = 0) {
    this.renderer = new Renderer(canvas);
    this.startRun(config, stepTo);
    requestAnimationFrame(this.frame);
  }

  get sim(): Simulation {
    return this._sim;
  }

  /** The config that reproduces this run (seed, size, settings). */
  get config(): RunConfig {
    return this._config;
  }

  isRunning(): boolean {
    return this.running;
  }

  run(): void {
    if (this.running) return;
    this.running = true;
    this.carry = 0;
    this.lastTime = performance.now();
    this.rateStart = this.lastTime;
    this.rateSteps = 0;
    this.emitChange();
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.emitChange();
  }

  toggle(): void {
    if (this.running) this.pause();
    else this.run();
  }

  /** Advance exactly one step (works while paused). */
  stepOnce(): void {
    this.doStep();
    this.renderer.flush();
    this.emitChange();
  }

  setSpeed(stepsPerSecond: number): void {
    this.speed = Math.min(MAX_SPEED, Math.max(0.1, stepsPerSecond));
    this.emitChange();
  }

  /**
   * Switch growth mode without restarting. Also stored in the run config, so a
   * share link made afterwards replays the run in this mode from step 0.
   */
  setMode(mode: GrowthMode): void {
    this._sim.setMode(mode);
    this._config = { ...this._config, settings: { ...this._config.settings, mode } };
    this.emitChange();
  }

  /** Change sim settings mid-run (trim, consume, mutation...). Kept in the run config for share links. */
  setSettings(partial: Partial<SimSettings>): void {
    this._sim.setSettings(partial);
    this._config = { ...this._config, settings: { ...this._config.settings, ...partial } };
    this.emitChange();
  }

  /**
   * Mutation chance (out of 20000) for every non-edge line now on the grid and
   * for future seeds. Kept in the run config like the other rules.
   */
  setMutationRate(rate: number): void {
    this._sim.setMutationRate(rate);
    this._config = { ...this._config, settings: { ...this._config.settings, mutationRate: this._sim.settings.mutationRate } };
    this.emitChange();
  }

  /** Start a fresh seeded run, optionally fast-forwarded to `stepTo`. */
  startRun(config: RunConfig, stepTo = 0): void {
    const sim = createRun(config);
    const n = Math.min(MAX_FAST_FORWARD, Math.max(0, Math.floor(stepTo)));
    for (let i = 0; i < n; i++) sim.step();
    this.install(sim, config);
  }

  /** Replace the sim with one restored from a save. */
  restore(config: RunConfig, snapshot: unknown, view?: Record<string, unknown>): void {
    this.install(Simulation.fromSnapshot(snapshot as SimSnapshot), config);
    if (view) this.applyViewState(view);
  }

  viewState(): Record<string, unknown> {
    return { ...this.renderer.view, speed: this.speed, cycleBase: this.cycleBase };
  }

  /** Java Graph.cycleCount: whole cycles so far (0 when no cycle length is set). */
  get cycles(): number {
    return this.cycleBase > 0 ? Math.floor(this._sim.stepCount / this.cycleBase) : 0;
  }

  setCycleBase(steps: number): void {
    this.cycleBase = Math.max(0, Math.floor(steps));
    this.emitChange();
  }

  /**
   * Java "Set up starting coloring book seed": add symmetric seed lines to the
   * grid as it stands, without clearing it. Undoable.
   */
  addSeeds(): void {
    this.beginEdit();
    this._sim.generateSeeds();
    this.edited = true;
    this.emitChange();
  }

  /** Replace the sim with one built outside a seeded run (old .lsv saves). Not reproducible from a link. */
  installImported(sim: Simulation, config: RunConfig, cycleBase = 0): void {
    this.pause();
    this.install(sim, config);
    this.edited = true;
    this.cycleBase = cycleBase;
    this.renderer.fit();
    this.emitChange();
  }

  /** PNG of the grid (Java "trimmed" image). Pixels are taken now; encoding finishes later. */
  captureImage(): Promise<Blob> {
    return this.renderer.toBlob();
  }

  toBlob(opts?: { cropToPattern?: boolean; scale?: number }): Promise<Blob> {
    return this.renderer.toBlob(opts);
  }

  /** Called after every step. Returns an unsubscribe function. */
  onAfterStep(listener: StepListener): () => void {
    this.stepListeners.add(listener);
    return () => this.stepListeners.delete(listener);
  }

  /** Called when the run state, speed, mode, step count or run change (for the UI). */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  // ---------------------------------------------------------------- drawing

  /** Mirror transforms for a symmetry: identity first. 8-way needs a square grid. */
  private mirrorTransforms(symmetry: Symmetry): ((p: GridPoint) => GridPoint)[] {
    const R = this._sim.rows - 1;
    const C = this._sim.cols - 1;
    const t: ((p: GridPoint) => GridPoint)[] = [(p) => p];
    if (symmetry >= 2) t.push((p) => ({ row: p.row, col: C - p.col }));
    if (symmetry >= 4) t.push((p) => ({ row: R - p.row, col: p.col }), (p) => ({ row: R - p.row, col: C - p.col }));
    if (symmetry >= 8 && R === C) {
      for (const f of t.slice()) t.push((p) => {
        const q = f(p);
        return { row: q.col, col: q.row };
      });
    }
    return t;
  }

  /** Distinct grid positions that mirror `p` under the given symmetry (p first). */
  mirrorsOf(p: GridPoint, symmetry: Symmetry): GridPoint[] {
    const seen = new Set<string>();
    const out: GridPoint[] = [];
    for (const f of this.mirrorTransforms(symmetry)) {
      const q = f(p);
      const k = `${q.row},${q.col}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(q);
      }
    }
    return out;
  }

  /**
   * Draw a line between two neighbouring nodes as a new family (like clicking
   * two nodes in the Java app), plus its mirrored copies. Returns how many
   * lines were placed. Call beginEdit() first so Undo can take it back.
   */
  drawLine(a: GridPoint, b: GridPoint, info: LineInfo, symmetry: Symmetry): number {
    if (Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col)) !== 1) return 0;
    let placed = 0;
    const seen = new Set<string>();
    this.batch(() => {
      for (const f of this.mirrorTransforms(symmetry)) {
        const p = f(a);
        const q = f(b);
        const k1 = `${p.row},${p.col}-${q.row},${q.col}`;
        const k2 = `${q.row},${q.col}-${p.row},${p.col}`;
        if (seen.has(k1) || seen.has(k2)) continue;
        seen.add(k1);
        if (this._sim.createNewFamily(p.row, p.col, q.row, q.col, { ...info })) placed++;
      }
    });
    if (placed) {
      this.edited = true;
      this.emitChange();
    }
    return placed;
  }

  /** Remember the current state so undo() can return to it. */
  beginEdit(): void {
    this.undoStack.push(this._sim.snapshot());
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
  }

  /** Drop the last beginEdit() if nothing changed after it. */
  cancelEdit(): void {
    this.undoStack.pop();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.install(Simulation.fromSnapshot(snap), this._config, true);
    return true;
  }

  /** Remove every line except the grid border, ready to draw a pattern by hand. */
  clearGrid(): void {
    this.beginEdit();
    this._sim.reset();
    this.edited = true;
    this.emitChange();
  }

  /** Run `fn` with picture rebuilds deferred to one rebuild at the end. */
  private batch(fn: () => void): void {
    this.batching++;
    try {
      fn();
    } finally {
      this.batching--;
      if (this.batching === 0 && this.batchDirty) {
        this.batchDirty = false;
        this.renderer.attach(this._sim);
      }
    }
  }

  // -------------------------------------------------------------- internals

  private install(sim: Simulation, config: RunConfig, keepHistory = false): void {
    if (!keepHistory) {
      this.undoStack = [];
      this.edited = false;
      this.cycleBase = 0;
    }
    this._sim = sim;
    this._config = { ...config, rows: sim.rows, cols: sim.cols, settings: { ...config.settings } };
    // Scheduler events and user lines change the sim outside step(): rebuild the picture then.
    watchMutations(sim, () => {
      if (this._sim !== sim) return;
      if (this.batching > 0) this.batchDirty = true;
      else this.renderer.attach(sim);
    });
    this.renderer.attach(sim);
    this.emitChange();
  }

  private applyViewState(view: Record<string, unknown>): void {
    const num = (k: string) => (typeof view[k] === 'number' && Number.isFinite(view[k]) ? (view[k] as number) : undefined);
    const scale = num('scale');
    const x = num('x');
    const y = num('y');
    if (scale !== undefined && x !== undefined && y !== undefined) {
      this.renderer.view = { scale, x, y } satisfies View;
      this.renderer.invalidateView();
    }
    const speed = num('speed');
    if (speed !== undefined) this.setSpeed(speed);
    const cycleBase = num('cycleBase');
    this.cycleBase = cycleBase !== undefined && cycleBase > 0 ? Math.floor(cycleBase) : 0;
  }

  private doStep(): void {
    const sim = this._sim;
    const diff = sim.step();
    this.renderer.applyDiff(diff);
    for (const l of this.stepListeners) {
      l(sim, diff);
      // A listener may have started a new run.
      if (this._sim !== sim) break;
    }
  }

  private readonly frame = (now: number): void => {
    if (this.running) {
      const elapsed = now - this.lastTime;
      if (elapsed > 0) {
        // Refresh interval: the shortest recent frame (late frames are only ever longer).
        this.recentFrames[this.recentIndex] = Math.max(elapsed, 4);
        this.recentIndex = (this.recentIndex + 1) % this.recentFrames.length;
        this.frameMs = Math.min(...this.recentFrames);
        const cap = this.frameMs * MAX_BUDGET_SHARE;
        if (elapsed > this.frameMs * 1.5) this.budgetMs = Math.max(MIN_BUDGET_MS, this.budgetMs * 0.85);
        else this.budgetMs = Math.min(cap, this.budgetMs + 0.25);
      }
      const dt = Math.min(0.25, elapsed / 1000);
      this.carry += dt * this.speed;
      const want = Math.floor(this.carry);
      this.carry -= want;
      const start = performance.now();
      const drawDue = start - this.lastDraw >= this.drawMs * DRAW_SPACING;
      const budget = drawDue ? Math.max(this.budgetMs / 4, this.budgetMs - this.drawMs) : this.budgetMs;
      let n = 0;
      while (n < want && this.running) {
        this.doStep();
        n++;
        if (performance.now() - start > budget) break;
      }
      // Couldn't fit them all: drop the backlog instead of trying to catch up.
      if (n < want) this.carry = 0;
      this.rateSteps += n;
      if (now - this.rateStart >= 500) {
        this.actualSpeed = (this.rateSteps * 1000) / (now - this.rateStart);
        this.rateSteps = 0;
        this.rateStart = now;
      }
      if (n > 0) {
        if (drawDue || !this.running) {
          const drawStart = performance.now();
          this.renderer.flush();
          this.renderer.present();
          this.lastDraw = performance.now();
          this.drawMs = this.lastDraw - drawStart;
        }
        this.emitChange();
      }
    } else {
      this.actualSpeed = 0;
    }
    this.lastTime = now;
    // Also covers new runs and edits made while paused: without this the
    // world canvas stayed blank (a black square) until the first step.
    this.renderer.flush();
    this.renderer.present();
    requestAnimationFrame(this.frame);
  };

  private emitChange(): void {
    for (const l of this.changeListeners) l();
  }
}

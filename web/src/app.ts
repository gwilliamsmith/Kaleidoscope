/**
 * App controller: owns the simulation, the renderer and the run loop.
 * UI code and the add-on features (save/share, auto-capture, scheduler) talk
 * to this object instead of to each other. Implements the features' AppHandle.
 */
import type { AppHandle } from './features';
import { createRun, Simulation, watchMutations, type GrowthMode, type RunConfig, type SimSnapshot, type StepDiff } from './sim';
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
    return { ...this.renderer.view, speed: this.speed };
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

  // -------------------------------------------------------------- internals

  private install(sim: Simulation, config: RunConfig): void {
    this._sim = sim;
    this._config = { ...config, rows: sim.rows, cols: sim.cols, settings: { ...config.settings } };
    // Scheduler events and user lines change the sim outside step(): rebuild the picture then.
    watchMutations(sim, () => {
      if (this._sim === sim) this.renderer.attach(sim);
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
    this.renderer.present();
    requestAnimationFrame(this.frame);
  };

  private emitChange(): void {
    for (const l of this.changeListeners) l();
  }
}

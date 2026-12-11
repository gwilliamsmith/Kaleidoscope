/**
 * Wires the scheduler, auto-capture camera, save/load and share links to the
 * app. The viewer creates one Features object and calls afterStep() after
 * every simulation step.
 */
import type { AppHandle, LineInfo, RunConfig } from './types';
import { EventScheduler, type ScheduledEvent } from './scheduler';
import { AutoCamera, GallerySink, type CaptureSink } from './camera';
import { buildSave, downloadSave, parseSave, parseLsv, pickTextFile, SaveFormatError, type SaveFile } from './save';
import { buildShareUrl, copyText, readShareParams, type ShareParams } from './share';

/** Small seeded PRNG for the random-line fallback (mulberry32). */
function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Features {
  readonly scheduler = new EventScheduler();
  readonly gallery = new GallerySink();
  readonly camera: AutoCamera;
  private scheduledPictureCount = 0;
  /** Line settings for new Place Line events (the viewer passes its Draw card settings). */
  lineInfoForEvents: () => LineInfo = () => ({ startHealth: 50, color: 0, mutationPercentage: 0, reproductionClock: 1 });
  /** Let the user click a grid node; the viewer wires this to the canvas. */
  pickCell?: (done: (cell: { row: number; col: number } | null) => void) => void;

  constructor(private app: AppHandle) {
    this.camera = new AutoCamera(
      { captureImage: () => this.app.captureImage(), pause: () => this.app.pause() },
      this.gallery,
    );
  }

  /** Grid size of the current run. */
  gridSize(): { rows: number; cols: number } {
    return { rows: this.app.sim.rows, cols: this.app.sim.cols };
  }

  setSink(sink: CaptureSink | null) {
    this.camera.sink = sink ?? this.gallery;
  }

  /**
   * Call after every step. Order follows Java Graph.takeStep: the camera check
   * happens during the step (inside buildQueue, before stepCount++), then the
   * scheduler runs with the new step count.
   */
  afterStep(): void {
    const sim = this.app.sim;
    void this.camera.afterStep(sim.noNewGrowth, sim.stepCount - 1);
    this.scheduler.checkSchedule(sim.stepCount, (e) => this.runEvent(e));
  }

  runEvent(e: ScheduledEvent): void {
    const { sim } = this.app;
    const a = e.action;
    switch (a.kind) {
      case 'savePicture': {
        // Java SavePictureEvent wrote to the exact file it was given; a repeating one kept overwriting it.
        // Here the step number is added so each picture is kept.
        const base = a.fileName?.trim().replace(/\.png$/i, '').replace(/[\\/:*?"<>|]+/g, '_');
        const name = base ? (e.repeat ? `${base}-step${sim.stepCount}.png` : `${base}.png`) : `scheduled-${this.scheduledPictureCount++}.png`;
        void this.camera.takePicture(name, sim.stepCount);
        break;
      }
      case 'reset':
        sim.reset();
        break;
      case 'refreshSeed':
        sim.refreshSeed();
        break;
      case 'randomLine':
        this.placeRandomLine();
        break;
      case 'placeLine':
        sim.connect(a.r1, a.c1, a.r2, a.c2, a.line);
        break;
      case 'pause':
        this.app.pause();
        break;
      case 'run':
        this.app.run();
        break;
      case 'outputStats':
        // Java printed per-family stats to stdout; the viewer logs them to the console.
        if (this.app.outputStats) this.app.outputStats();
        else {
          console.info(`[stats] step ${sim.stepCount}`, sim.snapshot());
          this.app.notify?.(`Step ${sim.stepCount}: stats written to the browser console.`);
        }
        break;
    }
  }

  /**
   * GenerateRandomLineEvent. Uses the core's own version when it has one
   * (keeps the run deterministic on the sim's RNG). Otherwise a PRNG seeded
   * from seed + step, which is still reproducible for a given run.
   * Java picks x1,y1 anywhere and x2 = x1-1 or x1, y2 = y1-1 or y1 (clamped at 0).
   */
  private placeRandomLine(): void {
    const { sim, config } = this.app;
    if (sim.placeRandomLine) {
      sim.placeRandomLine();
      return;
    }
    const rand = mulberry32((config.seed ^ Math.imul(sim.stepCount, 0x9e3779b1)) >>> 0);
    const int = (n: number) => Math.floor(rand() * n);
    const r1 = int(sim.rows);
    const c1 = int(sim.cols);
    const r2 = Math.max(0, r1 - 1 + int(2));
    const c2 = Math.max(0, c1 - 1 + int(2));
    sim.connect(r1, c1, r2, c2, sim.randomLineInfo());
  }

  /* ---------------- save / load ---------------- */

  makeSave(): SaveFile {
    const { sim, config } = this.app;
    return buildSave({
      config,
      stepCount: sim.stepCount,
      snapshot: sim.snapshot(),
      schedule: this.scheduler.toJSON(),
      camera: { ...this.camera.options },
      view: this.app.viewState?.(),
    });
  }

  save(): void {
    const wasRunning = this.app.isRunning();
    this.app.pause();
    downloadSave(this.makeSave());
    if (wasRunning) this.app.run();
  }

  applySave(save: SaveFile): void {
    this.app.pause();
    this.app.restore(save.config, save.snapshot, save.view);
    this.scheduler.load(save.schedule);
    if (save.camera) this.camera.options = { ...save.camera };
    this.camera.detector.reset();
    this.camera.pictureCount = 0;
  }

  /** Pick a file and load it. Returns a user-facing error message, or null on success/cancel. */
  async load(): Promise<string | null> {
    const file = await pickTextFile();
    if (!file) return null;
    try {
      if (file.name.toLowerCase().endsWith('.lsv')) {
        const legacy = parseLsv(file.text);
        if (!this.app.importLegacy) return `Old .lsv saves aren't supported here (found a ${legacy.cols}x${legacy.rows} grid).`;
        this.app.pause();
        this.app.importLegacy(legacy);
        this.camera.detector.reset();
        this.camera.pictureCount = 0;
        this.app.notify?.(`Loaded ${file.name}: ${legacy.cols}x${legacy.rows} grid, ${legacy.lines.length.toLocaleString()} lines.`);
        return null;
      }
      this.applySave(parseSave(file.text));
      return null;
    } catch (err) {
      return err instanceof SaveFormatError ? err.message : 'Could not load that file.';
    }
  }

  /* ---------------- sharing ---------------- */

  shareUrl(includeStep = true): string {
    const { config, sim } = this.app;
    return buildShareUrl({ config, step: includeStep ? sim.stepCount : undefined });
  }

  async copyShareUrl(includeStep = true): Promise<boolean> {
    return copyText(this.shareUrl(includeStep));
  }

  /** For the viewer at startup: the run requested by the URL, if any. */
  static fromUrl(defaults: { cols: number; rows: number }, search = location.search): ShareParams | null {
    return readShareParams(search, defaults);
  }

  /** Start a run (fresh seed or from a link) and reset per-run state. */
  startRun(config: RunConfig, step?: number): void {
    this.camera.detector.reset();
    this.camera.pictureCount = 0;
    this.app.startRun(config, step);
  }
}

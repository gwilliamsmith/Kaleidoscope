/**
 * Auto-capture camera: port of graphvisualizer/Camera.java plus the
 * Graph.checkPicture() state machine that decides when to fire it.
 *
 * The trigger logic (StallDetector) is pure and runs after every step. Where
 * the PNG goes is a CaptureSink: a folder the user picked (File System Access
 * API, Chromium only) or an in-page gallery everywhere else.
 */

export interface StallDetectorState {
  pictureTaken: boolean;
  /** Java cycleSteps: the step count at the first stall, used as the re-arm cooldown. */
  cycleSteps: number;
  /** Java midCount: steps since the last capture. */
  midCount: number;
}

/**
 * Java checkPicture(), called after buildQueue each step:
 * - If growth stalled and the camera is armed, capture. The first time, the
 *   current step count becomes the cooldown (cycleSteps).
 * - Once growth resumes, re-arm only after `cycleSteps` steps have passed
 *   since the capture, so a brief lull mid-cycle doesn't retrigger.
 *
 * Faithful quirk kept on purpose: cycleSteps is set once and never cleared,
 * not even on reset, exactly as in Java. Call reset() to clear it.
 */
export class StallDetector {
  state: StallDetectorState = { pictureTaken: false, cycleSteps: 0, midCount: 0 };

  /** Returns true when a picture should be taken now. */
  observe(noNewGrowth: boolean, stepCount: number): boolean {
    const s = this.state;
    let capture = false;
    if (noNewGrowth && !s.pictureTaken) {
      if (s.cycleSteps <= 0) s.cycleSteps = stepCount;
      s.pictureTaken = true;
      s.midCount = 0;
      capture = true;
    } else if (!noNewGrowth && s.pictureTaken) {
      if (s.midCount >= s.cycleSteps) s.pictureTaken = false;
    }
    if (s.pictureTaken) s.midCount++;
    return capture;
  }

  reset(): void {
    this.state = { pictureTaken: false, cycleSteps: 0, midCount: 0 };
  }
}

export interface Capture {
  name: string;
  blob: Blob;
  url: string;
  step: number;
}

export interface CaptureSink {
  readonly label: string;
  save(name: string, blob: Blob, step: number): Promise<void>;
}

/** Keeps the latest captures in memory for the gallery. Oldest are dropped past `limit`. */
export class GallerySink implements CaptureSink {
  readonly label = 'Gallery';
  readonly items: Capture[] = [];
  private listeners = new Set<() => void>();
  constructor(public limit = 48) {}

  async save(name: string, blob: Blob, step: number) {
    this.items.push({ name, blob, step, url: URL.createObjectURL(blob) });
    while (this.items.length > this.limit) {
      const old = this.items.shift()!;
      URL.revokeObjectURL(old.url);
    }
    for (const fn of this.listeners) fn();
  }

  clear() {
    for (const c of this.items) URL.revokeObjectURL(c.url);
    this.items.length = 0;
    for (const fn of this.listeners) fn();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/* Minimal File System Access API typings (not in lib.dom for all TS versions). */
interface FsWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}
interface FsFileHandle {
  createWritable(): Promise<FsWritable>;
}
export interface FsDirHandle {
  readonly name: string;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
}

/** Writes captures straight into a folder the user picked, like the Java "book directory". */
export class FolderSink implements CaptureSink {
  constructor(private dir: FsDirHandle) {}
  get label() {
    return `Folder: ${this.dir.name}`;
  }
  async save(name: string, blob: Blob) {
    const fh = await this.dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
  }
}

export function canPickFolder(): boolean {
  return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export async function pickFolder(): Promise<FolderSink | null> {
  const picker = (globalThis as { showDirectoryPicker?: (o?: object) => Promise<FsDirHandle> }).showDirectoryPicker;
  if (!picker) return null;
  try {
    return new FolderSink(await picker({ mode: 'readwrite', id: 'kaleidoscope-captures' }));
  } catch {
    return null; // user cancelled
  }
}

export interface CameraOptions {
  enabled: boolean;
  /** Java picturePauseToggle: pause the run after each auto-capture. */
  pauseOnCapture: boolean;
}

export interface CameraHost {
  captureImage(): Promise<Blob>;
  pause(): void;
}

/**
 * Glue: feed it every step; it decides, captures, names the file and sends it
 * to the sink. Files are numbered 0.png, 1.png... like Camera.takePicture().
 */
export class AutoCamera {
  readonly detector = new StallDetector();
  options: CameraOptions = { enabled: false, pauseOnCapture: false };
  pictureCount = 0;
  lastError: unknown = null;

  constructor(
    private host: CameraHost,
    public sink: CaptureSink,
  ) {}

  /** Call after every step. Resolves once any capture is written. */
  async afterStep(noNewGrowth: boolean, stepCount: number): Promise<boolean> {
    if (!this.options.enabled) return false;
    if (!this.detector.observe(noNewGrowth, stepCount)) return false;
    if (this.options.pauseOnCapture) this.host.pause();
    await this.takePicture(`${this.pictureCount++}.png`, stepCount);
    return true;
  }

  /** Manual or scheduled capture, outside the stall logic. */
  async takePicture(name: string, step: number): Promise<void> {
    try {
      const blob = await this.host.captureImage();
      await this.sink.save(name, blob, step);
    } catch (err) {
      this.lastError = err;
      console.error('[camera] capture failed', err);
    }
  }
}

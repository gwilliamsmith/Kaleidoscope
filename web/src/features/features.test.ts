import { describe, it, expect, vi } from 'vitest';
import { EventScheduler } from './scheduler';
import { StallDetector, AutoCamera, GallerySink } from './camera';
import { buildSave, parseSave, serializeSave, parseLsv, SaveFormatError } from './save';
import { buildShareUrl, readShareParams, parseSeed, formatSeed } from './share';
import { Features } from './features';
import type { AppHandle, SimHandle, RunConfig } from './types';

const cfg: RunConfig = { seed: 0xdeadbeef, cols: 40, rows: 30, settings: { mode: 'mutation', trim: true } };

describe('EventScheduler (Java checkSchedule semantics)', () => {
  it('fires repeating events on multiples and one-shots once', () => {
    const s = new EventScheduler();
    s.add({ name: 'r', stepTarget: 3, repeat: true, action: { kind: 'pause' } });
    s.add({ name: 'o', stepTarget: 5, repeat: false, action: { kind: 'reset' } });
    const fired: string[] = [];
    for (let step = 1; step <= 10; step++) s.checkSchedule(step, (e) => fired.push(`${e.name}@${step}`));
    expect(fired).toEqual(['r@3', 'o@5', 'r@6', 'r@9']);
    expect(s.single()).toHaveLength(0);
    expect(s.repeated()).toHaveLength(1);
  });
  it('clamps targets to >= 1 and round-trips JSON', () => {
    const s = new EventScheduler();
    s.add({ name: 'x', stepTarget: 0, repeat: true, action: { kind: 'run' } });
    expect(s.list()[0].stepTarget).toBe(1);
    const t = new EventScheduler();
    t.load(JSON.parse(JSON.stringify(s.toJSON())));
    expect(t.list()).toEqual(s.list());
  });
});

describe('StallDetector (Java checkPicture)', () => {
  it('captures on first stall, then re-arms only after cycleSteps steps', () => {
    const d = new StallDetector();
    const shots: number[] = [];
    // grow for steps 0..9, stall at 10, grow again 11..30, stall 31..
    for (let step = 0; step < 40; step++) {
      const stalled = step === 10 || step === 15 || step >= 31;
      if (d.observe(stalled, step)) shots.push(step);
    }
    // cycleSteps = 10; stall at 15 is within cooldown (midCount < 10), so ignored.
    expect(shots).toEqual([10, 31]);
    expect(d.state.cycleSteps).toBe(10);
  });
  it('does not re-capture during a continuous stall', () => {
    const d = new StallDetector();
    let n = 0;
    for (let step = 5; step < 100; step++) if (d.observe(true, step)) n++;
    expect(n).toBe(1);
  });
});

describe('AutoCamera', () => {
  it('names files 0.png, 1.png and pauses when asked', async () => {
    const pause = vi.fn();
    const blob = new Blob(['x']);
    const sink = { label: 't', save: vi.fn(async () => {}) };
    const cam = new AutoCamera({ captureImage: async () => blob, pause }, sink);
    cam.options = { enabled: true, pauseOnCapture: true };
    expect(await cam.afterStep(false, 1)).toBe(false);
    expect(await cam.afterStep(true, 2)).toBe(true);
    expect(sink.save).toHaveBeenCalledWith('0.png', blob, 2);
    expect(pause).toHaveBeenCalledOnce();
  });
  it('does nothing when disabled', async () => {
    const sink = new GallerySink();
    const cam = new AutoCamera({ captureImage: async () => new Blob(), pause() {} }, sink);
    expect(await cam.afterStep(true, 5)).toBe(false);
    expect(sink.items).toHaveLength(0);
  });
});

describe('save files', () => {
  const save = buildSave(
    { config: cfg, stepCount: 42, snapshot: { rng: '123', lines: [] }, schedule: [] },
    new Date('2026-01-01T00:00:00Z'),
  );
  it('round-trips', () => {
    expect(parseSave(serializeSave(save))).toEqual(save);
  });
  it('rejects junk with readable errors', () => {
    expect(() => parseSave('nope')).toThrow(SaveFormatError);
    expect(() => parseSave('{"format":"other"}')).toThrow(/not a Kaleidoscope save/);
    expect(() => parseSave(JSON.stringify({ ...save, version: 99 }))).toThrow(/newer version/);
    expect(() => parseSave(JSON.stringify({ ...save, config: { ...cfg, seed: -1 } }))).toThrow(/run config/);
  });
  it('drops malformed schedule entries', () => {
    const s = parseSave(JSON.stringify({ ...save, schedule: [{ bad: 1 }, { id: 'a', name: 'n', stepTarget: 2, repeat: true, action: { kind: 'pause' } }] }));
    expect(s.schedule).toHaveLength(1);
  });
});

describe('legacy .lsv import', () => {
  it('parses globals and de-duplicates lines', () => {
    const text = [
      '10 8',
      'Spacing:5',
      'Point size:2',
      'Step count:77',
      'Step time:20',
      'Zoom level:0',
      'Cycle base:0',
      'Cycle count:0',
      'Trim:true',
      'Mutate Color:false',
      'Mutate Health:true',
      'Growth Type:1',
      '1 1 2 2 255 0 0 5 5 10 3 3 false false 0 0.0',
      '2 2 1 1 255 0 0 5 5 10 3 3 false false 0 0.0',
      '0 0 0 1 0 0 0 1 1 0 0 0 true false 0 0.0',
      '',
    ].join('\n');
    const l = parseLsv(text);
    expect([l.cols, l.rows]).toEqual([10, 8]);
    expect(l.globals).toMatchObject({ stepCount: 77, trim: true, mutateColor: false, growthMode: 1 });
    expect(l.lines).toHaveLength(2);
    expect(l.lines[0]).toMatchObject({ x1: 1, y1: 1, x2: 2, y2: 2, red: 255, health: 5, edge: false });
    expect(l.lines[1].edge).toBe(true);
  });
});

describe('share links', () => {
  it('round-trips seed, size, settings and step', () => {
    const url = buildShareUrl({ config: cfg, step: 450 }, 'https://example.test/app/?old=1#x');
    expect(url).toMatch(/^https:\/\/example\.test\/app\/\?seed=deadbeef&size=40x30&step=450&cfg=/);
    const back = readShareParams(new URL(url).search, { cols: 1, rows: 1 });
    expect(back).toEqual({ config: cfg, step: 450 });
  });
  it('returns null without a seed and tolerates bad parts', () => {
    expect(readShareParams('', { cols: 5, rows: 5 })).toBeNull();
    const p = readShareParams('?seed=00000001&size=99999x2&cfg=!!!&step=-3', { cols: 5, rows: 6 });
    expect(p).toEqual({ config: { seed: 1, cols: 5, rows: 6, settings: {} }, step: undefined });
  });
  it('parses seeds', () => {
    expect(parseSeed(formatSeed(0xffffffff))).toBe(0xffffffff);
    expect(parseSeed('1234')).toBe(1234);
    expect(parseSeed('ab')).toBe(0xab);
    expect(parseSeed('4294967296')).toBeNull();
    expect(parseSeed('xyz')).toBeNull();
  });
});

describe('Features wiring', () => {
  function fakeApp() {
    const sim = {
      cols: 10,
      rows: 10,
      stepCount: 0,
      noNewGrowth: false as boolean,
      snapshot: () => ({ s: 1 }),
      reset: vi.fn(),
      refreshSeed: vi.fn(),
      connect: vi.fn(() => true),
      randomLineInfo: () => ({ startHealth: 1, color: 0xff0000, mutationPercentage: 0, reproductionClock: 1 }),
    } satisfies SimHandle & { stepCount: number; noNewGrowth: boolean };
    const app = {
      sim,
      config: cfg,
      running: true,
      isRunning() {
        return this.running;
      },
      pause: vi.fn(function (this: { running: boolean }) {
        this.running = false;
      }),
      run: vi.fn(),
      captureImage: vi.fn(async () => new Blob(['png'])),
      startRun: vi.fn(),
      restore: vi.fn(),
    };
    return { sim, app: app as unknown as AppHandle & typeof app };
  }

  it('runs scheduled events with the post-step count', () => {
    const { sim, app } = fakeApp();
    const f = new Features(app);
    f.scheduler.add({ name: 'reseed', stepTarget: 2, repeat: true, action: { kind: 'refreshSeed' } });
    f.scheduler.add({ name: 'line', stepTarget: 3, repeat: false, action: { kind: 'randomLine' } });
    for (let i = 0; i < 4; i++) {
      sim.stepCount++;
      f.afterStep();
    }
    expect(sim.refreshSeed).toHaveBeenCalledTimes(2);
    expect(sim.connect).toHaveBeenCalledTimes(1);
    const [r1, c1, r2, c2] = sim.connect.mock.calls[0] as unknown as number[];
    expect(Math.abs(r1 - r2)).toBeLessThanOrEqual(1);
    expect(Math.abs(c1 - c2)).toBeLessThanOrEqual(1);
  });

  it('builds a save that restores schedule and camera options', () => {
    const { app } = fakeApp();
    const f = new Features(app);
    f.scheduler.add({ name: 'p', stepTarget: 9, repeat: false, action: { kind: 'pause' } });
    f.camera.options = { enabled: true, pauseOnCapture: true };
    const save = parseSave(serializeSave(f.makeSave()));
    const g = new Features(app);
    g.applySave(save);
    expect(app.restore).toHaveBeenCalledWith(cfg, { s: 1 }, undefined);
    expect(g.scheduler.list()).toEqual(f.scheduler.list());
    expect(g.camera.options).toEqual({ enabled: true, pauseOnCapture: true });
  });

  it('auto-captures into the gallery when growth stalls', async () => {
    const { sim, app } = fakeApp();
    const f = new Features(app);
    f.camera.options.enabled = true;
    globalThis.URL.createObjectURL ??= () => 'blob:x';
    sim.stepCount = 5;
    sim.noNewGrowth = true;
    f.afterStep();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.gallery.items.map((c) => c.name)).toEqual(['0.png']);
  });
});

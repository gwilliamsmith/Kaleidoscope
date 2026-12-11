// @vitest-environment jsdom
import { it, expect, vi } from 'vitest';
import { Features } from './features';
import { mountFeaturesPanel } from './panel';
import type { AppHandle } from './types';

function setup() {
  const app = {
    sim: { cols: 4, rows: 4, stepCount: 0, noNewGrowth: false, snapshot: () => ({}), reset() {}, refreshSeed() {}, connect: () => true, randomLineInfo: () => ({ startHealth: 1, color: 0, mutationPercentage: 0, reproductionClock: 1 }) },
    config: { seed: 1, cols: 4, rows: 4, settings: {} },
    isRunning: () => false, pause: vi.fn(), run: vi.fn(), captureImage: async () => new Blob(), startRun: vi.fn(), restore: vi.fn(),
  } as AppHandle;
  const f = new Features(app);
  const host = document.createElement('div');
  const unmount = mountFeaturesPanel(host, f);
  const form = host.querySelector('form')!;
  const field = <T extends HTMLElement>(name: string) => form.querySelector(`[name=${name}]`) as T;
  const select = (name: string, value: string) => {
    const el = field<HTMLSelectElement>(name);
    el.value = value;
    el.dispatchEvent(new Event('change'));
  };
  const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
  return { f, host, unmount, field, select, submit };
}

it('mounts and adds a scheduled event from the form', () => {
  const { f, host, unmount, field, select, submit } = setup();
  expect(host.textContent).toContain('No events scheduled.');
  select('kind', 'refreshSeed');
  field<HTMLInputElement>('step').value = '250';
  field<HTMLInputElement>('repeat').checked = true;
  submit();
  expect(f.scheduler.list()).toMatchObject([{ name: 'Reseed', stepTarget: 250, repeat: true, action: { kind: 'refreshSeed' } }]);
  expect(host.textContent).toContain('Reseed, every 250 steps');
  expect(host.textContent).toContain('Repeating');
  unmount();
  expect(host.children).toHaveLength(0);
});

it('adds a place-line event with the draw settings and edits it', () => {
  const { f, host, field, select, submit } = setup();
  f.lineInfoForEvents = () => ({ startHealth: 30, color: 0xff0000, mutationPercentage: 5, reproductionClock: 2 });
  select('kind', 'placeLine');
  field<HTMLInputElement>('x1').value = '1';
  field<HTMLInputElement>('y1').value = '2';
  select('dir', '6'); // down
  field<HTMLInputElement>('step').value = '10';
  submit();
  expect(f.scheduler.list()).toMatchObject([
    { name: 'Place line', stepTarget: 10, action: { kind: 'placeLine', r1: 2, c1: 1, r2: 3, c2: 1, line: { startHealth: 30, color: 0xff0000 } } },
  ]);
  // Off the 4x4 grid: refused.
  field<HTMLInputElement>('y1').value = '3';
  submit();
  expect(f.scheduler.list()).toHaveLength(1);
  // Edit keeps the id and the line settings.
  const id = f.scheduler.list()[0].id;
  (host.querySelector('button[title=Edit]') as HTMLButtonElement).click();
  expect(field<HTMLInputElement>('y1').value).toBe('2');
  field<HTMLInputElement>('step').value = '20';
  submit();
  expect(f.scheduler.list()).toMatchObject([{ id, stepTarget: 20, action: { kind: 'placeLine', line: { startHealth: 30 } } }]);
});

it('clears all events', () => {
  const { f, host } = setup();
  f.scheduler.add({ name: 'Pause', stepTarget: 5, repeat: false, action: { kind: 'pause' } });
  f.scheduler.add({ name: 'Run', stepTarget: 7, repeat: true, action: { kind: 'run' } });
  expect(host.textContent).toContain('One-off');
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Clear all events')!.click();
  expect(f.scheduler.list()).toHaveLength(0);
});

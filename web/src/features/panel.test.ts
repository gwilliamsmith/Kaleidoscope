// @vitest-environment jsdom
import { it, expect, vi } from 'vitest';
import { Features } from './features';
import { mountFeaturesPanel } from './panel';
import type { AppHandle } from './types';

it('mounts and adds a scheduled event from the form', () => {
  const app = {
    sim: { cols: 4, rows: 4, stepCount: 0, noNewGrowth: false, snapshot: () => ({}), reset() {}, refreshSeed() {}, connect: () => true, randomLineInfo: () => ({ startHealth: 1, color: 0, mutationPercentage: 0, reproductionClock: 1 }) },
    config: { seed: 1, cols: 4, rows: 4, settings: {} },
    isRunning: () => false, pause: vi.fn(), run: vi.fn(), captureImage: async () => new Blob(), startRun: vi.fn(), restore: vi.fn(),
  } as AppHandle;
  const f = new Features(app);
  const host = document.createElement('div');
  const unmount = mountFeaturesPanel(host, f);
  expect(host.textContent).toContain('No events scheduled.');
  const form = host.querySelector('form')!;
  (form.querySelector('select') as HTMLSelectElement).value = 'refreshSeed';
  (form.querySelector('input[type=number]') as HTMLInputElement).value = '250';
  (form.querySelector('input[type=checkbox]') as HTMLInputElement).checked = true;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(f.scheduler.list()).toMatchObject([{ name: 'Reseed', stepTarget: 250, repeat: true, action: { kind: 'refreshSeed' } }]);
  expect(host.textContent).toContain('Reseed: every 250');
  unmount();
  expect(host.children).toHaveLength(0);
});

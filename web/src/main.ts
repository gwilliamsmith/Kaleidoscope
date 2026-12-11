import './style.css';
import { App } from './app';
import { initialRun } from './config';
import { Features, mountFeaturesPanel } from './features';
import { brushInfo, mountCanvasInput, mountControls, UiState } from './ui/controls';
import { logStats, mountStats } from './ui/stats';
import { simFromLegacy } from './legacy';
import { mountEvolution } from './ui/evolution';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const start = initialRun();
const app = new App(canvas, start.config, start.step);
const features = new Features(app);
app.outputStats = () => void logStats(app);
app.importLegacy = (save) => {
  const r = simFromLegacy(save);
  app.installImported(r.sim, r.config, r.cycleBase);
};
app.onAfterStep(() => features.afterStep());

const ui = new UiState();
mountCanvasInput(app, ui);
mountControls(app, ui, (config) => features.startRun(config), () => features.save());
features.lineInfoForEvents = () => brushInfo().info;
features.pickCell = (done) => {
  ui.pick = done;
  canvas.classList.add('picking');
};
mountFeaturesPanel(document.getElementById('feature-controls') as HTMLElement, features);
mountStats(app, document.getElementById('stats-card') as HTMLDetailsElement, document.getElementById('stats') as HTMLElement);
mountEvolution(app, document.getElementById('evo-card') as HTMLDetailsElement);
app.renderer.fit();

// Handy for debugging from the console.
declare global {
  interface Window {
    kaleidoscope: { app: App; features: Features };
  }
}
window.kaleidoscope = { app, features };

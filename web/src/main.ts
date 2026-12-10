import './style.css';
import { App } from './app';
import { initialRun } from './config';
import { Features, mountFeaturesPanel } from './features';
import { mountCanvasInput, mountControls, UiState } from './ui/controls';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const start = initialRun();
const app = new App(canvas, start.config, start.step);
const features = new Features(app);
app.onAfterStep(() => features.afterStep());

const ui = new UiState();
mountCanvasInput(app, ui);
mountControls(app, ui, (config) => features.startRun(config));
mountFeaturesPanel(document.getElementById('feature-controls') as HTMLElement, features);
app.renderer.fit();

// Handy for debugging from the console.
declare global {
  interface Window {
    kaleidoscope: { app: App; features: Features };
  }
}
window.kaleidoscope = { app, features };

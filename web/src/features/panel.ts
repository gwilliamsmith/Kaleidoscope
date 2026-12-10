/**
 * Plain-DOM controls for save/load, sharing, auto-capture and the scheduler.
 * The viewer calls mountFeaturesPanel(container, features) once.
 */
import type { Features } from './features';
import { EVENT_LABELS, type EventKind } from './scheduler';
import { canPickFolder, pickFolder } from './camera';
import { downloadBlob } from './save';

type Attrs = Record<string, string | boolean | number | ((e: Event) => void)>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (typeof v === 'boolean') (el as unknown as Record<string, boolean>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  el.append(...kids);
  return el;
}

export function mountFeaturesPanel(container: HTMLElement, f: Features): () => void {
  const root = h('div', { class: 'kf-panel' });
  const status = h('p', { class: 'kf-status', role: 'status' });
  const say = (msg: string) => {
    status.textContent = msg;
  };

  /* Save / load / share */
  root.append(
    h(
      'section',
      { class: 'kf-section' },
      h('h3', {}, 'Save & share'),
      h('button', { type: 'button', onclick: () => f.save() }, 'Save'),
      h(
        'button',
        {
          type: 'button',
          onclick: async () => {
            const err = await f.load();
            say(err ?? '');
          },
        },
        'Load',
      ),
      h(
        'button',
        {
          type: 'button',
          title: 'Link that replays this run up to the current step',
          onclick: async () => say((await f.copyShareUrl(true)) ? 'Link copied.' : f.shareUrl(true)),
        },
        'Copy link',
      ),
      h(
        'button',
        {
          type: 'button',
          title: 'Link that starts this seed from step 0',
          onclick: async () => say((await f.copyShareUrl(false)) ? 'Seed link copied.' : f.shareUrl(false)),
        },
        'Copy seed link',
      ),
    ),
  );

  /* Auto-capture */
  const cam = f.camera;
  const sinkLabel = h('span', { class: 'kf-sink' }, cam.sink.label);
  const gallery = h('div', { class: 'kf-gallery' });
  const renderGallery = () => {
    gallery.replaceChildren(
      ...f.gallery.items
        .slice()
        .reverse()
        .map((c) =>
          h(
            'a',
            { href: c.url, download: c.name, title: `${c.name} (step ${c.step})` },
            h('img', { src: c.url, alt: `Capture at step ${c.step}`, width: 72 }),
          ),
        ),
    );
  };
  const offGallery = f.gallery.onChange(renderGallery);

  root.append(
    h(
      'section',
      { class: 'kf-section' },
      h('h3', {}, 'Auto-capture'),
      h(
        'label',
        {},
        h('input', {
          type: 'checkbox',
          checked: cam.options.enabled,
          onchange: (e) => (cam.options.enabled = (e.target as HTMLInputElement).checked),
        }),
        ' Save a picture when growth stops',
      ),
      h(
        'label',
        {},
        h('input', {
          type: 'checkbox',
          checked: cam.options.pauseOnCapture,
          onchange: (e) => (cam.options.pauseOnCapture = (e.target as HTMLInputElement).checked),
        }),
        ' Pause after each picture',
      ),
      h('div', {}, 'Saving to: ', sinkLabel),
      ...(canPickFolder()
        ? [
            h(
              'button',
              {
                type: 'button',
                onclick: async () => {
                  const sink = await pickFolder();
                  if (sink) f.setSink(sink);
                  sinkLabel.textContent = f.camera.sink.label;
                },
              },
              'Save to folder…',
            ),
            h(
              'button',
              {
                type: 'button',
                onclick: () => {
                  f.setSink(null);
                  sinkLabel.textContent = f.camera.sink.label;
                },
              },
              'Use gallery',
            ),
          ]
        : []),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            for (const c of f.gallery.items) downloadBlob(c.blob, c.name);
          },
        },
        'Download all',
      ),
      h('button', { type: 'button', onclick: () => f.gallery.clear() }, 'Clear'),
      gallery,
    ),
  );

  /* Scheduler */
  const list = h('ul', { class: 'kf-events' });
  const renderEvents = () => {
    const events = f.scheduler.list();
    list.replaceChildren(
      ...(events.length
        ? events.map((e) =>
            h(
              'li',
              {},
              `${e.name}: ${e.repeat ? 'every' : 'at step'} ${e.stepTarget} `,
              h('button', { type: 'button', 'aria-label': `Remove ${e.name}`, onclick: () => f.scheduler.remove(e.id) }, '✕'),
            ),
          )
        : [h('li', { class: 'kf-empty' }, 'No events scheduled.')]),
    );
  };
  const offEvents = f.scheduler.onChange(renderEvents);
  renderEvents();

  const kindSel = h(
    'select',
    {},
    ...(Object.keys(EVENT_LABELS) as EventKind[])
      .filter((k) => k !== 'placeLine') // placing a specific line needs a grid picker; GUESS: leave to a later UI
      .map((k) => h('option', { value: k }, EVENT_LABELS[k])),
  );
  const stepIn = h('input', { type: 'number', min: 1, value: 100, style: 'width:6em' });
  const repeatIn = h('input', { type: 'checkbox' });
  root.append(
    h(
      'section',
      { class: 'kf-section' },
      h('h3', {}, 'Scheduler'),
      list,
      h(
        'form',
        {
          onsubmit: (ev) => {
            ev.preventDefault();
            const kind = kindSel.value as Exclude<EventKind, 'placeLine'>;
            const step = Math.floor(Number(stepIn.value));
            if (!(step >= 1)) return say('Step must be 1 or more.');
            f.scheduler.add({ name: EVENT_LABELS[kind], stepTarget: step, repeat: repeatIn.checked, action: { kind } });
          },
        },
        kindSel,
        ' at step ',
        stepIn,
        h('label', {}, repeatIn, ' repeat'),
        h('button', { type: 'submit' }, 'Add'),
      ),
    ),
  );

  root.append(status);
  container.append(root);
  return () => {
    offGallery();
    offEvents();
    root.remove();
  };
}

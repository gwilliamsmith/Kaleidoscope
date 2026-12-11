/**
 * Plain-DOM controls for save/load, sharing, auto-capture and the scheduler.
 * The viewer calls mountFeaturesPanel(container, features) once.
 */
import type { Features } from './features';
import { EVENT_LABELS, type EventAction, type EventKind, type ScheduledEvent } from './scheduler';
import type { LineInfo } from './types';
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
  const describe = (e: ScheduledEvent) => {
    const when = e.repeat ? `every ${e.stepTarget.toLocaleString()} steps` : `at step ${e.stepTarget.toLocaleString()}`;
    const a = e.action;
    const extra =
      a.kind === 'placeLine'
        ? ` (${a.c1},${a.r1} → ${a.c2},${a.r2})`
        : a.kind === 'savePicture' && a.fileName
          ? ` (${a.fileName})`
          : '';
    return `${e.name}${extra}, ${when}`;
  };
  const eventItem = (e: ScheduledEvent) =>
    h(
      'li',
      { class: editingId === e.id ? 'kf-editing' : '' },
      h('span', { class: 'kf-ev-text' }, describe(e)),
      h('button', { type: 'button', class: 'kf-mini', title: 'Edit', 'aria-label': `Edit ${e.name}`, onclick: () => startEdit(e) }, '✎'),
      h('button', { type: 'button', class: 'kf-mini', title: 'Remove', 'aria-label': `Remove ${e.name}`, onclick: () => {
        if (editingId === e.id) resetForm();
        f.scheduler.remove(e.id);
      } }, '✕'),
    );
  const lists = h('div', { class: 'kf-event-lists' });
  const renderEvents = () => {
    const rep = f.scheduler.repeated();
    const one = f.scheduler.single().sort((x, y) => x.stepTarget - y.stepTarget);
    const parts: Node[] = [];
    if (!rep.length && !one.length) parts.push(h('p', { class: 'kf-empty' }, 'No events scheduled.'));
    if (rep.length) parts.push(h('h4', {}, 'Repeating'), h('ul', { class: 'kf-events' }, ...rep.map(eventItem)));
    if (one.length) parts.push(h('h4', {}, 'One-off'), h('ul', { class: 'kf-events' }, ...one.map(eventItem)));
    if (rep.length || one.length)
      parts.push(h('button', { type: 'button', class: 'kf-clear', onclick: () => {
        resetForm();
        f.scheduler.clear();
      } }, 'Clear all events'));
    lists.replaceChildren(...parts);
  };

  let editingId: string | null = null;
  const nameIn = h('input', { type: 'text', placeholder: 'Name (optional)', class: 'kf-grow' });
  const kindSel = h(
    'select',
    { name: 'kind' },
    ...(Object.keys(EVENT_LABELS) as EventKind[]).map((k) => h('option', { value: k }, EVENT_LABELS[k])),
  );
  const stepIn = h('input', { type: 'number', name: 'step', min: 1, value: 100, style: 'width:6.5em' });
  const repeatIn = h('input', { type: 'checkbox', name: 'repeat' });
  // Place line: node 1 and the neighbour it connects to (Java LineEventDetailsInputForm).
  const num = (name: string) => h('input', { type: 'number', name, min: 0, value: 0, style: 'width:4.5em' });
  const c1In = num('x1');
  const r1In = num('y1');
  const DIRS: [string, number, number][] = [
    ['↖ up-left', -1, -1], ['↑ up', -1, 0], ['↗ up-right', -1, 1], ['← left', 0, -1],
    ['→ right', 0, 1], ['↙ down-left', 1, -1], ['↓ down', 1, 0], ['↘ down-right', 1, 1],
  ];
  const dirSel = h('select', { name: 'dir' }, ...DIRS.map(([label], i) => h('option', { value: i }, label)));
  dirSel.value = '4';
  const pickBtn = h('button', { type: 'button', title: 'Click a node on the grid' }, 'Pick on grid');
  pickBtn.addEventListener('click', () => {
    if (!f.pickCell) return;
    say('Click the start node on the grid (Esc to cancel).');
    f.pickCell((cell) => {
      if (!cell) return say('');
      c1In.value = String(cell.col);
      r1In.value = String(cell.row);
      say(`Start node ${cell.col}, ${cell.row}.`);
    });
  });
  let lineInfo: LineInfo | null = null;
  const lineNote = h('small', { class: 'kf-note' }, 'Uses the colour, health, clock and mutation from Draw a pattern.');
  const lineFields = h(
    'div',
    { class: 'kf-sub' },
    h('label', {}, 'From node x ', c1In),
    h('label', {}, ' y ', r1In),
    ' ',
    pickBtn,
    h('label', {}, 'to the node ', dirSel),
    lineNote,
  );
  const fileIn = h('input', { type: 'text', placeholder: 'File name (optional)', class: 'kf-grow' });
  const pictureFields = h('div', { class: 'kf-sub' }, fileIn);
  const submitBtn = h('button', { type: 'submit' }, 'Add');
  const cancelBtn = h('button', { type: 'button', onclick: () => resetForm() }, 'Cancel');
  const syncFields = () => {
    lineFields.hidden = kindSel.value !== 'placeLine';
    pictureFields.hidden = kindSel.value !== 'savePicture';
    cancelBtn.hidden = editingId === null;
    submitBtn.textContent = editingId === null ? 'Add' : 'Save';
  };
  kindSel.addEventListener('change', syncFields);
  function resetForm() {
    editingId = null;
    lineInfo = null;
    nameIn.value = '';
    fileIn.value = '';
    lineNote.textContent = 'Uses the colour, health, clock and mutation from Draw a pattern.';
    syncFields();
    renderEvents();
  }
  function startEdit(e: ScheduledEvent) {
    editingId = e.id;
    nameIn.value = e.name === EVENT_LABELS[e.action.kind] ? '' : e.name;
    kindSel.value = e.action.kind;
    stepIn.value = String(e.stepTarget);
    repeatIn.checked = e.repeat;
    const a = e.action;
    if (a.kind === 'placeLine') {
      c1In.value = String(a.c1);
      r1In.value = String(a.r1);
      const d = DIRS.findIndex(([, dr, dc]) => dr === a.r2 - a.r1 && dc === a.c2 - a.c1);
      dirSel.value = String(Math.max(0, d));
      lineInfo = a.line;
      lineNote.textContent = 'Keeps this event\'s line settings.';
    }
    if (a.kind === 'savePicture') fileIn.value = a.fileName ?? '';
    syncFields();
    renderEvents();
  }

  const buildAction = (): EventAction | string => {
    const kind = kindSel.value as EventKind;
    if (kind === 'placeLine') {
      const { rows, cols } = f.gridSize();
      const c1 = Math.floor(Number(c1In.value));
      const r1 = Math.floor(Number(r1In.value));
      const [, dr, dc] = DIRS[Number(dirSel.value)];
      const r2 = r1 + dr;
      const c2 = c1 + dc;
      const inside = (r: number, c: number) => r >= 0 && c >= 0 && r < rows && c < cols;
      if (!inside(r1, c1) || !inside(r2, c2)) return `Both nodes must be on the ${cols}×${rows} grid.`;
      return { kind, r1, c1, r2, c2, line: lineInfo ?? f.lineInfoForEvents() };
    }
    if (kind === 'savePicture') return fileIn.value.trim() ? { kind, fileName: fileIn.value.trim() } : { kind };
    return { kind } as EventAction;
  };

  const offEvents = f.scheduler.onChange(renderEvents);
  syncFields();
  renderEvents();

  root.append(
    h(
      'section',
      { class: 'kf-section' },
      h('h3', {}, 'Scheduler'),
      lists,
      h(
        'form',
        {
          class: 'kf-event-form',
          onsubmit: (ev) => {
            ev.preventDefault();
            const step = Math.floor(Number(stepIn.value));
            if (!(step >= 1)) return say('Step must be 1 or more.');
            const action = buildAction();
            if (typeof action === 'string') return say(action);
            const event = { name: nameIn.value.trim() || EVENT_LABELS[action.kind], stepTarget: step, repeat: repeatIn.checked, action };
            if (editingId) f.scheduler.update(editingId, event);
            else f.scheduler.add(event);
            say('');
            resetForm();
          },
        },
        h('div', { class: 'kf-row' }, kindSel, nameIn),
        lineFields,
        pictureFields,
        h('div', { class: 'kf-row' }, 'Step ', stepIn, h('label', {}, repeatIn, ' repeat'), submitBtn, cancelBtn),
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

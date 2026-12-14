// Tool definitions. Each tool = a page. To add an option: add a field here and the
// matching field in the Rust options struct (same name, camelCase ↔ snake_case).
import { api } from './api.js';
import { h, icon, toast, debounce, fmtSize, fmtTime, renderFields } from './ui.js';

export const EXT = {
  video: ['mkv', 'mp4', 'm4v', 'mov', 'avi', 'ts', 'm2ts', 'mts', 'webm', 'flv', 'ogm', 'ogv', 'mpg', 'mpeg', 'vob', '3gp', 'divx', 'mk3d'],
  matroska: ['mkv', 'mka', 'mks', 'mk3d', 'webm'],
  subs: ['srt', 'vtt', 'ass', 'ssa'],
  images: ['png', 'jpg', 'jpeg', 'jfif', 'webp', 'bmp', 'gif', 'tif', 'tiff', 'ico', 'tga', 'qoi', 'pnm', 'pbm', 'pgm', 'ppm', 'hdr'],
  audio: ['mp3', 'm4a', 'm4b', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'aif', 'ape', 'wv', 'mka', 'ac3', 'eac3', 'dts', 'mp2', 'caf'],
};

const isExt = (path, list) => list.includes(path.split('.').pop().toLowerCase());
const langOptions = (extra = []) => (ctx) => [...extra, ...ctx.langs.map((l) => [l.code, `${l.name} · ${l.code}`])];
const TITLE_MODES = [['keep', 'Keep as is'], ['filename', 'Use the file name'], ['clear', 'Remove the title'], ['custom', 'Custom text']];

const outputFields = (show = () => true) => [
  { type: 'select', key: 'output', label: 'Save to', default: 'subfolder', show,
    options: [['subfolder', 'Subfolder next to each file'], ['same', 'Same folder as each file'], ['folder', 'One folder…']] },
  { type: 'text', key: 'subfolder', label: 'Subfolder name', default: 'converted', show: (v) => show(v) && v.output === 'subfolder' },
  { type: 'path', key: 'folder', label: 'Output folder', mode: 'folder', show: (v) => show(v) && v.output === 'folder' },
];

function sideCard(title, ...children) {
  return h('div', { class: 'side-card' }, h('div', { class: 'side-title' }, title), ...children);
}

// ---------------------------------------------------------------------------
// Track editor (Tracks & Properties page)
// ---------------------------------------------------------------------------
function trackEditor(page) {
  const state = { tracks: [], edits: {}, file: null };
  let token = 0;
  const fileLabel = h('div', { class: 'te-file' });
  const count = h('span', { class: 'te-count' });
  const reset = h('button', { class: 'btn ghost small', type: 'button', onclick: () => { state.edits = {}; draw(); } }, icon('reset'), 'Discard edits');
  const body = h('div', { class: 'te-body' });
  const langOpts = [['und', 'Undetermined · und'], ...page.ctx.langs.map((l) => [l.code, `${l.name} · ${l.code}`])];
  // tracks tagged "eng" / "ger" show up as English / German in the list
  const norm = (code) => {
    const c = (code || 'und').toLowerCase();
    return page.ctx.langs.find((l) => l.code.toLowerCase() === c || l.alt.includes(c))?.code || code || 'und';
  };

  const edit = (sel, key, value, original) => {
    const e = state.edits[sel] || (state.edits[sel] = {});
    if (value === original) delete e[key]; else e[key] = value;
    if (!Object.keys(e).length) delete state.edits[sel];
    draw();
  };

  function draw() {
    const n = Object.keys(state.edits).length;
    count.textContent = n ? `${n} track${n === 1 ? '' : 's'} edited` : '';
    reset.disabled = !n;
    if (!state.tracks.length) {
      body.replaceChildren(h('div', { class: 'te-empty' }, state.file ? 'This file has no tracks.' : 'Click an MKV in the list to load its tracks.'));
      return;
    }
    const rows = state.tracks.map((t) => {
      const e = state.edits[t.selector] || {};
      const val = (k) => (k in e ? e[k] : k === 'language' ? norm(t.language) : t[k]);
      const cls = (k) => (k in e ? 'changed' : '');
      const options = langOpts.some(([c]) => c === val('language')) ? langOpts : [[val('language'), val('language')], ...langOpts];
      const lang = h('select', { class: cls('language'), onchange: () => edit(t.selector, 'language', lang.value, norm(t.language)) },
        options.map(([c, l]) => h('option', { value: c, selected: c === val('language') }, l)));
      const name = h('input', { type: 'text', class: cls('name'), value: val('name'), placeholder: '(no name)', spellcheck: false,
        onchange: () => edit(t.selector, 'name', name.value, t.name) });
      const flag = (k) => {
        const c = h('input', { type: 'checkbox', checked: !!val(k), onchange: () => edit(t.selector, k, c.checked, t[k]) });
        return h('label', { class: `te-flag ${cls(k)}` }, c);
      };
      const detail = t.dims || (t.channels ? `${t.channels} ch` : '');
      return h('tr', {},
        h('td', {}, h('span', { class: `sel sel-${t.kind}` }, t.selector)),
        h('td', { class: 'te-codec', title: t.codecId }, t.codec, detail ? h('span', { class: 'muted' }, ` · ${detail}`) : null),
        h('td', {}, lang), h('td', {}, name), h('td', {}, flag('default')), h('td', {}, flag('forced')), h('td', {}, flag('enabled')));
    });
    body.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'te-table' },
      h('thead', {}, h('tr', {}, ...['Track', 'Codec', 'Language', 'Name', 'Default', 'Forced', 'Enabled'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows))));
  }

  page.trackEditor = {
    async load(item) {
      const my = ++token;
      if (!item) { state.tracks = []; state.file = null; fileLabel.textContent = ''; draw(); return; }
      fileLabel.textContent = `Loading ${item.name}…`;
      try {
        const info = await api.identify(item.path);
        if (my !== token) return;
        state.tracks = info.tracks;
        state.file = item;
        fileLabel.textContent = info.title ? `${item.name} · “${info.title}”` : item.name;
      } catch (e) {
        if (my !== token) return;
        state.tracks = [];
        fileLabel.textContent = `${item.name}: ${e}`;
      }
      draw();
    },
    edits: () => Object.entries(state.edits).map(([selector, e]) => ({ selector, ...e })),
  };
  draw();
  return h('div', { class: 'card track-editor' },
    h('div', { class: 'card-head' }, h('div', { class: 'card-head-text' }, h('strong', {}, 'Track editor'), fileLabel), h('span', { class: 'grow' }), count, reset),
    body);
}

// ---------------------------------------------------------------------------
// Side panels
// ---------------------------------------------------------------------------
function sidecarPanel(page) {
  const list = h('div', { class: 'sidecars' });
  const cache = new Map();
  let focused = null;
  const show = (item) => {
    focused = item;
    const cars = item ? cache.get(item.path) : null;
    if (!item) { list.replaceChildren(h('div', { class: 'muted' }, 'Select a video to see what will be merged.')); return; }
    if (!cars) { list.replaceChildren(h('div', { class: 'muted' }, 'Scanning…')); return; }
    if (!cars.length) { list.replaceChildren(h('div', { class: 'muted' }, `Nothing found next to ${item.name}.`)); return; }
    list.replaceChildren(...cars.map((c) => h('div', { class: 'sidecar' },
      h('span', { class: `sel sel-${c.kind === 'audio' ? 'audio' : 'subtitles'}` }, c.lang),
      h('div', { class: 'sidecar-main' }, h('div', { class: 'sidecar-file', title: c.path }, c.file),
        h('div', { class: 'muted small' }, [c.kind, c.forced && 'forced', c.sdh && 'SDH', c.name && `“${c.name}”`].filter(Boolean).join(' · '))))));
  };
  const refreshAll = debounce(async () => {
    const q = page.queue;
    if (!q.items.length) { show(null); return; }
    const v = page.values;
    try {
      const res = await api.muxPreview(q.items.map((i) => i.path), v.subtitles, v.audio, v.defaultLang);
      cache.clear();
      res.forEach((r, i) => {
        cache.set(r.video, r.sidecars);
        const item = q.items[i];
        if (!item) return;
        const subs = r.sidecars.filter((c) => c.kind === 'subtitles').length;
        const auds = r.sidecars.length - subs;
        item.note = r.sidecars.length ? [subs && `${subs} subtitle${subs > 1 ? 's' : ''}`, auds && `${auds} audio`].filter(Boolean).join(' + ') + ' found' : 'nothing to merge';
        q.update(i);
      });
      show(focused);
    } catch (e) { list.replaceChildren(h('div', { class: 'err-text' }, String(e))); }
  }, 250);
  page.sidecars = { show: (item) => { show(item); if (item && !cache.has(item.path)) refreshAll(); }, refreshAll };
  show(null);
  return sideCard('Files that will be merged', list,
    h('p', { class: 'field-note' }, 'Name them like the video plus a language: Movie.ar.srt, Movie.eng.ass, Movie.en.forced.srt, Movie.en.sdh.srt, Movie.jpn.mka.'));
}

function cropPanel(page) {
  const makeFrame = (className, ...children) => {
    const image = h('img', { class: 'crop-video-frame', alt: 'Video frame with crop regions marked', hidden: true });
    const masks = Array.from({ length: 4 }, () =>
      h('div', { class: 'crop-mask', hidden: true, 'aria-hidden': true }));
    const border = h('div', { class: 'crop-kept-border', 'aria-hidden': true });
    const status = h('div', { class: 'crop-preview-status', role: 'status', 'aria-live': 'polite' }, 'Select a file to preview its crop.');
    return {
      frame: h('div', { class: className }, image, ...masks, border, status, ...children),
      image,
      masks,
      border,
      status,
    };
  };
  const openButton = h('button', {
    class: 'btn small crop-expand-btn',
    type: 'button',
    title: 'Open full-screen crop editor',
    'aria-label': 'Open full-screen crop editor',
    disabled: true,
    onclick: () => openEditor(),
  }, icon('expand'), 'Expand');
  const preview = makeFrame('crop-frame');
  const editorEdgeSpecs = [
    ['left', 'vertical', 'Left crop edge'],
    ['right', 'vertical', 'Right crop edge'],
    ['top', 'horizontal', 'Top crop edge'],
    ['bottom', 'horizontal', 'Bottom crop edge'],
  ];
  const edgeHandles = Object.fromEntries(editorEdgeSpecs.map(([side, orientation, label]) => [
    side,
    h('div', {
      class: `crop-editor-edge crop-editor-edge-${orientation} crop-editor-edge-${side}`,
      role: 'separator',
      tabindex: 0,
      'aria-orientation': orientation,
      'aria-label': label,
      'aria-valuemin': 0,
      'aria-valuemax': 0,
      'aria-valuenow': 0,
    }),
  ]));
  const editorView = makeFrame('crop-frame crop-editor-frame', ...Object.values(edgeHandles).reverse());
  const range = h('input', {
    class: 'crop-seek',
    type: 'range',
    min: 0,
    max: 0,
    step: 250,
    value: 0,
    disabled: true,
    'aria-label': 'Seek video preview',
  });
  const editorRange = h('input', {
    class: 'crop-seek',
    type: 'range',
    min: 0,
    max: 0,
    step: 250,
    value: 0,
    disabled: true,
    'aria-label': 'Seek video preview',
  });
  const time = h('span', { class: 'muted' }, '0:00 / 0:00');
  const editorTime = h('span', { class: 'muted' }, '0:00 / 0:00');
  const hideToggle = h('input', {
    type: 'checkbox',
    class: 'toggle',
    checked: false,
    disabled: true,
    onchange: () => paint(),
  });
  const hideControl = h('label', { class: 'check small crop-hide-control' }, hideToggle, h('span', {}, 'Hide cropped area'));
  const meta = h('div', { class: 'preview-meta' });
  const editorMeta = h('div', { class: 'crop-editor-output preview-meta' });
  const editorInputs = {};
  const editorSyncToggles = {};
  const editorFields = ['top', 'right', 'bottom', 'left'].map((side) => {
    const label = side[0].toUpperCase() + side.slice(1);
    const input = h('input', {
      type: 'number',
      min: 0,
      max: 8000,
      step: 1,
      value: page.values[side] || 0,
      'aria-label': `${label} crop in pixels`,
    });
    editorInputs[side] = input;
    return h('label', { class: 'crop-editor-field' }, h('span', {}, label), input);
  });
  const editorSyncFields = [
    ['syncLeftRight', 'Synchronize Left / Right'],
    ['syncTopBottom', 'Synchronize Top / Bottom'],
  ].map(([key, label]) => {
    const input = h('input', {
      type: 'checkbox',
      class: 'toggle',
      checked: !!page.values[key],
      'aria-label': label,
    });
    editorSyncToggles[key] = input;
    return h('label', { class: 'check small crop-editor-sync' }, input, h('span', {}, label));
  });
  const editorNote = h('p', { class: 'crop-editor-note field-note', hidden: true }, 'Choose Set crop in the main panel to adjust crop values.');
  const closeButton = h('button', {
    class: 'btn ghost small',
    type: 'button',
    onclick: () => closeEditor(),
  }, icon('x'), 'Close');
  const editorDialog = h('dialog', {
    class: 'crop-editor',
    'aria-labelledby': 'crop-editor-title',
  },
  h('div', { class: 'crop-editor-shell' },
    h('header', { class: 'crop-editor-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, 'Crop'), h('h2', { id: 'crop-editor-title' }, 'Full-screen editor')),
      closeButton),
    h('div', { class: 'crop-editor-body' },
      h('div', { class: 'crop-editor-preview' },
        editorView.frame,
        h('div', { class: 'crop-seek-row' }, editorRange, editorTime)),
      h('aside', { class: 'crop-editor-controls' },
        h('h3', {}, 'Pixels to crop'),
        h('div', { class: 'crop-editor-fields' }, editorFields),
        h('div', { class: 'crop-editor-sync' }, editorSyncFields),
        editorNote,
        editorMeta))));
  const views = [preview, editorView];
  let dims = null;
  let durationMs = 0;
  let path = null;
  let selection = 0;
  let cropRevision = 0;
  let frameRequest = 0;
  const seek = debounce(() => showFrame(), 180);
  let drag = null;

  const cropValues = () => {
    if (page.values.mode === 'clear') return { top: 0, right: 0, bottom: 0, left: 0 };
    return Object.fromEntries(['top', 'right', 'bottom', 'left'].map((side) => [
      side,
      Math.max(0, Math.trunc(Number(page.values[side]) || 0)),
    ]));
  };

  const showFrame = async () => {
    if (!path || !dims) return;
    const request = ++frameRequest;
    const [width, height] = dims;
    const crop = cropValues();
    const croppedWidth = width - crop.left - crop.right;
    const croppedHeight = height - crop.top - crop.bottom;
    if (croppedWidth <= 0 || croppedHeight <= 0) {
      views.forEach((view) => {
        view.image.hidden = true;
        view.status.hidden = false;
        view.status.textContent = 'Crop values exceed the source dimensions.';
      });
      return;
    }
    views.forEach((view) => {
      view.status.hidden = false;
      view.status.textContent = 'Loading preview…';
    });
    try {
      const dataUrl = await api.cropPreview(path, Number(range.value), width, height);
      if (request !== frameRequest) return;
      views.forEach((view) => {
        view.image.src = dataUrl;
        view.image.hidden = false;
      });
      paint();
    } catch (e) {
      if (request !== frameRequest) return;
      views.forEach((view) => {
        view.image.hidden = true;
        view.status.hidden = false;
        view.status.textContent = String(e);
      });
    }
  };

  const updateTime = () => {
    const label = `${fmtTime(Number(range.value))} / ${fmtTime(durationMs)}`;
    time.textContent = label;
    editorTime.textContent = label;
  };

  const seekTo = (source) => {
    range.value = source.value;
    editorRange.value = source.value;
    frameRequest++;
    updateTime();
    seek();
  };
  range.addEventListener('input', () => seekTo(range));
  editorRange.addEventListener('input', () => seekTo(editorRange));

  const syncEditorControls = () => {
    Object.keys(editorInputs).forEach((side) => {
      editorInputs[side].value = String(page.values[side] || 0);
      editorInputs[side].disabled = page.values.mode === 'clear';
    });
    Object.entries(editorSyncToggles).forEach(([key, input]) => {
      input.checked = !!page.values[key];
      input.disabled = page.values.mode === 'clear';
    });
    const canEdit = page.values.mode !== 'clear';
    editorNote.hidden = canEdit;
    editorNote.textContent = canEdit
      ? ''
      : 'Choose Set crop in the main panel to adjust crop values.';
  };

  const paint = () => {
    syncEditorControls();
    if (!dims) return;
    const [width, height] = dims;
    const crop = cropValues();
    const croppedWidth = width - crop.left - crop.right;
    const croppedHeight = height - crop.top - crop.bottom;
    const invalid = croppedWidth <= 0 || croppedHeight <= 0;
    const target = page.values.mode === 'clear' ? `${width}×${height}` : `${croppedWidth}×${croppedHeight}`;
    const size = [
      h('span', {}, `Source ${width}×${height} → `),
      h('strong', { class: invalid ? 'err-text' : '' }, invalid ? 'invalid' : target),
    ];
    meta.replaceChildren(...size);
    editorMeta.replaceChildren(...size.map((node) => node.cloneNode(true)));
    if (invalid) {
      views.forEach((view) => {
        view.status.hidden = false;
        view.status.textContent = 'Crop values exceed the source dimensions.';
      });
      Object.values(edgeHandles).forEach((handle) => { handle.hidden = true; });
      return;
    }

    const top = (crop.top / height) * 100;
    const right = (crop.right / width) * 100;
    const bottom = (crop.bottom / height) * 100;
    const left = (crop.left / width) * 100;
    const hideCropped = hideToggle.checked;
    const cropIsSet = page.values.mode !== 'clear';
    views.forEach((view) => {
      const { image: viewImage, masks, border, frame, status } = view;
      const hideView = view === preview && hideCropped;
      Object.assign(masks[0].style, { top: '0', left: '0', right: '0', height: `${top}%` });
      Object.assign(masks[1].style, { top: `${top}%`, right: '0', bottom: `${bottom}%`, width: `${right}%` });
      Object.assign(masks[2].style, { right: '0', bottom: '0', left: '0', height: `${bottom}%` });
      Object.assign(masks[3].style, { top: `${top}%`, bottom: `${bottom}%`, left: '0', width: `${left}%` });
      masks.forEach((mask, index) => {
        const value = [crop.top, crop.right, crop.bottom, crop.left][index];
        mask.hidden = hideView || !cropIsSet || value === 0;
      });
      const frameWidth = viewImage.naturalWidth || width;
      const frameHeight = viewImage.naturalHeight || height;
      frame.style.aspectRatio = hideView
        ? `${(frameWidth * croppedWidth) / width} / ${(frameHeight * croppedHeight) / height}`
        : `${frameWidth} / ${frameHeight}`;
      if (hideView) {
        viewImage.style.width = `${(width / croppedWidth) * 100}%`;
        viewImage.style.height = `${(height / croppedHeight) * 100}%`;
        viewImage.style.left = `${(-crop.left / croppedWidth) * 100}%`;
        viewImage.style.top = `${(-crop.top / croppedHeight) * 100}%`;
        Object.assign(border.style, { top: '0', right: '0', bottom: '0', left: '0' });
      } else {
        viewImage.style.width = '100%';
        viewImage.style.height = '100%';
        viewImage.style.left = '0';
        viewImage.style.top = '0';
        Object.assign(border.style, {
          top: `${top}%`, right: `${right}%`, bottom: `${bottom}%`, left: `${left}%`,
        });
      }
      if (viewImage.src) {
        viewImage.hidden = false;
        status.hidden = true;
      }
    });
    const editable = page.values.mode === 'set' && !invalid;
    Object.entries(edgeHandles).forEach(([side, handle]) => {
      handle.hidden = !editable;
      const value = crop[side];
      handle.setAttribute('aria-valuemax', String(maxMargin(side)));
      handle.setAttribute('aria-valuenow', String(value));
      handle.setAttribute('aria-valuetext', `${value} pixels`);
      const style = handle.style;
      if (side === 'left') Object.assign(style, { left: `${left}%`, top: `${top}%`, bottom: `${bottom}%` });
      if (side === 'right') Object.assign(style, { right: `${right}%`, top: `${top}%`, bottom: `${bottom}%` });
      if (side === 'top') Object.assign(style, { top: `${top}%`, left: `${left}%`, right: `${right}%` });
      if (side === 'bottom') Object.assign(style, { bottom: `${bottom}%`, left: `${left}%`, right: `${right}%` });
    });
  };
  views.forEach((view) => view.image.addEventListener('load', paint));

  function applyEditorValue(key, value) {
    page.values[key] = value;
    page.tool.onValues?.(page, key, value);
    page.updateRunbar();
  }

  function maxMargin(side) {
    const crop = cropValues();
    const horizontal = side === 'left' || side === 'right';
    const limit = horizontal ? dims[0] : dims[1];
    const pair = horizontal ? ['left', 'right'] : ['top', 'bottom'];
    const sync = page.values[horizontal ? 'syncLeftRight' : 'syncTopBottom'];
    return sync
      ? Math.floor((limit - 1) / 2)
      : limit - 1 - crop[pair[side === pair[0] ? 1 : 0]];
  }

  function resizeSide(side, requested) {
    if (!dims || page.values.mode !== 'set') return;
    const value = Math.max(0, Math.min(maxMargin(side), Math.round(requested)));
    applyEditorValue(side, value);
  }

  const beginDrag = (side, event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (page.values.mode !== 'set' || !dims) return;
    event.preventDefault();
    const handle = edgeHandles[side];
    drag = { side, pointerId: event.pointerId, rect: editorView.frame.getBoundingClientRect() };
    handle.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { side, rect } = drag;
    const horizontal = side === 'left' || side === 'right';
    const position = horizontal
      ? (event.clientX - rect.left) / rect.width
      : (event.clientY - rect.top) / rect.height;
    const fraction = Math.max(0, Math.min(1, position));
    const dimension = horizontal ? dims[0] : dims[1];
    const requested = side === 'left' || side === 'top'
      ? fraction * dimension
      : (1 - fraction) * dimension;
    resizeSide(side, requested);
  };
  const handleKeys = (side, event) => {
    const step = event.shiftKey ? 10 : 1;
    const movement = {
      left: { ArrowLeft: -step, ArrowRight: step },
      right: { ArrowLeft: step, ArrowRight: -step },
      top: { ArrowUp: -step, ArrowDown: step },
      bottom: { ArrowUp: step, ArrowDown: -step },
    }[side][event.key];
    if (movement !== undefined) {
      event.preventDefault();
      resizeSide(side, cropValues()[side] + movement);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      resizeSide(side, event.key === 'Home' ? 0 : maxMargin(side));
    }
  };
  Object.entries(edgeHandles).forEach(([side, handle]) => {
    handle.addEventListener('pointerdown', (event) => beginDrag(side, event));
    handle.addEventListener('pointermove', moveDrag);
    handle.addEventListener('pointerup', () => { drag = null; });
    handle.addEventListener('pointercancel', () => { drag = null; });
    handle.addEventListener('keydown', (event) => handleKeys(side, event));
  });
  Object.entries(editorInputs).forEach(([side, input]) => {
    input.addEventListener('input', () => applyEditorValue(side, Math.max(0, Math.trunc(Number(input.value) || 0))));
  });
  Object.entries(editorSyncToggles).forEach(([key, input]) => {
    input.addEventListener('change', () => applyEditorValue(key, input.checked));
  });
  function openEditor() {
    if (!dims || editorDialog.open) return;
    editorDialog.showModal();
    closeButton.focus();
  }
  function closeEditor() {
    if (editorDialog.open) editorDialog.close();
  }
  function resetCropValues() {
    cropRevision++;
    Object.assign(page.values, { top: 0, right: 0, bottom: 0, left: 0 });
    page.crop.lastEdited = { leftRight: null, topBottom: null };
    page.renderForm();
    page.updateRunbar();
    paint();
  }
  editorDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeEditor();
  });
  editorDialog.addEventListener('close', () => openButton.focus());
  const box = h('div', { class: 'crop-info' },
    preview.frame,
    h('div', { class: 'crop-seek-row' }, range, time),
    hideControl,
    meta);
  page.crop = {
    lastEdited: { leftRight: null, topBottom: null },
    reset: resetCropValues,
    async load(item) {
      const currentSelection = ++selection;
      const currentCropRevision = cropRevision;
      frameRequest++;
      path = item?.path || null;
      dims = null;
      durationMs = 0;
      views.forEach((view) => {
        view.image.hidden = true;
        view.status.hidden = false;
        view.status.textContent = 'Reading video…';
      });
      range.disabled = true;
      editorRange.disabled = true;
      hideToggle.disabled = true;
      openButton.disabled = true;
      range.value = 0;
      editorRange.value = 0;
      range.max = 0;
      editorRange.max = 0;
      meta.textContent = '';
      editorMeta.textContent = '';
      time.textContent = '0:00 / 0:00';
      editorTime.textContent = '0:00 / 0:00';
      if (!item) {
        views.forEach((view) => { view.status.textContent = 'Select a file to preview its crop.'; });
        page.crop.reset();
        return;
      }
      try {
        const info = await api.identify(item.path);
        if (currentSelection !== selection) return;
        const v = info.tracks.find((t) => t.kind === 'video');
        const m = v?.dims?.match(/(\d+)x(\d+)/);
        if (m) {
          dims = [Number(m[1]), Number(m[2])];
          if (currentCropRevision === cropRevision) {
            page.crop.lastEdited = { leftRight: null, topBottom: null };
            const crop = v.cropping || {};
            Object.assign(page.values, {
              top: Number(crop.top) || 0,
              right: Number(crop.right) || 0,
              bottom: Number(crop.bottom) || 0,
              left: Number(crop.left) || 0,
            });
            page.renderForm();
          }
          page.updateRunbar();
          durationMs = info.durationMs || 0;
          range.max = String(Math.max(0, durationMs - 100));
          editorRange.max = range.max;
          range.disabled = durationMs <= 0;
          editorRange.disabled = durationMs <= 0;
          hideToggle.disabled = false;
          openButton.disabled = false;
          updateTime();
          paint();
          showFrame();
        } else views.forEach((view) => { view.status.textContent = 'No video track found.'; });
      } catch (e) {
        if (currentSelection === selection) {
          views.forEach((view) => { view.status.textContent = String(e); });
        }
      }
    },
    paint,
  };
  const heading = h('div', { class: 'side-title crop-preview-title' }, h('span', {}, 'Preview'), openButton);
  return h('div', { class: 'side-card' }, heading, box, editorDialog);
}

function cropSyncField(key, label) {
  return {
    type: 'custom',
    key,
    default: true,
    render: (values, set) => {
      const input = h('input', {
        type: 'checkbox',
        class: 'toggle',
        checked: !!values[key],
        'aria-label': `Synchronize ${label.replace(' / ', ' and ').toLowerCase()} crop values`,
        onchange: () => set(key, input.checked),
      });
      return h('label', { class: 'check small crop-sync' }, input, h('span', {}, label));
    },
  };
}

function presetPanel(page) {
  const out = h('div', { class: 'args' });
  const refresh = debounce(async () => {
    const v = page.values;
    if (v.source === 'file' && !v.optionsFile) { out.replaceChildren(h('div', { class: 'muted' }, 'Load an option file to see its settings.')); return; }
    if (v.source === 'args' && !v.args.trim()) { out.replaceChildren(h('div', { class: 'muted' }, 'Type the arguments to apply.')); return; }
    try {
      const args = await api.presetParse(v.source, v.optionsFile || '', v.args || '');
      out.replaceChildren(h('pre', { class: 'code' }, `mkvmerge -o <output> ${args.map((a) => (/\s/.test(a) || !a ? `"${a}"` : a)).join(' ')} <file>`));
    } catch (e) { out.replaceChildren(h('div', { class: 'err-text' }, String(e))); }
  }, 300);
  page.preset = { refresh };
  return sideCard('Command applied to each file', out);
}

function imagePreview(page) {
  const box = h('div', { class: 'preview muted' }, 'Select an image to preview it.');
  let token = 0;
  page.preview = async (item) => {
    const my = ++token;
    if (!item) { box.textContent = 'Select an image to preview it.'; return; }
    box.textContent = 'Loading…';
    try {
      const t = await api.imageThumb(item.path, 480);
      if (my !== token) return;
      box.replaceChildren(h('img', { src: t.dataUrl, alt: '' }), h('div', { class: 'preview-meta' }, `${t.width}×${t.height} · ${t.format} · ${fmtSize(t.size)}`));
    } catch (e) { if (my === token) box.textContent = String(e); }
  };
  return sideCard('Preview', box);
}

function audioPreview(page) {
  const current = h('div', { class: 'cover-box' });
  const chosen = h('div', { class: 'cover-box' });
  const empty = (text) => h('div', { class: 'cover-empty' }, icon('audio', 'ico big'), h('span', {}, text));
  let token = 0;
  page.coverPreview = {
    async file(item) {
      const my = ++token;
      if (!item) { current.replaceChildren(empty('No file selected')); return; }
      try {
        const url = await api.audioCover(item.path);
        if (my !== token) return;
        current.replaceChildren(url ? h('img', { src: url, alt: '' }) : empty('No embedded cover'));
      } catch { current.replaceChildren(empty('Tags not readable')); }
    },
    async chosen() {
      const v = page.values;
      if (v.cover !== 'set' || !v.coverPath) { chosen.parentElement.hidden = true; return; }
      chosen.parentElement.hidden = false;
      try {
        const t = await api.imageThumb(v.coverPath, 320);
        chosen.replaceChildren(h('img', { src: t.dataUrl, alt: '' }), h('div', { class: 'preview-meta' }, `${t.width}×${t.height} · ${t.format}`));
      } catch (e) { chosen.replaceChildren(h('div', { class: 'err-text' }, String(e))); }
    },
  };
  current.replaceChildren(empty('No file selected'));
  const chosenCard = sideCard('New cover', chosen);
  const wrap = h('div', { class: 'side-stack' }, sideCard('Current cover', current), chosenCard);
  setTimeout(() => page.coverPreview.chosen(), 0);
  return wrap;
}

// ---------------------------------------------------------------------------
// Translation engine panel (bound to settings.translate)
// ---------------------------------------------------------------------------
const AI_PRESETS = [
  ['Ollama', 'http://localhost:11434/v1'],
  ['LM Studio', 'http://localhost:1234/v1'],
  ['llama.cpp', 'http://localhost:8080/v1'],
  ['OpenAI', 'https://api.openai.com/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['Groq', 'https://api.groq.com/openai/v1'],
];

// Models reported by each server URL, so reopening the list is instant.
const modelCache = new Map();

/**
 * Model field: free text plus a dropdown that always lists every model the server has
 * (the chosen one is ticked). Typing narrows the list; opening it never does.
 */
function modelPicker(t, value, onPick) {
  const input = h('input', { type: 'text', value, placeholder: 'e.g. qwen2.5:14b, gpt-4o-mini', spellcheck: false, autocomplete: 'off' });
  const toggle = h('button', { class: 'btn small icon-only', type: 'button', title: 'Show the models on the server' }, icon('chevron'));
  const reload = h('button', { class: 'btn small icon-only', type: 'button', title: 'Ask the server for its models again' }, icon('refresh'));
  const menu = h('div', { class: 'combo-menu', role: 'listbox' });
  let open = false;
  let filter = '';
  let active = -1;
  let shown = [];

  const models = () => modelCache.get(t.openaiBaseUrl.trim());

  async function fetchModels(force) {
    if (!force && models()) return;
    menu.replaceChildren(h('div', { class: 'combo-note' }, h('span', { class: 'spinner' }), 'Loading models…'));
    reload.disabled = true;
    try {
      modelCache.set(t.openaiBaseUrl.trim(), await api.models(t));
    } catch (e) {
      menu.replaceChildren(h('div', { class: 'combo-note err-text' }, String(e)));
      return;
    } finally {
      reload.disabled = false;
    }
    if (open) paint();
  }

  function pick(m) {
    input.value = m;
    onPick(m);
    close();
    input.focus();
  }

  function paint() {
    const all = models();
    if (!all) return;
    const q = filter.trim().toLowerCase();
    shown = q ? all.filter((m) => m.toLowerCase().includes(q)) : all;
    if (!shown.length) {
      menu.replaceChildren(h('div', { class: 'combo-note' }, all.length ? `No model matches "${filter.trim()}"` : 'The server reports no models'));
      return;
    }
    const current = input.value.trim();
    if (active >= shown.length) active = shown.length - 1;
    menu.replaceChildren(...shown.map((m, i) => h('div', {
      class: `combo-item${m === current ? ' on' : ''}${i === active ? ' active' : ''}`, role: 'option', title: m,
      onmousedown: (e) => { e.preventDefault(); pick(m); },
    }, h('span', { class: 'combo-tick' }, m === current ? icon('check') : null), h('span', { class: 'combo-label' }, m))));
    (menu.querySelector('.combo-item.active') || menu.querySelector('.combo-item.on'))?.scrollIntoView({ block: 'nearest' });
  }

  function place() {
    const r = input.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const up = below < 180 && r.top > below;
    Object.assign(menu.style, {
      left: `${r.left}px`,
      width: `${r.width}px`,
      top: up ? '' : `${r.bottom + 4}px`,
      bottom: up ? `${window.innerHeight - r.top + 4}px` : '',
      maxHeight: `${Math.max(140, Math.min(300, (up ? r.top : below) - 8))}px`,
    });
  }

  function onOutside(e) {
    if (!menu.contains(e.target) && e.target !== input && !toggle.contains(e.target)) close();
  }

  function show() {
    if (open) return;
    if (!t.openaiBaseUrl.trim()) { toast('Enter the server URL first', 'info'); return; }
    open = true;
    filter = '';
    active = -1;
    document.body.append(menu);
    place();
    document.addEventListener('mousedown', onOutside, true);
    window.addEventListener('resize', close);
    // the options panel scrolls; keep the menu glued to the field
    document.addEventListener('scroll', place, true);
    if (models()) paint(); else fetchModels(false);
  }

  function close() {
    if (!open) return;
    open = false;
    menu.remove();
    document.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', place, true);
  }

  input.addEventListener('input', () => {
    onPick(input.value);
    filter = input.value;
    active = 0;
    if (!open) show(); else paint();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { show(); return; }
      if (!shown.length) return;
      active = e.key === 'ArrowDown' ? Math.min(shown.length - 1, active + 1) : Math.max(0, active - 1);
      paint();
    } else if (e.key === 'Enter' && open && shown[active]) {
      e.preventDefault();
      pick(shown[active]);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) close(); }, 120));
  // keep focus in the field (also when dragging the menu's scrollbar), so its blur doesn't close the menu
  [toggle, reload, menu].forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
  toggle.addEventListener('click', () => { if (open) close(); else { show(); input.focus(); } });
  reload.addEventListener('click', () => { if (!open) show(); fetchModels(true); });

  return h('div', { class: 'path-input combo' }, input, toggle, reload);
}

function enginePanel(page) {
  const ctx = page.ctx;
  const t = ctx.settings.translate;
  const save = debounce(() => ctx.saveSettings(), 400);
  const root = h('div', { class: 'fields' });
  const result = h('div', { class: 'test-result muted' });
  const isAi = (v) => v.provider === 'openai';

  const fields = [
    { type: 'segmented', key: 'provider', label: 'Engine', options: [['google', 'Google'], ['google_cloud', 'Google Cloud'], ['openai', 'AI model']] },
    { type: 'note', text: 'Free Google Translate, no key needed. Fine for normal use; very large batches can get rate-limited.', show: (v) => v.provider === 'google' },
    { type: 'password', key: 'googleApiKey', label: 'Google Cloud API key', show: (v) => v.provider === 'google_cloud' },
    { type: 'custom', label: 'Server', show: isAi, render: (v, set) => h('div', { class: 'preset-chips' },
      AI_PRESETS.map(([name, url]) => h('button', { type: 'button', class: `chip-btn${v.openaiBaseUrl === url ? ' on' : ''}`, onclick: () => { set('openaiBaseUrl', url); draw(); } }, name))) },
    { type: 'text', key: 'openaiBaseUrl', label: 'Base URL (OpenAI-compatible)', placeholder: 'http://localhost:11434/v1', show: isAi },
    { type: 'password', key: 'openaiApiKey', label: 'API key', placeholder: 'not needed for local servers', show: isAi },
    { type: 'custom', label: 'Model', show: isAi, render: (v, set) => modelPicker(t, v.openaiModel, (m) => set('openaiModel', m)) },
    { type: 'row', show: isAi, children: [
      { type: 'number', key: 'batchSize', label: 'Lines / request', min: 1, max: 200 },
      { type: 'number', key: 'timeoutSecs', label: 'Timeout (s)', min: 10, max: 1800 },
    ] },
    { type: 'number', key: 'parallelRequests', label: 'Parallel requests', min: 1, max: 8, show: isAi,
      hint: 'Batches translated at the same time. Raise it only if your server runs several predictions at once (LM Studio: "Max concurrent predictions", Ollama: OLLAMA_NUM_PARALLEL).' },
    { type: 'range', key: 'temperature', label: 'Temperature', min: 0, max: 1, step: 0.05, show: isAi },
    { type: 'textarea', key: 'contextHint', label: 'Extra instructions', rows: 3, show: isAi,
      placeholder: 'e.g. Anime series, keep Japanese honorifics. Use Modern Standard Arabic.' },
  ];

  function draw() {
    root.replaceChildren();
    renderFields(root, fields, t, () => save(), { api, langs: ctx.langs });
  }
  draw();
  const test = h('button', { class: 'btn small', type: 'button', onclick: async () => {
    test.disabled = true;
    result.className = 'test-result muted';
    result.textContent = 'Testing…';
    try {
      await ctx.saveSettings();
      const out = await api.testTranslate(t, page.values.target || 'ar');
      result.className = 'test-result ok-text';
      result.textContent = `✓ ${out}`;
    } catch (e) {
      result.className = 'test-result err-text';
      result.textContent = String(e);
    }
    test.disabled = false;
  } }, icon('check'), 'Test engine');
  return sideCard('Engine', root, h('div', { class: 'test-row' }, test), result);
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------
export const TOOLS = [
  {
    id: 'remux', job: 'remux', group: 'Matroska', label: 'Remux', icon: 'remux', requires: 'mkvtoolnix',
    title: 'Remux to MKV', startLabel: 'Remux', excludeMkvOption: true,
    blurb: 'Rewrap MP4, AVI, TS, MOV or MKV into Matroska without re-encoding. Drop unwanted languages, fix default tracks and strip extras in the same pass.',
    accept: EXT.video, acceptLabel: 'MKV · MP4 · AVI · TS · M2TS · MOV · WebM · FLV · MPG · VOB',
    fields: [
      { type: 'heading', label: 'Keep tracks' },
      { type: 'text', key: 'audioLangs', label: 'Audio languages', placeholder: 'all, or e.g. jpn, eng', hint: 'Files with no matching audio are skipped, never made silent.' },
      { type: 'text', key: 'subtitleLangs', label: 'Subtitle languages', placeholder: 'all, or e.g. ara, eng' },
      { type: 'heading', label: 'Default tracks' },
      { type: 'select', key: 'defaultAudio', label: 'Default audio', options: langOptions([['', 'Leave as is']]), default: '' },
      { type: 'select', key: 'defaultSubtitle', label: 'Default subtitles', options: langOptions([['', 'Leave as is'], ['none', 'No default subtitle']]), default: '' },
      { type: 'heading', label: 'Clean up' },
      { type: 'check', key: 'noAttachments', label: 'Remove attachments', hint: 'fonts, cover images' },
      { type: 'check', key: 'noChapters', label: 'Remove chapters' },
      { type: 'check', key: 'noGlobalTags', label: 'Remove global tags' },
      { type: 'heading', label: 'Title & chapters' },
      { type: 'select', key: 'titleMode', label: 'Title', options: TITLE_MODES },
      { type: 'text', key: 'title', label: 'Custom title', show: (v) => v.titleMode === 'custom' },
      { type: 'number', key: 'chapterMinutes', label: 'Chapter every … minutes', min: 0, max: 600, hint: '0 = off. Replaces existing chapters.' },
    ],
  },
  {
    id: 'props', job: 'props', group: 'Matroska', label: 'Tracks & Tags', icon: 'props', requires: 'mkvtoolnix',
    title: 'Tracks & Properties', startLabel: 'Apply changes',
    blurb: 'Edit track languages, names and default / forced flags, set the title, add a cover, strip chapters, tags or attachments. Written straight into the MKV header in a second, with no remux.',
    accept: EXT.matroska, acceptLabel: 'MKV · MKA · MKS · WebM',
    fields: [
      { type: 'heading', label: 'File' },
      { type: 'select', key: 'titleMode', label: 'Title', options: TITLE_MODES },
      { type: 'text', key: 'title', label: 'Custom title', show: (v) => v.titleMode === 'custom' },
      { type: 'path', key: 'cover', label: 'Cover image', mode: 'file', filters: [{ name: 'Images', extensions: EXT.images }], placeholder: 'none', hint: 'Stored as the cover.jpg attachment. Replaces an existing cover.' },
      { type: 'heading', label: 'Remove' },
      { type: 'check', key: 'deleteChapters', label: 'Chapters' },
      { type: 'check', key: 'deleteTags', label: 'All tags' },
      { type: 'check', key: 'deleteAttachments', label: 'All attachments', hint: 'includes fonts used by ASS subtitles' },
      { type: 'note', text: 'Track edits from the editor are applied to every file by position (a1 = first audio track), which suits episodes of one release.' },
    ],
    main: (page) => trackEditor(page),
    onFocus: (item, page) => page.trackEditor.load(item),
    collect: (v, page) => ({ ...v, edits: page.trackEditor.edits() }),
    onDrop: (paths, page) => {
      const img = paths.find((p) => isExt(p, EXT.images));
      if (img) { page.setValues({ cover: img }); toast('Cover image set', 'ok', 1800); }
      return paths.filter((p) => !isExt(p, EXT.images));
    },
  },
  {
    id: 'extract', job: 'extract', group: 'Matroska', label: 'Extract', icon: 'extract', requires: 'mkvtoolnix',
    title: 'Extract Tracks', startLabel: 'Extract',
    blurb: 'Pull audio, subtitles, video, attachments (fonts) and chapters out of MKV or any video file (MP4, AVI, TS, MOV…) into separate files, named by track and language.',
    accept: [...new Set([...EXT.video, ...EXT.matroska, 'wmv', 'asf', 'rm', 'rmvb', 'f4v', 'mxf', 'tp', 'trp'])],
    acceptLabel: 'MKV · MP4 · AVI · TS · M2TS · MOV · WebM · WMV · MKA · MKS…',
    fields: [
      { type: 'heading', label: 'What to extract' },
      { type: 'check', key: 'audio', label: 'Audio tracks', default: true },
      { type: 'check', key: 'audioAsMka', label: 'All audio into one .mka file', hint: 'instead of raw streams (.aac, .ac3, .flac…)', show: (v) => v.audio },
      { type: 'check', key: 'subtitles', label: 'Subtitle tracks', default: true },
      { type: 'check', key: 'video', label: 'Video track' },
      { type: 'check', key: 'attachments', label: 'Attachments', hint: 'fonts, covers' },
      { type: 'check', key: 'chapters', label: 'Chapters (XML)' },
      { type: 'text', key: 'langs', label: 'Only these languages', placeholder: 'all, or e.g. ara, eng', hint: 'Applies to audio and subtitle tracks.' },
      { type: 'heading', label: 'Output' },
      { type: 'check', key: 'singleFolder', label: 'All files in one folder', default: true, hint: 'off: each file gets its own <name>_extracted folder' },
      { type: 'path', key: 'outDir', mode: 'folder', label: 'Output folder', placeholder: 'next to each file, in an "extracted" folder' },
    ],
    validate: (v) => (v.audio || v.subtitles || v.video || v.attachments || v.chapters ? null : 'Pick at least one thing to extract.'),
  },
  {
    id: 'mux', job: 'mux', group: 'Matroska', label: 'Add Subtitles', icon: 'mux', requires: 'mkvtoolnix',
    title: 'Add Subtitles & Audio', startLabel: 'Merge',
    blurb: 'Merge the subtitle and audio files that sit next to each video into it. Languages and forced / SDH flags come from the file names, text encodings are detected automatically.',
    accept: EXT.video, acceptLabel: 'Videos: MKV · MP4 · AVI · TS · MOV…',
    fields: [
      { type: 'heading', label: 'Look for' },
      { type: 'check', key: 'subtitles', label: 'Subtitles', hint: 'srt, ass, ssa, vtt, sup, idx/sub', default: true },
      { type: 'check', key: 'audio', label: 'Audio', hint: 'mka, aac, ac3, eac3, dts, flac, mp3, opus…' },
      { type: 'select', key: 'defaultLang', label: 'Language when the name has none', options: langOptions([['und', 'Undetermined']]), default: 'und' },
      { type: 'heading', label: 'Tracks' },
      { type: 'check', key: 'makeDefault', label: 'Make the first added subtitle the default', default: true },
      { type: 'check', key: 'removeExistingSubs', label: 'Replace the existing subtitle tracks' },
      { type: 'check', key: 'disposeSidecars', label: 'Move merged files away afterwards', hint: 'follows the backup / Recycle Bin rule in Settings' },
    ],
    side: (page) => sidecarPanel(page),
    onFocus: (item, page) => page.sidecars.show(item),
    onQueueChange: (page) => page.sidecars.refreshAll(),
    onValues: (page) => page.sidecars.refreshAll(),
    afterJob: (page) => page.sidecars.refreshAll(),
  },
  {
    id: 'crop', job: 'crop', group: 'Matroska', label: 'Crop', icon: 'crop', requires: 'mkvtoolnix',
    title: 'Crop', startLabel: 'Apply',
    blurb: 'Set Matroska pixel-crop values so players hide black bars without re-encoding. MKV files change instantly in place; other formats are remuxed to MKV with the crop.',
    accept: EXT.video, acceptLabel: 'MKV · MP4 · AVI · TS · MOV…',
    fields: [
      { type: 'segmented', key: 'mode', label: 'Action', options: [['set', 'Set crop'], ['clear', 'Remove crop']] },
      { type: 'row', label: 'Pixels to crop', show: (v) => v.mode === 'set', children: [
        { type: 'number', key: 'top', label: 'Top', min: 0, max: 8000 },
        { type: 'number', key: 'right', label: 'Right', min: 0, max: 8000 },
        { type: 'number', key: 'bottom', label: 'Bottom', min: 0, max: 8000 },
        { type: 'number', key: 'left', label: 'Left', min: 0, max: 8000 },
      ] },
      { type: 'row', label: 'Sync values', show: (v) => v.mode === 'set', children: [
        cropSyncField('syncLeftRight', 'Left / Right'),
        cropSyncField('syncTopBottom', 'Top / Bottom'),
      ] },
      { type: 'note', text: 'mpv, VLC and MPC-HC honour pixel crop. Some TVs and hardware players ignore it.' },
    ],
    side: (page) => cropPanel(page),
    onFocus: (item, page) => page.crop.load(item),
    onValues: (page, key) => {
      const pairs = [
        { flag: 'syncLeftRight', first: 'left', second: 'right', memory: 'leftRight' },
        { flag: 'syncTopBottom', first: 'top', second: 'bottom', memory: 'topBottom' },
      ];
      const edited = pairs.find((pair) => key === pair.first || key === pair.second);
      if (edited) {
        page.crop.lastEdited[edited.memory] = key;
        if (page.values[edited.flag]) {
          const other = key === edited.first ? edited.second : edited.first;
          page.values[other] = page.values[key];
          const input = page.form.byKey[other]?.querySelector('input[type="number"]');
          if (input) input.value = String(page.values[key]);
        }
      } else {
        const enabled = pairs.find((pair) => key === pair.flag);
        if (enabled && page.values[key]) {
          const source = page.crop.lastEdited[enabled.memory] || enabled.first;
          const other = source === enabled.first ? enabled.second : enabled.first;
          page.values[other] = page.values[source];
          const input = page.form.byKey[other]?.querySelector('input[type="number"]');
          if (input) input.value = String(page.values[source]);
        }
      }
      page.crop.paint();
    },
    afterJob: (page) => {
      queueMicrotask(() => page.crop.reset());
    },
    collect: (v) => ({ top: v.top, right: v.right, bottom: v.bottom, left: v.left, clear: v.mode === 'clear' }),
    validate: (v) => (v.mode === 'set' && !(v.top || v.right || v.bottom || v.left) ? 'Enter at least one crop value.' : null),
  },
  {
    id: 'preset', job: 'preset', group: 'Matroska', label: 'Custom mkvmerge', icon: 'preset', requires: 'mkvtoolnix',
    title: 'Custom mkvmerge Preset', startLabel: 'Run preset',
    blurb: 'Apply the same mkvmerge settings to many files: load an option file saved from MKVToolNix GUI (Multiplexer → Create option file) or type the arguments yourself.',
    accept: EXT.video, acceptLabel: 'MKV · MP4 · AVI · TS · MOV…',
    fields: [
      { type: 'segmented', key: 'source', label: 'Preset from', options: [['file', 'Option file (.json)'], ['args', 'Typed arguments']] },
      { type: 'path', key: 'optionsFile', label: 'MKVToolNix option file', mode: 'file', filters: [{ name: 'Option files', extensions: ['json'] }], show: (v) => v.source === 'file' },
      { type: 'textarea', key: 'args', label: 'mkvmerge arguments', rows: 5, show: (v) => v.source === 'args',
        placeholder: '--no-attachments --audio-tracks jpn --default-track-flag 2:yes', hint: 'Leave out -o and the input file; they are added for every file.' },
    ],
    side: (page) => presetPanel(page),
    init: (page) => page.preset.refresh(),
    onValues: (page) => page.preset.refresh(),
    onDrop: (paths, page) => {
      const json = paths.find((p) => isExt(p, ['json']));
      if (json) { page.setValues({ source: 'file', optionsFile: json }); toast('Option file loaded', 'ok', 1800); }
      return paths.filter((p) => !isExt(p, ['json']));
    },
  },
  {
    id: 'translate', job: 'translate', group: 'Subtitles', label: 'Translate', icon: 'translate', requires: null,
    title: 'Translate Subtitles', startLabel: 'Translate',
    blurb: 'Translate SRT, VTT and ASS files, or the subtitle track inside MKV files, with Google or any OpenAI-compatible AI, including local models in Ollama or LM Studio. Timing and styling stay intact.',
    accept: [...EXT.subs, ...EXT.matroska], acceptLabel: 'SRT · VTT · ASS · SSA · MKV with text subtitles',
    fields: [
      { type: 'heading', label: 'Languages' },
      { type: 'select', key: 'source', label: 'From', options: langOptions([['auto', 'Detect automatically']]), default: 'auto' },
      { type: 'select', key: 'target', label: 'To', options: langOptions(), default: 'ar' },
      { type: 'heading', label: 'MKV files' },
      { type: 'text', key: 'trackLang', label: 'Track to translate', placeholder: 'first text track, or a language e.g. eng' },
      { type: 'check', key: 'muxBack', label: 'Add the translation to the MKV as a new track', hint: 'otherwise saved as Movie.<lang>.srt next to it' },
      { type: 'check', key: 'setDefault', label: 'Make it the default subtitle', show: (v) => v.muxBack },
    ],
    side: (page) => enginePanel(page),
    validate: (v) => (!v.target ? 'Choose a target language.' : v.source === v.target ? 'Source and target language are the same.' : null),
    beforeStart: async (page) => { await page.ctx.saveSettings(); },
  },
  {
    id: 'images', job: 'images', group: 'Media', label: 'Images', icon: 'image', requires: null,
    title: 'Image Converter', startLabel: 'Convert',
    blurb: 'Convert between PNG, JPG, WebP, BMP, GIF, TIFF, ICO, TGA and QOI, resize, and fix phone photo rotation. Uses every CPU core.',
    accept: EXT.images, acceptLabel: 'PNG · JPG · WebP · BMP · GIF · TIFF · ICO · TGA · QOI · HDR · PNM',
    fields: [
      { type: 'heading', label: 'Format' },
      { type: 'select', key: 'format', label: 'Convert to', default: 'webp', options: [
        ['png', 'PNG · lossless'], ['jpg', 'JPG'], ['webp', 'WebP'], ['bmp', 'BMP'], ['gif', 'GIF · first frame'],
        ['tiff', 'TIFF'], ['ico', 'ICO · multi-size icon'], ['tga', 'TGA'], ['qoi', 'QOI']] },
      { type: 'check', key: 'webpLossless', label: 'Lossless WebP', show: (v) => v.format === 'webp' },
      { type: 'range', key: 'quality', label: 'Quality', min: 1, max: 100, default: 85, show: (v) => v.format === 'jpg' || (v.format === 'webp' && !v.webpLossless) },
      { type: 'color', key: 'background', label: 'Fill transparent areas with', default: '#ffffff', show: (v) => v.format === 'jpg' },
      { type: 'check', key: 'autoOrient', label: 'Rotate using EXIF orientation', default: true },
      { type: 'heading', label: 'Size' },
      { type: 'segmented', key: 'resize', label: 'Resize', options: [['none', 'Original'], ['fit', 'Fit inside'], ['percent', 'Scale %']] },
      { type: 'row', show: (v) => v.resize === 'fit', children: [
        { type: 'number', key: 'maxWidth', label: 'Max width', min: 1, max: 30000, default: 1920 },
        { type: 'number', key: 'maxHeight', label: 'Max height', min: 1, max: 30000, default: 1920 },
      ] },
      { type: 'range', key: 'percent', label: 'Scale (%)', min: 5, max: 400, default: 50, show: (v) => v.resize === 'percent' },
      { type: 'heading', label: 'Output' },
      ...outputFields(),
      { type: 'check', key: 'overwrite', label: 'Replace files with the same name', hint: 'the source image itself is never overwritten' },
      { type: 'number', key: 'threads', label: 'Parallel jobs', min: 0, max: 64, hint: '0 = all CPU cores' },
    ],
    side: (page) => imagePreview(page),
    onFocus: (item, page) => page.preview(item),
    validate: (v) => (v.output === 'folder' && !v.folder ? 'Choose the output folder.' : null),
  },
  {
    id: 'audio', job: 'audio', group: 'Media', label: 'Audio', icon: 'audio', requires: 'ffmpeg',
    title: 'Audio Converter & Cover Art', startLabel: 'Process', excludeVideoOption: true, fileFilterOption: true,
    blurb: 'Convert audio, or the audio of videos, to MP3, AAC, Opus, Ogg, FLAC, WAV or ALAC, and embed, replace, remove or save cover art. Cover changes only touch the tags, the audio is never re-encoded for them.',
    accept: [...EXT.audio, ...EXT.video], acceptLabel: 'MP3 · M4A · FLAC · WAV · OGG · OPUS · WMA · AIFF · APE… and videos',
    fields: [
      { type: 'heading', label: 'Conversion' },
      { type: 'check', key: 'convert', label: 'Convert format', default: true, hint: 'turn off to only change covers of the files in place' },
      { type: 'select', key: 'format', label: 'Format', default: 'mp3', show: (v) => v.convert, options: [
        ['mp3', 'MP3'], ['m4a', 'AAC (.m4a)'], ['opus', 'Opus'], ['ogg', 'Ogg Vorbis'], ['flac', 'FLAC · lossless'], ['alac', 'ALAC (.m4a) · lossless'], ['wav', 'WAV · 16-bit PCM']] },
      { type: 'select', key: 'bitrate', label: 'Bitrate', numeric: true, default: 0, show: (v) => v.convert && ['mp3', 'm4a', 'opus', 'ogg'].includes(v.format), options: [
        [0, 'Auto (high quality)'], [96, '96 kbps'], [128, '128 kbps'], [160, '160 kbps'], [192, '192 kbps'], [256, '256 kbps'], [320, '320 kbps']] },
      { type: 'row', show: (v) => v.convert, children: [
        { type: 'select', key: 'sampleRate', label: 'Sample rate', numeric: true, default: 0, options: [[0, 'Keep'], [44100, '44.1 kHz'], [48000, '48 kHz'], [96000, '96 kHz']] },
        { type: 'select', key: 'channels', label: 'Channels', numeric: true, default: 0, options: [[0, 'Keep'], [1, 'Mono'], [2, 'Stereo']] },
      ] },
      ...outputFields((v) => v.convert),
      { type: 'heading', label: 'Cover art' },
      { type: 'select', key: 'cover', label: 'Cover', default: 'keep', options: [
        ['keep', 'Keep the existing cover'], ['set', 'Set one image for all files'], ['auto', 'Use the image in each folder'], ['remove', 'Remove covers'], ['extract', 'Save the embedded cover as an image']] },
      { type: 'path', key: 'coverPath', label: 'Cover image', mode: 'file', filters: [{ name: 'Images', extensions: EXT.images }], show: (v) => v.cover === 'set', hint: 'Tip: drop an image on this page.' },
      { type: 'note', text: 'Uses Song.jpg next to Song.mp3, otherwise a cover, folder, front or album image (.jpg .png .webp).', show: (v) => v.cover === 'auto' },
      { type: 'select', key: 'coverMax', label: 'Resize cover to', numeric: true, default: 1200, show: (v) => v.cover === 'set' || v.cover === 'auto', options: [
        [0, 'Original size'], [600, '600 px'], [1000, '1000 px'], [1200, '1200 px'], [1500, '1500 px']] },
      { type: 'heading', label: 'Performance' },
      { type: 'number', key: 'threads', label: 'Parallel jobs', min: 1, max: 16, default: 2 },
    ],
    side: (page) => audioPreview(page),
    onFocus: (item, page) => page.coverPreview.file(item),
    onValues: (page, key) => { if (key === 'cover' || key === 'coverPath') page.coverPreview.chosen(); },
    validate: (v) => {
      if (!v.convert && v.cover === 'keep') return 'Nothing to do: turn on conversion or choose a cover action.';
      if (v.cover === 'set' && !v.coverPath) return 'Choose the cover image.';
      if (v.convert && v.output === 'folder' && !v.folder) return 'Choose the output folder.';
      return null;
    },
    onDrop: (paths, page) => {
      const img = paths.find((p) => isExt(p, EXT.images));
      if (img) { page.setValues({ cover: 'set', coverPath: img }); toast('Cover image set', 'ok', 1800); }
      return paths.filter((p) => !isExt(p, EXT.images));
    },
  },
];

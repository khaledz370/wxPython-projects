// Settings page with an editable draft and explicit Save / Discard actions.
import { api } from './api.js';
import { h, icon, renderFields, toast } from './ui.js';

export class SettingsPage {
  constructor(ctx) {
    this.ctx = ctx;
    this.tool = { id: 'settings', title: 'Settings' };
    this.draft = { ...ctx.settings };
    this.changed = new Set();
    this.saving = false;
    this.el = this.build();
  }

  build() {
    const ctx = this.ctx;
    this.statusBox = h('div', { class: 'tool-tiles' });
    this.form = h('div', { class: 'fields settings-fields' });
    this.saveBtn = h('button', {
      class: 'btn primary small', type: 'button', onclick: () => this.save(),
    }, icon('check'), 'Save settings');
    this.discardBtn = h('button', {
      class: 'btn small', type: 'button', onclick: () => this.discard(),
    }, icon('reset'), 'Discard');
    this.dirtyText = h('span', { class: 'settings-dirty', role: 'status' });
    this.actions = h('div', { class: 'settings-actions' }, this.saveBtn, this.discardBtn, this.dirtyText);
    this.renderForm();

    return h('section', { class: 'page settings-page', 'data-tool': 'settings', hidden: true },
      h('header', { class: 'page-head' }, h('div', {},
        h('div', { class: 'eyebrow' }, 'App'),
        h('h1', {}, 'Settings'),
        h('p', {}, 'Changes stay here until you save them.'))),
      h('div', { class: 'settings-body' },
        h('div', { class: 'card settings-card' },
          h('div', { class: 'card-head' }, h('strong', {}, 'Programs found'), h('span', { class: 'grow' }),
            h('button', { class: 'btn ghost small', type: 'button', onclick: () => ctx.refreshTools() }, icon('refresh'), 'Check again')),
          this.statusBox),
        h('div', { class: 'card settings-card' }, this.form)),
      this.actions);
  }

  renderForm() {
    const ctx = this.ctx;
    const s = this.draft;
    this.form.replaceChildren();
    renderFields(this.form, [
      { type: 'heading', label: 'External programs' },
      { type: 'path', key: 'mkvtoolnixDir', label: 'MKVToolNix folder', mode: 'folder', placeholder: 'auto-detect (C:\\Program Files\\MKVToolNix, PATH)' },
      { type: 'path', key: 'ffmpegPath', label: 'ffmpeg.exe', mode: 'file', filters: [{ name: 'ffmpeg', extensions: ['exe'] }], placeholder: 'auto-detect (PATH, C:\\ffmpeg)' },
      { type: 'heading', label: 'Safety' },
      { type: 'segmented', key: 'originalPolicy', label: 'When a new file replaces its source, the original goes to',
        options: [['backup', 'Backup folder', 'folder'], ['keep', 'Keep renamed', 'file'], ['folder', 'Specific folder', 'folders']] },
      { type: 'path', key: 'backupFolder', label: 'Put backups in', mode: 'folder', placeholder: 'e.g. C:\\Users\\you\\Downloads', show: (v) => v.originalPolicy === 'folder',
        hint: 'The backup folder is created here unless “backup in same directory” is on. Moving to another drive copies the file, which takes longer.' },
      { type: 'text', key: 'backupDir', label: 'Backup folder name', placeholder: 'mkv_old', show: (v) => v.originalPolicy === 'backup' || v.originalPolicy === 'folder',
        hint: 'By default, backups go to the source drive root or an absolute path you enter here. Turn on “backup in same directory” to use this folder name beside each source file.' },
      { type: 'segmented', key: 'backupIcon', label: 'Backup folder icon', show: (v) => v.originalPolicy === 'backup' || v.originalPolicy === 'folder',
        options: [['trash', 'Red trash', 'trash'], ['none', 'Default folder', 'folder']],
        hint: 'Stamps the backup folder with a custom icon in Explorer.' },
      { type: 'note', text: 'Every tool writes to a temporary file first and only swaps it in after the job finished successfully. Failures and Cancel never touch your originals, and the free disk space is checked before remuxing.' },
      { type: 'heading', label: 'Translation model' },
      { type: 'check', key: 'autoLoadTranslation', icon: 'translate', label: 'Load the model automatically when the app starts',
        hint: 'Off by default. You can still load it from the Translate page whenever you need it.' },
      { type: 'heading', label: 'Speed' },
      { type: 'number', key: 'parallelFiles', label: 'Files at the same time', min: 1, max: 16,
        hint: 'Remux, tracks, extract, add subtitles, crop, properties and presets. mkvmerge uses one CPU core per file, so 2-4 is faster on big batches. Keep it low for files on a network share or a hard disk.' },
      { type: 'heading', label: 'Appearance' },
      { type: 'segmented', key: 'theme', label: 'Theme', options: [['dark', 'Dark', 'moon'], ['light', 'Light', 'sun']] },
    ], s, (key) => {
      if (Object.is(s[key], ctx.settings[key])) this.changed.delete(key);
      else this.changed.add(key);
      if (key === 'theme') ctx.applyTheme(s.theme);
      this.updateActions();
    }, { api });
    this.updateActions();
  }

  updateActions() {
    const dirty = this.changed.size > 0;
    this.actions.hidden = !dirty;
    this.saveBtn.disabled = this.discardBtn.disabled = !dirty || this.saving;
    this.dirtyText.textContent = this.saving ? 'Saving…' : 'Unsaved changes';
    this.dirtyText.classList.toggle('unsaved', dirty);
  }

  async save() {
    if (!this.changed.size || this.saving) return;
    this.saving = true;
    this.updateActions();
    const next = { ...this.ctx.settings };
    for (const key of this.changed) next[key] = this.draft[key];
    try {
      await api.saveSettings(next);
      this.ctx.settings = next;
      this.draft = { ...next };
      this.changed.clear();
      this.renderForm();
      this.ctx.refreshTools();
      toast('Settings saved', 'ok', 1500);
    } catch (e) {
      toast(`Could not save settings: ${e}`, 'error');
    } finally {
      this.saving = false;
      this.updateActions();
    }
  }

  discard() {
    if (!this.changed.size || this.saving) return;
    this.draft = { ...this.ctx.settings };
    this.changed.clear();
    this.ctx.applyTheme(this.draft.theme);
    this.renderForm();
  }

  setToolStatus(status) {
    const names = { mkvtoolnix: ['MKVToolNix', 'Remux, tracks, extract, subtitles, crop, presets. Free at mkvtoolnix.download'],
      ffmpeg: ['ffmpeg', 'Audio conversion. Free at ffmpeg.org (gyan.dev builds for Windows)'] };
    this.statusBox.replaceChildren(...status.map((t) => h('div', { class: `tool-tile ${t.path ? 'ok' : 'bad'}` },
      h('div', { class: 'tile-dot' }),
      h('div', { class: 'tile-text' },
        h('strong', {}, names[t.id][0]),
        h('div', { class: 'small' }, t.version || 'Not found'),
        h('div', { class: 'muted small mono' }, t.path || names[t.id][1])))));
  }
}

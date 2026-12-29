// Thin wrapper around the Rust commands (src-tauri/src/commands.rs).
const T = window.__TAURI__;

export const invoke = (cmd, args = {}) => T.core.invoke(cmd, args);
export const listen = (event, cb) => T.event.listen(event, cb);
export const appWindow = () => T.window.getCurrentWindow();

export const api = {
  settings: () => invoke('get_settings'),
  saveSettings: (settings) => invoke('save_settings', { settings }),
  toolStatus: () => invoke('tool_status'),
  languages: () => invoke('languages'),
  pickFiles: (title, filters = [], multiple = true) => invoke('pick_files', { title, filters, multiple }),
  pickFolder: (title) => invoke('pick_folder', { title }),
  /** Resolves with the full sorted list; `onBatch(entries)` gets files as soon as they are found. */
  scan: (paths, exts, recursive, onBatch) => {
    const onBatchCh = new T.core.Channel();
    onBatchCh.onmessage = (entries) => onBatch?.(entries);
    return invoke('scan_paths', { paths, exts, recursive, onBatch: onBatchCh });
  },
  identify: (path) => invoke('mkv_identify', { path }),
  muxPreview: (files, subtitles, audio, defaultLang) =>
    invoke('mux_preview', { files, subtitles, audio, defaultLang }),
  presetParse: (source, optionsFile, args) => invoke('preset_parse', { source, optionsFile, args }),
  startJob: (kind, files, options) => invoke('start_job', { kind, files, options }),
  appendJob: (id, files, scanning) => invoke('append_job', { id, files, scanning }),
  cancelJob: (id) => invoke('cancel_job', { id }),
  pauseJob: (id, paused) => invoke('pause_job', { id, paused }),
  imageThumb: (path, size = 360) => invoke('image_thumb', { path, size }),
  audioCover: (path) => invoke('audio_cover', { path }),
  cropPreview: (path, timeMs, width, height) =>
    invoke('crop_preview', { path, timeMs, width, height }),
  translationStatus: () => invoke('translation_status'),
  loadTranslation: () => invoke('load_translation'),
  unloadTranslation: () => invoke('unload_translation'),
  downloadTranslation: () => invoke('download_translation'),
  reveal: (path) => invoke('reveal_path', { path }),
  minimizeToTray: () => invoke('minimize_to_tray'),
  minimizeWindow: () => invoke('minimize_window'),
  toggleMaximizeWindow: () => invoke('toggle_maximize_window'),
  isWindowMaximized: () => invoke('is_window_maximized'),
  closeWindow: () => invoke('close_window'),
};

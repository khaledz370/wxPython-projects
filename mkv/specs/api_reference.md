# API Reference Specification: MKV Batch

This document specifies the Tauri IPC backend commands and asynchronous event channels. Subtitle translation uses the local SMaLL-100 worker and does not call remote translation APIs.

---

## 1. Tauri IPC Command API

All commands are exposed by `mkv-batch/src-tauri/src/commands.rs` and invoked via `window.__TAURI__.core.invoke(commandName, args)`.

### 1.1 `get_settings`
Returns the currently loaded application configuration.

- **Parameters**: None
- **Returns**: `Settings` (JSON object)
- **JavaScript Call**:
  ```javascript
  const settings = await api.settings();
  ```

### 1.2 `save_settings`
Validates and persists updated settings to `%APPDATA%/MKVBatch/settings.json`.

- **Parameters**:
  - `settings` (`Settings`): Full updated settings object.
- **Returns**: `void` on success.
- **Errors**: Returns `Err(String)` if directory creation or atomic write fails.
- **JavaScript Call**:
  ```javascript
  await api.saveSettings(newSettings);
  ```

### 1.3 `tool_status`
Checks the filesystem for `mkvtoolnix` and `ffmpeg` binaries and returns path and version strings.

- **Parameters**: None
- **Returns**: `Vec<ToolInfo>`
  ```json
  [
    { "id": "mkvtoolnix", "path": "C:\\Program Files\\MKVToolNix\\mkvmerge.exe", "version": "mkvmerge v101.0 ('Time To Turn') 64-bit" },
    { "id": "ffmpeg", "path": "C:\\ffmpeg\\bin\\ffmpeg.exe", "version": "ffmpeg version 7.0-full_build" }
  ]
  ```
- **JavaScript Call**:
  ```javascript
  const status = await api.toolStatus();
  ```

### 1.4 `languages`
Retrieves the standard static list of 60+ supported language definitions.

- **Parameters**: None
- **Returns**: `Vec<LangItem>`
  ```json
  [
    { "code": "en", "alt": ["eng", "eng"], "name": "English" },
    { "code": "de", "alt": ["ger", "deu"], "name": "German" }
  ]
  ```
- **JavaScript Call**:
  ```javascript
  const langs = await api.languages();
  ```

### 1.5 `pick_files`
Launches the native OS file selection dialog via the `rfd` crate.

- **Parameters**:
  - `title` (`String`): Dialog title.
  - `filters` (`Vec<Filter>`): Array of `{ name: string, extensions: string[] }`.
  - `multiple` (`bool`): Whether to allow selecting multiple files.
- **Returns**: `Vec<String>` (list of chosen absolute file paths).
- **JavaScript Call**:
  ```javascript
  const files = await api.pickFiles('Choose Videos', [{ name: 'Videos', extensions: ['mkv', 'mp4'] }], true);
  ```

### 1.6 `pick_folder`
Launches the native OS directory picker dialog via `rfd`.

- **Parameters**:
  - `title` (`String`): Dialog title.
- **Returns**: `Option<String>` (chosen directory path or `null` if cancelled).
- **JavaScript Call**:
  ```javascript
  const folder = await api.pickFolder('Select Backup Folder');
  ```

### 1.7 `scan_paths`
Recursively expands files and folders into an extension-filtered, naturally sorted list. Dispatches batches in real time over a Tauri IPC Channel.

- **Parameters**:
  - `paths` (`Vec<String>`): Initial list of file or folder paths.
  - `exts` (`Vec<String>`): Allowed extensions (e.g. `["mkv", "mp4"]`).
  - `recursive` (`bool`): Whether to walk subfolders.
  - `on_batch` (`Channel<Vec<FileEntry>>`): Progressive callback channel.
- **Returns**: `Vec<FileEntry>` (final sorted list).
- **JavaScript Call**:
  ```javascript
  const list = await api.scan(['D:\\Movies'], ['mkv', 'mp4'], true, (batch) => {
    console.log('Discovered batch:', batch);
  });
  ```

### 1.8 `mkv_identify`
Executes `mkvmerge -J` on a Matroska or WebM file and parses JSON container information.

- **Parameters**:
  - `path` (`String`): Absolute path to video file.
- **Returns**: `MkvInfo` containing container type, title, duration, tracks, attachments, and chapters.
- **Errors**: Returns `Err(String)` if mkvmerge binary is missing or the file is corrupted.
- **JavaScript Call**:
  ```javascript
  const info = await api.identify('D:\\video.mkv');
  ```

### 1.9 `mux_preview`
Inspects directories containing selected video files to discover matching sidecar subtitle and audio files.

- **Parameters**:
  - `files` (`Vec<String>`): Array of video paths.
  - `subtitles` (`bool`): Check for subtitle sidecars (`.srt`, `.ass`, `.vtt`).
  - `audio` (`bool`): Check for audio sidecars (`.mka`, `.aac`, `.flac`, `.ac3`).
  - `default_lang` (`String`): Default language code for un-tagged sidecars.
- **Returns**: `Vec<MuxPreview>`:
  ```json
  [
    {
      "video": "D:\\video.mp4",
      "sidecars": [
        { "path": "D:\\video.en.srt", "name": "video.en.srt", "ext": "srt", "lang": "en", "kind": "subtitles" }
      ]
    }
  ]
  ```

### 1.10 `preset_parse`
Validates and parses user-supplied mkvmerge CLI arguments or JSON option files.

- **Parameters**:
  - `source` (`String`): Mode: `'file'` or `'args'`.
  - `options_file` (`String`): Path to JSON options file.
  - `args` (`String`): Raw CLI argument string.
- **Returns**: `Vec<String>` (clean arguments ready for execution).
- **Errors**: Returns `Err(String)` if arguments contain illegal target flags (`-o`) or malformed syntax.

### 1.11 `start_job`
Instantiates a new `JobCtx` in `JobRegistry` and launches a dedicated worker thread pool.

- **Parameters**:
  - `kind` (`String`): Job identifier (`'remux'`, `'props'`, `'extract'`, `'mux'`, `'crop'`, `'preset'`, `'translate'`, `'images'`, `'audio'`).
  - `files` (`Vec<String>`): Array of file paths to process.
  - `options` (`serde_json::Value`): Tool-specific options payload.
- **Returns**: `String` (unique Job ID formatted `{kind}-{counter}-{pid}`).
- **JavaScript Call**:
  ```javascript
  const jobId = await api.startJob('remux', ['D:\\file.mp4'], { output: 'subfolder', subfolder: 'mkv' });
  ```

### 1.12 `cancel_job`
Signals cancellation on the active job and immediately terminates running external child processes.

- **Parameters**:
  - `id` (`String`): Unique Job ID.
- **Returns**: `void`
- **JavaScript Call**:
  ```javascript
  api.cancelJob(jobId);
  ```

### 1.13 `pause_job`
Freezes or unfreezes running child processes (`mkvmerge`, `ffmpeg`) via Windows NT system APIs.

- **Parameters**:
  - `id` (`String`): Job ID.
  - `paused` (`bool`): `true` to suspend, `false` to resume.
- **Returns**: `void`
- **JavaScript Call**:
  ```javascript
  api.pauseJob(jobId, true);
  ```

### 1.14 `image_thumb`
Generates a base64-encoded thumbnail for an image file.

- **Parameters**:
  - `path` (`String`): Path to image file.
  - `size` (`u32`): Maximum width/height pixel dimension (64-1024).
- **Returns**: `Thumb` (`{ dataUrl: string, width: number, height: number }`).

### 1.15 `audio_cover`
Extracts embedded album cover art from an audio file without re-encoding.

- **Parameters**:
  - `path` (`String`): Path to audio file.
- **Returns**: `Option<String>` (base64 data URL string or `null` if none found).

### 1.16 `translation_status`
Returns model-file readiness and whether the local worker is currently loading or resident in memory.

- **Parameters**: None
- **Returns**: Model status fields including `ready`, `loaded`, `loading`, `loadedDevice`, `folder`, and download progress.

### 1.17 `load_translation`
Loads the configured SMaLL-100 model into the app-managed worker, selecting CUDA when available and CPU otherwise. The worker stays loaded until unload or app exit.

- **Parameters**: None
- **Returns**: `String` (active device, `cuda` or `cpu`).

### 1.18 `unload_translation`
Stops the worker process and releases model memory. Waits for an active translation job to finish.

- **Parameters**: None
- **Returns**: `void`

### 1.19 `reveal_path`
Opens Windows File Explorer and selects/highlights the specified file or directory.

- **Parameters**:
  - `path` (`String`): File or folder path.
- **Returns**: `void`

### 1.20 `force_quit`
Terminates all running child processes, cancels all active jobs, and exits the application process.

- **Parameters**: None
- **Returns**: `void`

### 1.21 `minimize_to_tray`
Hides the main window to the Windows notification tray area (system tray).

- **Parameters**: None
- **Returns**: `void`

### 1.22 `minimize_window`
Minimizes the main window to the taskbar.

- **Parameters**: None
- **Returns**: `void`

### 1.23 `toggle_maximize_window`
Toggles between maximized and unmaximized / restored window states.

- **Parameters**: None
- **Returns**: `boolean` (`true` if maximized, `false` if restored)

### 1.24 `is_window_maximized`
Returns whether the application window is currently maximized.

- **Parameters**: None
- **Returns**: `boolean`

### 1.25 `close_window`
Requests window closure, triggering job cancellation confirmation if jobs are actively running.

- **Parameters**: None
- **Returns**: `void`

---

## 2. Event Channel Specification

Events are pushed from backend to frontend via the Tauri event emitter (`app.emit(event, payload)`).

### 2.1 Event: `'job'`
Streams live execution telemetry from background worker threads.

#### File Progress Event:
```json
{
  "type": "file",
  "job": "remux-1-1234",
  "index": 0,
  "status": "running",
  "progress": 45.5,
  "message": ""
}
```
*Statuses*: `'running'`, `'done'`, `'warn'`, `'skipped'`, `'error'`, `'cancelled'`.

#### Log Event:
```json
{
  "type": "log",
  "job": "remux-1-1234",
  "level": "cmd",
  "text": "mkvmerge.exe -o \"D:\\out.mkv\" \"D:\\in.mp4\""
}
```
*Levels*: `'info'`, `'warn'`, `'error'`, `'cmd'`.

#### Done Event:
```json
{
  "type": "done",
  "job": "remux-1-1234",
  "ok": 10,
  "failed": 0,
  "skipped": 1,
  "cancelled": false
}
```

### 2.2 Event: `'confirm-close'`
Emitted when the user attempts to close the application window while jobs are running.

- **Payload**: `()` (empty)
- **UI Behavior**: Displays a modal warning dialog offering "Cancel" or "Quit Anyway" (which triggers `force_quit`).

---

## 3. Local Translation Worker Protocol

The Rust app starts its bundled Python runtime with `translate_local.py`. The worker loads the configured SMaLL-100 model once, writes a ready message containing the selected device, then accepts newline-delimited JSON requests on stdin:

```json
{"texts":["Hello"],"target":"ar"}
```

It returns progress messages followed by a JSON object with translated `texts`. The process stays alive between jobs and exits when the user unloads the model or the app exits.

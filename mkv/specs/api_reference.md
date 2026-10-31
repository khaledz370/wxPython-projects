# API Reference Specification: MKV Batch

This document specifies all application programming interfaces within MKV Batch, including the 24 Tauri IPC backend commands, asynchronous event channels, and remote REST translation schemas.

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

### 1.16 `translate_models`
Queries an OpenAI-compatible endpoint (`/v1/models`) to retrieve available LLM model IDs.

- **Parameters**:
  - `settings` (`TranslateSettings`): Settings containing endpoint URL and optional API key.
- **Returns**: `Vec<String>` (list of model names, e.g. `["qwen2.5:7b", "llama3.1:8b"]`).

### 1.17 `translate_test`
Sends a sample translation query to verify endpoint connectivity, authentication, and output formatting.

- **Parameters**:
  - `settings` (`TranslateSettings`): Translation engine configuration.
  - `target` (`String`): Target language code (e.g. `'de'`).
- **Returns**: `String` (translated verification text).

### 1.18 `reveal_path`
Opens Windows File Explorer and selects/highlights the specified file or directory.

- **Parameters**:
  - `path` (`String`): File or folder path.
- **Returns**: `void`

### 1.19 `force_quit`
Terminates all running child processes, cancels all active jobs, and exits the application process.

- **Parameters**: None
- **Returns**: `void`

### 1.20 `minimize_to_tray`
Hides the main window to the Windows notification tray area (system tray).

- **Parameters**: None
- **Returns**: `void`

### 1.21 `minimize_window`
Minimizes the main window to the taskbar.

- **Parameters**: None
- **Returns**: `void`

### 1.22 `toggle_maximize_window`
Toggles between maximized and unmaximized / restored window states.

- **Parameters**: None
- **Returns**: `boolean` (`true` if maximized, `false` if restored)

### 1.23 `is_window_maximized`
Returns whether the application window is currently maximized.

- **Parameters**: None
- **Returns**: `boolean`

### 1.24 `close_window`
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

## 3. Remote Translation Service APIs

### 3.1 Google Free Web Translation API
- **Endpoint**: `https://translate.googleapis.com/translate_a/single`
- **Method**: `POST`
- **Headers**:
  - `User-Agent`: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) MKVBatch/2.0`
  - `Content-Type`: `application/x-www-form-urlencoded`
- **URL Parameters**:
  - `client=gtx`, `sl={src}`, `tl={tgt}`, `dt=t`, `ie=UTF-8`, `oe=UTF-8`
- **Payload**: `q={line1}\n{line2}\n...`
- **Response**: Nested JSON array containing translated segments.

### 3.2 Google Cloud Translation API v2
- **Endpoint**: `https://translation.googleapis.com/language/translate/v2`
- **Method**: `POST`
- **Query Parameter**: `key={google_api_key}`
- **JSON Body**:
  ```json
  {
    "q": ["Line 1", "Line 2"],
    "target": "es",
    "source": "en",
    "format": "text"
  }
  ```

### 3.3 OpenAI-Compatible Chat Completion API
- **Endpoint**: `{openai_base_url}/chat/completions`
- **Method**: `POST`
- **Headers**:
  - `Authorization: Bearer {openai_api_key}` (omitted if key is empty)
  - `Content-Type: application/json`
- **JSON Body**:
  ```json
  {
    "model": "qwen2.5:7b",
    "temperature": 0.2,
    "messages": [
      { "role": "system", "content": "You are a professional subtitle translator..." },
      { "role": "user", "content": "1: Hello\n2: Welcome" }
    ]
  }
  ```

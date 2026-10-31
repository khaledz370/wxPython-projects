# Architecture Overview: MKV Batch

## 1. Project Type & Scope

**MKV Batch** is a high-performance, cross-platform (Windows-first) desktop multimedia batch processing suite. It is engineered to process massive collections of video, audio, image, and subtitle assets with zero data-loss guarantees, non-destructive defaults, and high-concurrency parallelism.

The repository encapsulates two evolutionary generations of the software:
1. **MKV Batch v2.0 (`mkv-batch/`)**: The active, production-grade application implemented with a **Tauri v2** backend (written in Rust 2021) and a lightweight, zero-dependency **Vanilla HTML5/CSS3/ES6+** frontend rendered via Microsoft Edge WebView2.
2. **MKV Batch v1.x (Root directory)**: The legacy implementation built using **Python 3**, **wxPython** (wxWidgets GUI toolkit), wxFormBuilder, and packaged with PyInstaller / Auto-Py-To-Exe.

---

## 2. Technologies Used

### Backend & Core Systems (Rust 2021)
- **Tauri v2 (`tauri`, `tauri-build`, `tauri-plugin-single-instance`)**: Desktop application framework providing secure OS windowing, single-instance mutex enforcement, native system event dispatching, and asynchronous IPC bridges.
- **Rayon (`rayon`)**: Work-stealing data parallelism library powering concurrent batch processing over multi-core CPUs.
- **Lofty (`lofty`)**: Audio metadata reading and writing engine that modifies audio tags and manages embedded picture frames (ID3v2, Vorbis Comments, MP4 tags) without re-encoding audio bitstreams.
- **Image & WebP (`image`, `webp`)**: Pure Rust image decoding, color conversion, Lanczos3 resizing, format conversion (PNG, JPEG, WebP, BMP, TIFF, ICO, TGA, QOI), and Windows icon generation.
- **Encoding & Charset (`chardetng`, `encoding_rs`)**: Mozilla-grade character encoding detection and conversion engine for legacy text subtitle tracks (detecting Windows-1252, Windows-1256, Shift-JIS, etc., and converting cleanly to UTF-8).
- **HTTP & Networking (`reqwest`)**: Blocking HTTP client with native TLS support for querying Google Translation services and OpenAI-compatible inference servers.
- **Windows System APIs (`trash`, `fs4`, `ntdll`)**: Direct Windows integration for recycling files, locking file handles, and executing low-level process suspension via `NtSuspendProcess` and `NtResumeProcess`.

### Frontend & UI Architecture (WebView2)
- **HTML5 & CSS3**: Custom modern design system utilizing CSS Custom Properties (variables), CSS Grid/Flexbox, and tailored dark/light aesthetic themes.
- **Vanilla ES6+ JavaScript**: Native modular JavaScript without third-party frameworks, featuring custom Virtual DOM/Hyperscript creation (`h()`), SVG symbol hydration, asynchronous IPC dispatchers, and state-driven page routers.

### External Binary Infrastructure
- **MKVToolNix (`mkvmerge.exe`, `mkvpropedit.exe`, `mkvextract.exe`)**: Industry-standard Matroska container toolset.
- **FFmpeg (`ffmpeg.exe`)**: Audio transcoding engine for high-fidelity conversion (`libmp3lame`, `aac`, `libvorbis`, `libopus`, `flac`).

### Legacy Architecture
- **Python 3.x**: Runtime environment.
- **wxPython / wxWidgets**: Native GUI controls.
- **psutil**: Process tracking and tree termination.
- **Inno Setup 6**: Windows installer creation.

---

## 3. Architecture Patterns

MKV Batch employs a hybrid architecture structured into four distinct design patterns:

```
+-----------------------------------------------------------------------+
|                         Frontend Presentation                         |
|  [ index.html ] <---> [ app.js Router ] <---> [ ToolPage Components ]  |
+-----------------------------------------------------------------------+
                                  |
                           Tauri IPC Bridge
                                  |
+-----------------------------------------------------------------------+
|                          Tauri Command Layer                          |
|                       [ src-tauri/commands.rs ]                       |
+-----------------------------------------------------------------------+
        |                    |                      |             |
+---------------+   +-------------------+   +---------------+  +-------+
| Job Registry  |   | File Management   |   | SettingsState |  | Langs |
| (jobs.rs)     |   | (files.rs)        |   | (config.rs)   |  | Table |
+---------------+   +-------------------+   +---------------+  +-------+
        |                    |
        +--------+-----------+
                 |
+-----------------------------------------------------------------------+
|                       Domain Execution Engines                        |
|   mkv.rs   |   audio.rs   |   images.rs   |   subtitles/translate.rs   |
+-----------------------------------------------------------------------+
        |                    |                      |
+---------------+   +-------------------+   +---------------------------+
| MKVToolNix    |   | FFmpeg Transcoder |   | Remote LLM / Google Cloud |
| Subprocesses  |   | Subprocesses      |   | Translation Endpoints     |
+---------------+   +-------------------+   +---------------------------+
```

1. **Model-View-Component (MVC/SPA) Frontend Pattern**:
   The frontend operates as a single-page application. `app.js` maintains global navigation and routes incoming IPC events. Each tool view inherits behavior from `ToolPage` (`page.js`), binding a file queue (`queue.js`), action bars, and dynamic parameter sidebars (`tools.js`).
2. **Command-Worker Pattern**:
   UI actions trigger non-blocking Tauri commands. Commands that execute batch jobs instantiate a `JobCtx` in `JobRegistry`, offload work onto a dedicated Rayon thread pool, and immediately return an ID to the frontend.
3. **RAII Temporary File & Atomic Swap Pattern**:
   Work is never written directly to the original file. A temporary sibling file (`.mkvbatch-tmp.*`) is created. Upon successful completion, the original file is archived according to the user's `OriginalPolicy` (backup directory or Recycle Bin), and the temporary file is renamed atomically. If a job fails or is aborted, RAII destructors automatically unlink the temp file.
4. **Piped Hidden Process Execution Pattern**:
   External tools are spawned with the Windows `CREATE_NO_WINDOW` flag, preventing intrusive command prompts. Multi-threaded stream pumps capture stdout and stderr, split them on carriage returns (`\r`) and newlines (`\n`), parse progress indicators, and throttle event notifications to the UI.

---

## 4. Module Boundaries & Responsibilities

| Subsystem | File Path | Primary Responsibility |
| :--- | :--- | :--- |
| **Lifecycle & Window** | `src-tauri/src/main.rs` | Tauri application builder, single-instance locking, window close confirmation hook. |
| **IPC Command Router** | `src-tauri/src/commands.rs` | Exposes 19 callable asynchronous methods to the frontend; deserializes UI arguments. |
| **Configuration** | `src-tauri/src/config.rs` | Manages `%APPDATA%/MKVBatch/settings.json`, tool path discovery, and legacy migrations. |
| **Job Coordinator** | `src-tauri/src/jobs.rs` | Manages job lifecycle, cancellation tokens, thread pooling, and Windows NT process freezing. |
| **File Engine** | `src-tauri/src/files.rs` | Recursive filesystem scanning, atomic writes, backup folder styling with custom trash icon. |
| **Process Runner** | `src-tauri/src/process.rs` | Subprocess isolation, stdout/stderr background pumping, and command string description. |
| **Matroska Toolkit** | `src-tauri/src/mkv.rs` | CLI wrapper for `mkvmerge`, `mkvpropedit`, and `mkvextract`; track identification and manipulation. |
| **Audio Engine** | `src-tauri/src/audio.rs` | FFmpeg audio transcoding; Lofty-based cover art extraction and non-destructive embedding. |
| **Image Engine** | `src-tauri/src/images.rs` | Multithreaded image format transcoding, Lanczos3 resizing, base64 thumbnail generation. |
| **Subtitle Model** | `src-tauri/src/subtitles.rs` | Parser and serializer for SRT, WebVTT, and ASS/SSA; automatic encoding detection. |
| **Translation Engine**| `src-tauri/src/translate.rs`| Integrates Google Translate (Free), Google Cloud Translation v2, and OpenAI chat completions. |
| **Language Registry** | `src-tauri/src/langs.rs` | Read-only matrix of 60+ language codes across BCP 47, ISO 639-1, ISO 639-2/B, and ISO 639-2/T. |

---

## 5. Infrastructure & Service Relationships

### Local Operating System Integration
- **Process Suspension**: The application directly links to Windows `ntdll.dll` to invoke `NtSuspendProcess` and `NtResumeProcess`. When a user pauses a batch job, running `mkvmerge` or `ffmpeg` child processes are suspended instantly without killing them or losing progress.
- **Recycle Bin Integration**: The application uses the `trash` crate to route replaced original media files to the Windows Recycle Bin, allowing users to recover files if necessary.
- **Folder Desktop Styling**: When original files are moved to a backup folder, `files::apply_folder_icon` generates a localized `desktop.ini` and sets system directory attributes (`FILE_ATTRIBUTE_SYSTEM`) so Windows Explorer displays a custom trash icon.

### Cloud & AI Translation Integration
- **Google Free Web API**: Translates batches of subtitle cues via the public endpoint using single HTTP POST requests without authentication.
- **Google Cloud Translation v2**: Enterprise translation with API key authentication.
- **OpenAI-Compatible Local & Remote LLMs**: Interfaces with Ollama, LM Studio, vLLM, or OpenAI endpoints using JSON-formatted cue batch prompts, robust error retry, and exponential backoff.

---

## 6. High-Level System Invariants & Behavior

1. **Non-Destructive File Rule**: Source files are never modified in place unless explicitly designed (such as `mkvpropedit` track header edits). When output files are generated, they are staged in temporary files until completion.
2. **Prevent Accidental Data Loss on Close**: If a user attempts to close the application while background jobs are running, the window event handler intercepts the close event (`WindowEvent::CloseRequested`), prevents window dismissal, and prompts the UI to display a confirmation dialog.
3. **Throttled IPC Progress**: Progress output from external tools is throttled to 0.5% increments to prevent flooding the Tauri IPC channel and stalling the WebView2 message pump.

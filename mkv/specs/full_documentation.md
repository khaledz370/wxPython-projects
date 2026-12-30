# MKV Batch: Complete Engineering Documentation

## 1. Executive Summary & Introduction

**MKV Batch** is a high-performance, cross-platform multimedia batch processing system built for Windows environments. It is designed to perform bulk manipulations on video containers, audio streams, subtitle documents, and image assets with zero data-loss guarantees and high-concurrency parallelism.

The repository preserves two full implementations representing the project's evolution:
1. **MKV Batch v2.0 (`mkv-batch/`)**: The active, production-grade application engineered with a **Tauri v2** backend (written in Rust 2021 edition) and a zero-framework **Vanilla HTML5/CSS3/ES6+** frontend executed inside Microsoft Edge WebView2.
2. **MKV Batch v1.x (Root directory)**: The legacy implementation built using **Python 3**, **wxPython (wxWidgets)**, and wxFormBuilder.

MKV Batch provides native desktop integration for:
- Lossless video remuxing to Matroska (.mkv)
- In-place property and track header modifications via `mkvpropedit`
- Track, chapter, cue, and attachment extraction via `mkvextract`
- Automated sidecar subtitle and audio discovery and muxing
- Video pixel cropping and aspect ratio modification
- Custom CLI presets and JSON option files for MKVToolNix
- Offline subtitle translation with the local SMaLL-100 model, using CUDA when available and CPU fallback
- Pure Rust multithreaded image format conversion and Lanczos3 resizing
- FFmpeg audio transcoding and non-destructive album art embedding/extraction via Lofty
- Safe original file archiving policies (custom backup directories styled with custom folder icons, or Windows Recycle Bin integration)

## 2. Architecture & Design Principles

### 2.1 Multi-Layer Architecture
MKV Batch v2 is organized into four distinct operational layers:
1. **Frontend Presentation Layer (`ui/`)**: A component-based single-page application executed inside WebView2. The UI communicates with the backend exclusively via asynchronous IPC commands and listens to background telemetry events.
2. **IPC Command Gateway (`src-tauri/src/commands.rs`)**: A strongly typed Tauri command boundary that deserializes frontend requests, offloads long-running operations, and controls the persistent translation worker.
3. **Core Orchestration Engine (`src-tauri/src/jobs.rs`, `files.rs`, `config.rs`, `process.rs`)**: Thread pool orchestration (Rayon), process lifecycle management (Windows NT native process freezing), temporary atomic file allocation, and settings persistence.
4. **Domain Execution Engines (`src-tauri/src/mkv.rs`, `audio.rs`, `images.rs`, `subtitles.rs`, `translate.rs`, `langs.rs`)**: Adapters and domain models interfacing with external CLI binaries (`mkvmerge`, `mkvpropedit`, `mkvextract`, `ffmpeg`), image decoders/encoders, subtitle text parsers, and the persistent local translation worker.

### 2.2 Safety Invariants & Reliability Guarantees
- **Atomic File Swapping**: Work is written to temporary files named `<original>.mkvbatch-tmp.<random>`. Target files are never overwritten in-place during encoding. On job success, originals are moved according to user policy (`backup`, `folder`, `recycle`, or `keep`), and the temporary file is renamed to the final target name.
- **Silent Subprocesses**: All external tools are executed with `CREATE_NO_WINDOW` (`0x0800_0000`), preventing command prompts from disrupting the user.
- **Process Suspension vs Termination**: Pausing a job uses `ntdll!NtSuspendProcess` to freeze external processes in RAM, preserving encoding state without consuming CPU cycles.
- **Throttled Telemetry**: Progress lines emitted by external tools are parsed in background reader threads and throttled to half-percent (0.5%) increments before emitting Tauri IPC events.

## 3. High-Level Module Structure

| Subsystem | Components | Language / Tech | Primary Role |
| :--- | :--- | :--- | :--- |
| **Lifecycle** | `main.rs` | Rust / Tauri v2 | Entrypoint, single-instance mutex, close interceptor |
| **IPC Bridge** | `commands.rs`, `api.js` | Rust / ES6 | 19 IPC commands, channel streaming, frontend wrapper |
| **Job Engine** | `jobs.rs`, `process.rs` | Rust | Rayon thread pool, NT process suspend, line pumping |
| **Filesystem** | `files.rs` | Rust | Temp files, scanner, atomic swap, desktop.ini icons |
| **Configuration**| `config.rs`, `settings.js`| Rust / JS | Settings persistence (%APPDATA%), tool discovery |
| **Matroska** | `mkv.rs` | Rust / MKVToolNix | Remuxing, in-place header edits, extraction, sidecars |
| **Audio** | `audio.rs` | Rust / FFmpeg / Lofty | Transcoding, non-destructive cover art tagging |
| **Images** | `images.rs` | Rust / image / webp | Pure Rust image conversion, Lanczos3 resize, ICO |
| **Subtitles** | `subtitles.rs` | Rust / chardetng | SRT/VTT/ASS parsing, Mozilla encoding detector |
| **Translation**| `translate.rs` | Rust / local Python runtime | Persistent SMaLL-100 worker, CUDA or CPU |
| **Language DB**| `langs.rs` | Rust | Matrix of 60+ BCP 47 and ISO 639-1/2 language codes |
| **UI Components**| `app.js`, `page.js`, `queue.js`, `tools.js`, `ui.js` | Vanilla JS / CSS | Navigation, ToolPage, FileQueue, TrackEditor |
| **Build & Setup**| `build-installer.bat`, `.iss` | Batch / Inno Setup | Release compilation, installer packaging |
| **Legacy** | `mkv.pyw`, `mkv.py`, `mkvCodes.py` | Python / wxPython | Standalone legacy wxWidgets GUI application |

## 4. File-by-File Deep Analysis

Below is an exhaustive technical analysis of all 44 repository files, detailing purpose, functional summaries, technical structures, business rules, and dependencies.

### File: auto py to exe mkv editor.json

#### Purpose
Build configuration file for auto-py-to-exe and PyInstaller, configuring the legacy Python packaging pipeline.

#### Summary
Defines CLI arguments, input scripts, icon paths, and bundled directories required to compile the legacy wxPython application into a standalone Windows executable.

#### Technical Details
JSON configuration adhering to auto-py-to-exe v2.x schema. Specifies entrypoint `mkv.pyw`, onefile/onedir mode, application icon `mkv.ico`, and hidden imports (`wx`, `psutil`, `json`).

#### Business Logic
Must package `mkv.pyw` without opening a debug console window (windows subsystem flag). Embeds version metadata and binds the application icon.

#### Dependencies
mkv.pyw, mkv.ico, auto-py-to-exe, PyInstaller.

---

### File: mkv batch inno.iss

#### Purpose
Inno Setup compiler script for creating the installer of the legacy wxPython application (v1.6).

#### Summary
Compiles a 32/64-bit Windows installer for `mkv.exe`, creating desktop shortcuts, Start Menu entries, registry associations, and uninstaller hooks.

#### Technical Details
Inno Setup script defining `[Setup]`, `[Files]`, `[Icons]`, and `[Registry]` sections. Uses LZMA solid compression, sets AppId `{{E643A751-4027-4379-B2DC-223D3C936C10}`, and sets default install path `{autopf}\Mkv batch`.

#### Business Logic
Installs files to Program Files, creates Start Menu shortcut and optional desktop icon. Registers `.myp` extension association.

#### Dependencies
mkv.exe (from PyInstaller build), mkv.ico, Inno Setup compiler.

---

### File: mkv-batch\.gitignore

#### Purpose
Git version control exclusion rules for the modern Tauri v2 codebase.

#### Summary
Prevents temporary build artifacts, compiled binaries, dependency caches, and distribution packages from being committed into source control.

#### Technical Details
Standard gitignore syntax ignoring `target/` (Cargo build directory) and `dist/` (packaged release executables).

#### Business Logic
Keeps version control clean of multi-gigabyte build artifacts generated by Cargo and Inno Setup.

#### Dependencies
Git version control system.

---

### File: mkv-batch\build-installer.bat

#### Purpose
Primary build and deployment automation script for MKV Batch v2.0.

#### Summary
Builds the release binary using Cargo, caps CPU thread usage to preserve PC responsiveness, copies the portable executable to `dist/`, invokes Inno Setup 6 compiler, or executes direct installation to `C:\Program Files\MKV Batch`.

#### Technical Details
Windows Batch script with `EnableExtensions`. Reads application version from `Cargo.toml` via `findstr`, invokes `cargo build --release --jobs %JOBS%`, locates `ISCC.exe` across standard Program Files paths, and runs elevated PowerShell scripts for direct administrative installation.

#### Business Logic
Caps build parallelism at `NUMBER_OF_PROCESSORS / 2`. Verifies Cargo availability. If Inno Setup is missing, warns the user and provides the direct install fallback.

#### Dependencies
Cargo, rustc, MSVC toolchain, Inno Setup 6 (ISCC.exe), PowerShell.

---

### File: mkv-batch\installer\mkv-batch.ico

#### Purpose
High-resolution multi-size Windows icon for the installer and uninstaller.

#### Summary
Provides visual branding for the setup executable and Windows Add/Remove Programs control panel.

#### Technical Details
Standard Windows ICO binary container embedding multiple PNG-compressed pixel sizes (16x16, 32x32, 48x48, 64x64, 128x128, 256x256).

#### Business Logic
Referenced by `mkv-batch.iss` as `SetupIconFile` and `UninstallDisplayIcon`.

#### Dependencies
mkv-batch.iss.

---

### File: mkv-batch\installer\mkv-batch.iss

#### Purpose
Inno Setup 6 compiler configuration for packaging the MKV Batch v2.0 distribution.

#### Summary
Generates `MKV-Batch-2.0.0-setup.exe`, validates that the Microsoft Edge WebView2 runtime is present on the host OS, creates Start Menu shortcuts, and configures administrative installation in Program Files.

#### Technical Details
Inno Setup 6 script with Pascal script `[Code]` section. Employs `lzma2/max` solid compression. Uses GUID `{{6B0D3C52-9E2A-4C1F-8D63-2F6E1A7B94C4}` (distinct from legacy v1.x). Checks registry key `Software\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` to verify WebView2 installation.

#### Business Logic
Requires administrative privileges (`PrivilegesRequired=admin`). Restricts installation to 64-bit architectures (`ArchitecturesAllowed=x64compatible`). Launches the app optionally post-install.

#### Dependencies
mkv-batch.exe, mkv-batch.ico, Inno Setup 6, WebView2 runtime.

---

### File: mkv-batch\src-tauri\Cargo.lock

#### Purpose
Deterministic dependency lockfile for the Rust backend.

#### Summary
Locks exact cryptographic hashes and versions of all transitive Rust crates in the dependency tree, ensuring reproducible release builds.

#### Technical Details
Standard Cargo lockfile format version 3/4 tracking exact git commits and crates.io versions for crates such as `tauri`, `image`, `webp`, `lofty`, `reqwest`, `chardetng`, `encoding_rs`, `rayon`, `trash`, and `fs4`.

#### Business Logic
Updated only by `cargo update`. Ensures identical binary outputs across developer machines and build pipelines.

#### Dependencies
Cargo package manager.

---

### File: mkv-batch\src-tauri\Cargo.toml

#### Purpose
Rust manifest defining package metadata, dependencies, build settings, and compiler optimizations.

#### Summary
Configures package `mkv-batch` version 2.0.0, sets release profile optimizations (LTO, strip, opt-level 3), and declares all crate dependencies.

#### Technical Details
TOML format. Declares `tauri-build` in build dependencies. Configures dependencies: `tauri` v2 with `custom-protocol`, `tauri-plugin-single-instance`, `rfd`, `image`, `webp`, `lofty`, `reqwest`, `encoding_rs`, `chardetng`, `rayon`, `trash`, `fs4`, `shell-words`, `base64`, `dirs`. Sets `[profile.release]` with `opt-level = 3`, `lto = "thin"`, and `strip = true`.

#### Business Logic
Enforces `custom-protocol` feature by default so that the application serves frontend assets from `ui/` without requiring the external `tauri-cli` dev server in release mode.

#### Dependencies
Rust compiler (rustc), Cargo.

---

### File: mkv-batch\src-tauri\build.rs

#### Purpose
Cargo build script executed at compile time to link Tauri resources.

#### Summary
Executes `tauri_build::build()` to compile Windows resource files (.rc), embed icons, and configure manifest files.

#### Technical Details
Rust build script invoking `tauri_build::build()`. Integrates with the MSVC compiler to bundle application manifests.

#### Business Logic
Must succeed before `src/main.rs` compilation begins.

#### Dependencies
tauri-build crate, cargo.

---

### File: mkv-batch\src-tauri\capabilities\default.json

#### Purpose
Tauri v2 security permissions and capability definition.

#### Summary
Defines IPC permissions granted to the application window, enabling core events, single-instance communication, and custom command invocations.

#### Technical Details
JSON schema adhering to Tauri v2 capability configuration (`https://schema.tauri.app/config/2`). Grants access to default windows (`"windows": ["main"]`) and assigns core capability permissions.

#### Business Logic
Enforces the principle of least privilege, exposing only permitted IPC channels to the WebView2 frontend.

#### Dependencies
tauri runtime security engine.

---

### File: mkv-batch\src-tauri\gen\schemas\acl-manifests.json

#### Purpose
Auto-generated Tauri v2 Access Control List (ACL) manifest.

#### Summary
Machine-readable schema mapping permissions, capabilities, and plugin access for the application.

#### Technical Details
Generated JSON schema providing compile-time validation for Tauri's security model.

#### Business Logic
Generated during build; should not be edited manually.

#### Dependencies
tauri-build.

---

### File: mkv-batch\src-tauri\gen\schemas\capabilities.json

#### Purpose
Auto-generated JSON schema for validating capability configuration files.

#### Summary
Provides schema definitions for validating `capabilities/default.json` against Tauri v2 specifications.

#### Technical Details
JSON Schema Draft-07 format describing permissions, remote endpoints, and window assignments.

#### Business Logic
Used by IDEs and build tooling for JSON schema validation.

#### Dependencies
tauri-build.

---

### File: mkv-batch\src-tauri\gen\schemas\desktop-schema.json

#### Purpose
Auto-generated schema defining desktop configuration parameters for Tauri v2.

#### Summary
Specifies valid keys and validation criteria for desktop window properties, system tray settings, and desktop integrations.

#### Technical Details
JSON Schema describing window dimensions, titles, resizability, and platform-specific desktop configurations.

#### Business Logic
Used for configuration validation in development environments.

#### Dependencies
tauri-build.

---

### File: mkv-batch\src-tauri\gen\schemas\windows-schema.json

#### Purpose
Auto-generated schema for Windows-specific Tauri configurations.

#### Summary
Defines Windows platform attributes including WebView2 data directory, theme overrides, and title bar customizations.

#### Technical Details
JSON Schema detailing Windows-specific runtime flags.

#### Business Logic
Validates `tauri.conf.json` Windows parameters.

#### Dependencies
tauri-build.

---

### File: mkv-batch\src-tauri\icons\icon.ico

#### Purpose
Application icon for the compiled `mkv-batch.exe` binary.

#### Summary
Embedded into the PE executable header by `build.rs` and displayed on the window title bar and taskbar.

#### Technical Details
Multi-resolution Windows ICO container with embedded PNG layers.

#### Business Logic
Configured in `tauri.conf.json` under `bundle.icon`.

#### Dependencies
build.rs, tauri.conf.json.

---

### File: mkv-batch\src-tauri\icons\trash.ico

#### Purpose
Custom Windows folder icon applied to original file backup directories.

#### Summary
Written to backup folders and linked via `desktop.ini` so that Windows Explorer visually renders the folder with a distinct trash-can aesthetic.

#### Technical Details
Windows ICO binary file containing standard icon dimensions.

#### Business Logic
Extracted and copied to the backup directory by `files::ensure_trash_icon_file()` when `backup_icon` is set to `trash`.

#### Dependencies
files.rs, Windows Shell.

---

### File: mkv-batch\src-tauri\src\audio.rs

#### Purpose
Audio transcoding and metadata/cover art manipulation engine.

#### Summary
Executes FFmpeg audio transcoding across formats (MP3, M4A, Opus, Ogg Vorbis, FLAC, WAV, ALAC) and manages embedded album artwork using the Lofty crate without re-encoding audio streams.

#### Technical Details
Rust module implementing `AudioOpts`, `codec_args`, `audio_one`, and `job`. Parses durations from FFmpeg stderr using regex/substring parsing. Integrates `lofty` (`TaggedFileExt`, `Picture`, `PictureType`) to extract and embed ID3v2/Vorbis/MP4 cover images. Uses `TempFile` for atomic output.

#### Business Logic
When transcoding, streams stderr to track progress percentage against media duration. When modifying cover art only, uses Lofty for instantaneous tag updates without invoking FFmpeg.

#### Dependencies
ffmpeg.exe, lofty, process.rs, files.rs, jobs.rs, images.rs.

---

### File: mkv-batch\src-tauri\src\commands.rs

#### Purpose
IPC command boundary connecting the WebView2 frontend to the Rust backend.

#### Summary
Contains the `#[tauri::command]` functions invoked by `api.js`. Offloads blocking filesystem and CLI tasks to thread pools using `spawn_blocking`.

#### Technical Details
Tauri v2 IPC module. Includes `translation_status`, `load_translation`, and `unload_translation` for persistent local model lifecycle controls. Utilizes `tauri::ipc::Channel` for streaming scan results.

#### Business Logic
All blocking operations must use `blocking()` helper to prevent starving the Tokio async reactor. Validates non-empty file lists prior to spawning jobs.

#### Dependencies
tauri, rfd, config.rs, jobs.rs, files.rs, mkv.rs, images.rs, audio.rs, translate.rs.

---

### File: mkv-batch\src-tauri\src\config.rs

#### Purpose
Application configuration state, persistence manager, and tool discovery subsystem.

#### Summary
Loads and saves settings to `%APPDATA%/MKVBatch/settings.json`. Migrates legacy settings from `%APPDATA%/mkvBatch/config.json`. Discovers installations of `mkvmerge`, `mkvpropedit`, `mkvextract`, and `ffmpeg` across Program Files, registry paths, and system PATH.

#### Technical Details
Rust module defining `Settings`, `OriginalPolicy`, and `SettingsState` (wrapping `Mutex<Settings>`). Settings include the selected local model folder. Implements atomic write-then-rename for saving settings and tool discovery helpers.

#### Business Logic
Saves settings by writing to `.json.tmp` before renaming. Automatically imports legacy MKVToolNix directories if modern settings are uninitialized.

#### Dependencies
dirs, serde, serde_json, process.rs.

---

### File: mkv-batch\src-tauri\src\files.rs

#### Purpose
Filesystem utilities: safe atomic writes, temporary sibling files, directory scanning, and backup policies.

#### Summary
Provides the core safety layer of the application. Ensures new files are written to temporary sibling files before replacement, prevents overwriting, moves originals to backup folders or the Recycle Bin, and styles backup folders with Windows icons.

#### Technical Details
Rust module implementing `TempFile`, `FileEntry`, `Scanner`, and backup helpers. Uses `trash` crate for Windows Recycle Bin integration. Writes `desktop.ini` with `attrib +s +h` to stamp folders with `trash.ico`. Implements `natural_cmp` for human-intuitive sorting (e.g., episode 2 before episode 10).

#### Business Logic
Directory scanner excludes backup folders (`_originals`, `mkv_old`). Never overwrites without confirmation. Temporary files automatically unlink on drop if not finalized.

#### Dependencies
trash, fs4, config.rs, icons/trash.ico.

---

### File: mkv-batch\src-tauri\src\images.rs

#### Purpose
Pure Rust multi-threaded image format conversion, thumbnail generator, and resizer.

#### Summary
Converts images between PNG, JPEG, WebP, BMP, GIF, TIFF, ICO, TGA, and QOI. Implements Lanczos3 resizing, background flattening for transparent images, EXIF orientation correction, and base64 thumbnail generation.

#### Technical Details
Rust module leveraging `image` and `webp` crates. Implements `ImageOpts`, `thumbnail`, `convert`, and `encode`. Supports lossless and lossy WebP, custom JPEG quality, ICO multi-layer generation, and hex background color blending.

#### Business Logic
When saving transparent images to formats without alpha support (e.g. JPEG), flattens onto user-defined hex background color (default #FFFFFF).

#### Dependencies
image, webp, base64, files.rs, jobs.rs.

---

### File: mkv-batch\src-tauri\src\jobs.rs

#### Purpose
Job orchestration engine, Rayon parallel scheduler, and process lifecycle coordinator.

#### Summary
Manages execution of batch jobs across files. Implements cancellation tokens, pause/resume signaling via Windows NT native process suspension, throttled progress event streaming, and per-job temporary scratch directories.

#### Technical Details
Rust module defining `JobRegistry`, `JobCtx`, `JobEvent`, `Outcome`, and `Summary`. Links to `ntdll.dll` to call `NtSuspendProcess` and `NtResumeProcess`. Employs `rayon::ThreadPool` for parallel processing. Throttles progress emissions to 0.5% intervals using atomic/mutex caches.

#### Business Logic
Pausing freezes all running external child processes instantly and prevents new files from starting. When cancelled, immediately sends `kill()` to all registered child handles. Individual file panics are caught via `catch_unwind` and reported as errors without failing the batch.

#### Dependencies
rayon, tauri (Emitter), ntdll (Windows), serde_json.

---

### File: mkv-batch\src-tauri\src\langs.rs

#### Purpose
Standardized language dictionary and code cross-reference matrix.

#### Summary
Provides mappings between BCP 47 / ISO 639-1 language codes, ISO 639-2/B (bibliographic), ISO 639-2/T (terminology), and English display names.

#### Technical Details
Rust module containing static array `LANGS` of 60+ language tuples `(&'static str, &'static str, &'static str, &'static str)`. Implements `find`, `matches`, `tokens`, and `name`.

#### Business Logic
Used to match track tags (e.g. mapping `ger` or `deu` to German `de`) and detect language codes embedded in sidecar filenames.

#### Dependencies
Used across mkv.rs, translate.rs, commands.rs, and UI.

---

### File: mkv-batch\src-tauri\src\main.rs

#### Purpose
Application entrypoint, runtime initialization, and window event listener.

#### Summary
Initializes the Tauri application, registers the single-instance plugin, manages application state, binds all 19 IPC commands, and protects against accidental exit during active jobs.

#### Technical Details
Rust entrypoint with `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`. Instantiates `SettingsState` and `JobRegistry`. Registers `confirm-close` window event handler on `WindowEvent::CloseRequested` if jobs are running. Cancels all jobs on `RunEvent::Exit`.

#### Business Logic
Prevents closing the window if any background job is running, prompting the frontend to display a confirmation dialog. Ensures single instance: opening a second instance focuses the existing window.

#### Dependencies
tauri, tauri-plugin-single-instance, config.rs, jobs.rs, commands.rs.

---

### File: mkv-batch\src-tauri\src\mkv.rs

#### Purpose
MKVToolNix CLI integration engine for Matroska containers.

#### Summary
Wraps `mkvmerge`, `mkvpropedit`, and `mkvextract`. Provides batch remuxing, in-place track header edits, track extraction, external sidecar subtitle/audio muxing, video pixel cropping, and custom preset execution.

#### Technical Details
Rust module implementing `identify` (parsing `mkvmerge -J`), `remux`, `props`, `extract`, `mux`, `crop`, `preset`, and `find_sidecars`. Parses progress lines matching `#MKVTOOLNIX-GUI#...` or percentage numbers. Strips forbidden arguments in preset modes.

#### Business Logic
In-place property editing (`props`) requires Matroska containers; non-Matroska files are skipped with guidance to remux first. Muxing matches sidecars by file stem and language suffix.

#### Dependencies
mkvmerge, mkvpropedit, mkvextract, process.rs, files.rs, jobs.rs, langs.rs, subtitles.rs.

---

### File: mkv-batch\src-tauri\src\process.rs

#### Purpose
Subprocess execution wrapper with console suppression and real-time output streaming.

#### Summary
Spawns external CLI processes with the Windows `CREATE_NO_WINDOW` flag, streams stdout and stderr concurrently line by line, formats human-readable command strings for logging, and kills child processes on cancellation.

#### Technical Details
Rust module implementing `command()`, `describe()`, and `run()`. Uses `std::os::windows::process::CommandExt` to set creation flag `0x0800_0000`. Spawns twin threads pumping stdout/stderr into an `mpsc::channel` splitting on `\r` and `\n`.

#### Business Logic
Never allows console windows to flash on user desktops. Catches carriage returns so in-place terminal progress updates are captured and parsed.

#### Dependencies
std::process, std::sync::mpsc, jobs.rs.

---

### File: mkv-batch\src-tauri\src\subtitles.rs

#### Purpose
Subtitle parsing, formatting, and character encoding detection engine.

#### Summary
Parses SubRip (.srt), WebVTT (.vtt), and Advanced SubStation Alpha (.ass, .ssa) documents into structural blocks and dialogue cues. Detects text encoding using BOM inspection and Mozilla's `chardetng` heuristic analyzer.

#### Technical Details
Rust module implementing `SubDoc`, `Cue`, `Format`, `detect_charset`, `decode`, and `parse`. Normalizes line endings to `\n`. Preserves all styling headers, formatting tags, override tags (e.g. `{\an8}`), and timestamps, exposing only dialogue text for translation.

#### Business Logic
Non-UTF-8 files are automatically decoded to UTF-8 before parsing. Vector drawings in ASS files (`{\p1}...{\p0}`) are preserved and excluded from translation.

#### Dependencies
chardetng, encoding_rs.

---

### File: mkv-batch\src-tauri\src\translate.rs

#### Purpose
Offline subtitle translation using an app-managed local SMaLL-100 worker.

#### Summary
Loads the configured model into a long-lived process, keeps it resident across translation jobs, and releases it when unloaded or when the app exits. The model chooses CUDA when available and falls back to CPU.

#### Technical Details
`TranslationService` serializes load, unload, and translation operations. `Worker` owns the Python process and JSON-lines pipes. Each active job registers the child process for pause/cancel handling. The Translate page shows model loaded state and offers Load and Unload controls.

#### Business Logic
The service loads a ready model at app startup only when the saved auto-load setting is enabled (off by default). Changing the model folder unloads the current worker. A translation job reuses the loaded process across its files.

#### Dependencies
model.rs, subtitles.rs, files.rs, jobs.rs, langs.rs.

---

### File: mkv-batch\src-tauri\tauri.conf.json

#### Purpose
Main configuration file for the Tauri desktop application.

#### Summary
Configures product name, application version (2.0.0), bundle identifier (`com.kz370.mkvbatch`), frontend distribution directory (`../ui`), window dimensions (1280x820, min 1000x640), dark theme, and Content Security Policy (CSP).

#### Technical Details
JSON configuration adhering to Tauri v2 schema. Configures `app.security.csp` allowing IPC communication and inline styles. Enables `withGlobalTauri: true`.

#### Business Logic
Window cannot be resized smaller than 1000x640 to prevent UI layout breakage. Restricts CSP to prevent external resource loading except IPC.

#### Dependencies
Tauri framework, WebView2.

---

### File: mkv-batch\ui\css\app.css

#### Purpose
Complete stylesheet and design system for the MKV Batch user interface.

#### Summary
Defines CSS custom properties (variables) for dark and light themes, typography, layout containers (sidebar, main, pages), queue tables, buttons, form controls, progress bars, toasts, track editor, and sliding log drawer.

#### Technical Details
Vanilla CSS3 utilizing Flexbox, CSS Grid, custom scrollbars, transitions, and CSS variables (`--bg`, `--card`, `--accent`, `--text`, `--border`, `--warn`, `--error`). Responsive across window sizes.

#### Business Logic
Enforces high-contrast readable dark theme by default. Uses system UI fonts (`Segoe UI`, system-ui). Implements sticky table headers and truncated text with ellipsis.

#### Dependencies
index.html, all UI JS components.

---

### File: mkv-batch\ui\index.html

#### Purpose
HTML5 shell and main application layout container.

#### Summary
Defines the structural DOM tree: sidebar with branding and navigation, options controls, tool dots, main content area for pages, collapsible activity log drawer, full-window drag-and-drop overlay, toasts container, and modal dialog root.

#### Technical Details
Semantic HTML5. Loads `css/app.css` and imports ES6 entrypoint `js/app.js`. Configures `data-theme="dark"`.

#### Business Logic
Contains unique element IDs for all dynamic components (`#nav`, `#pages`, `#logPanel`, `#dropOverlay`, `#toasts`, `#modalRoot`).

#### Dependencies
css/app.css, js/app.js.

---

### File: mkv-batch\ui\js\api.js

#### Purpose
Frontend IPC bridge wrapper for Tauri backend commands and events.

#### Summary
Exposes an asynchronous `api` object with typed wrapper functions calling `window.__TAURI__.core.invoke`. Wraps Tauri channels for streaming directory scan results.

#### Technical Details
ES6 module importing from `window.__TAURI__`. Implements wrappers for settings, file/job operations, model status, local model Load/Unload, download, and window controls.

#### Business Logic
Provides a clean abstraction so UI components do not directly call Tauri globals.

#### Dependencies
window.__TAURI__.core, window.__TAURI__.event.

---

### File: mkv-batch\ui\js\app.js

#### Purpose
Frontend application orchestrator, router, and event manager.

#### Summary
Bootstraps the UI, initializes navigation sidebar, registers ToolPage instances for all 9 tools and SettingsPage, routes backend job events, manages the activity log drawer with an icon toggle for command visibility, handles window-wide file drag-and-drop, and applies theme changes.

#### Technical Details
ES6 module managing application context `ctx`. Binds keyboard shortcuts and stores the active page in localStorage so a WebView refresh restores the same page; a fresh app launch always opens the first tool page (`remux`). Listens to Tauri job events and maintains a circular memory buffer of 3,000 log lines.

#### Business Logic
Queues early job events if they arrive before `start_job` returns the job ID. Shows confirmation modal when backend requests close confirmation.

#### Dependencies
api.js, ui.js, tools.js, page.js, settings.js.

---

### File: mkv-batch\ui\js\page.js

#### Purpose
Reusable ToolPage view component coordinating tool views.

#### Summary
Instantiates and renders a complete tool workspace: header with tool metadata, action bar (add files/folder, start, pause, cancel, clear), file queue (`FileQueue`), options side cards, and progress bar.

#### Technical Details
ES6 class `ToolPage`. Binds event listeners for batch processing, tracks job state (`idle`, `running`, `paused`), and updates UI elements on backend `job` events. Employs `renderFields` from `ui.js` for reactive option inputs.

#### Business Logic
Disables configuration inputs while jobs run. Updates file queue status badges and overall progress bar in real time.

#### Dependencies
queue.js, ui.js, api.js.

---

### File: mkv-batch\ui\js\queue.js

#### Purpose
Interactive file queue table component with filtering and multi-selection.

#### Summary
Renders the list of queued files with status badges, progress bars, file size, and path. Implements extension filtering pills, native checkboxes for select-all and individual file selection, individual removal, and file selection hooks for detail inspection. Import preferences use labeled theme-colored pill switches.

#### Technical Details
ES6 class `FileQueue`. Implements progressive rendering of batch scan results. Supports shift-click range selection, search token filtering, and natural sorting.

#### Business Logic
Excludes files not matching selected extension filters. Maintains aggregate queue statistics (file count, total size).

#### Dependencies
ui.js, api.js.

---

### File: mkv-batch\ui\js\settings.js

#### Purpose
Global application settings view component.

#### Summary
Renders configuration options: MKVToolNix and FFmpeg paths, full-width original-file, backup-icon, and theme tabs, backup directory, startup model loading toggle, and concurrency. Boolean controls use theme-colored pill switches with icons to the left of their labels. Changes remain in a draft until Save or Discard; the opaque footer appears only while the draft differs from saved settings and hides again when changes are reverted, saved, or discarded.

#### Technical Details
ES6 class `SettingsPage`. Tracks changed values in a draft, persists them through `api.saveSettings()` only when Save is clicked, and restores persisted values when Discard is clicked.

#### Business Logic
Automatically re-runs tool discovery (`refreshTools()`) when binary paths are updated. Shows the backup folder picker only for the Specific folder policy.

#### Dependencies
api.js, ui.js.

---

### File: mkv-batch\ui\js\tools.js

#### Purpose
Tool catalog definitions, parameter descriptors, and specialized UI panels.

#### Summary
Defines metadata and parameter schemas for all 9 application tools: Remux, Tracks & Tags, Extract, Add Subtitles, Crop, Custom mkvmerge, Translate, Images, and Audio. Implements specialized components: interactive Track Editor, Crop calculator, Subtitle Sidecar preview, and AI Model picker.

#### Technical Details
ES6 module exporting `TOOLS`, `EXT`. The Translate panel reports model loading and loaded state and provides Load/Unload controls. Implements track editor, crop panel, and sidecar preview components.

#### Business Logic
Maps parameter names between frontend camelCase and backend snake_case. Enforces input validation (e.g. valid crop integers, non-negative numbers). Uses theme-colored pill switches with icons positioned to the left of their labels for boolean preferences; file-list selection stays checkbox-based. Failed queue messages open the activity log when clicked.

#### Dependencies
api.js, ui.js.

---

### File: mkv-batch\ui\js\ui.js

#### Purpose
Micro-UI framework: DOM hyperscript helper, SVG icon library, toasts, and modals.

#### Summary
Provides core DOM manipulation helpers: `h()` hyperscript element factory, SVG icon catalog (`icon()`), toast notification manager (`toast()`), modal confirmation dialog (`confirmDialog()`), and formatting utilities (`fmtSize`, `fmtTime`).

#### Technical Details
ES6 module. `h(tag, attrs, ...children)` creates and configures DOM elements with automatic event listener attachment. Contains embedded SVG symbols for all application icons. Implements debouncing and auto-dismissing toast notifications.

#### Business Logic
Zero external dependencies. Ensures all generated HTML is safe and properly escaped.

#### Dependencies
Used across all frontend JavaScript modules.

---

### File: mkv.fbp

#### Purpose
wxFormBuilder project XML file for the legacy application.

#### Summary
Visual GUI layout definition storing the frame, notebook tabs, panel sizers, buttons, text controls, and event bindings for the legacy wxPython interface.

#### Technical Details
XML project format used by wxFormBuilder v3.10 and v4.1. Contains hierarchical definitions of `wxFrame`, `wxNotebook`, `wxBoxSizer`, `wxButton`, and `wxGauge`.

#### Business Logic
Source file used to auto-generate `mkv.py` and `mkvCodes.py`.

#### Dependencies
wxFormBuilder.

---

### File: mkv.ico

#### Purpose
Application icon for the legacy Python application.

#### Summary
Visual icon asset used by wxPython window frames and bundled into the legacy PyInstaller executable.

#### Technical Details
Standard multi-size Windows ICO file.

#### Business Logic
Loaded at runtime in `mkv.pyw` using `wx.Icon()`.

#### Dependencies
mkv.pyw, mkv batch inno.iss.

---

### File: mkv.py

#### Purpose
Auto-generated wxPython GUI layout code from wxFormBuilder v4.1.

#### Summary
Defines the base `MyFrame1` class with wxPython sizers, notebook tabs, static texts, file listboxes, and buttons for the legacy application.

#### Technical Details
Python source code generated by wxFormBuilder. Defines widget IDs and visual hierarchies for tabs: `tomkv`, `toaudio`, `crop`, `options`, and `translate`.

#### Business Logic
Header specifies 'PLEASE DO NOT EDIT THIS FILE!'. Subclassed or extended by `mkv.pyw`.

#### Dependencies
wxPython, wx.xrc.

---

### File: mkv.pyw

#### Purpose
Main executable script and controller for the legacy wxPython application (v1.5/1.6).

#### Summary
Implements the complete operational logic of the legacy app: file queue management, subprocess execution for MKVToolNix, multithreaded workers, progress bar updates, config persistence in `%APPDATA%/mkvBatch/config.json`, and subtitle translation.

#### Technical Details
Python script executed with `pythonw.exe` (no console window). Imports `wx`, `subprocess`, `psutil`, `threading`, `json`. Reads and writes `%APPDATA%\mkvBatch\config.json`. Launches `mkvmerge.exe` and `mkvpropedit.exe` via `subprocess.Popen`.

#### Business Logic
Uses `psutil` to track and terminate child process trees on cancel. Implements background worker threads to prevent freezing the wxWidgets event loop.

#### Dependencies
wxPython, psutil, mkvmerge.exe, mkvpropedit.exe.

---

### File: mkv.txt

#### Purpose
Historical snapshot and code backup of earlier legacy Python controller iterations.

#### Summary
Contains an earlier monolithic version of the wxPython application logic before separation into distinct builder scripts.

#### Technical Details
Text file containing Python source code for wxWidgets bindings and command line subprocess handlers.

#### Business Logic
Archival reference file; not executed in production.

#### Dependencies
None (archival).

---

### File: mkvCodes.py

#### Purpose
Event handler bindings and controller logic generated from wxFormBuilder v3.10.

#### Summary
Connects wxPython button clicks and menu actions to handler functions (`openFilesSelector`, `selectFolder`, `selectAll`, `deleteFromList`, `convertToMkv`, `convertToAudio`, `cropVideo`, `runWithJson`).

#### Technical Details
Python module implementing event bindings via `self.Bind(wx.EVT_BUTTON, ...)` and ID constants.

#### Business Logic
Auto-generated from wxFormBuilder v3.10. Acts as the intermediate controller layer in the legacy codebase.

#### Dependencies
wxPython, mkv.py.

---

## 5. Cross-Cutting Business Rules & Safety Invariants

### 5.1 The Safe File Replacement Lifecycle
1. **Target Evaluation**: When a job starts, the target destination path is evaluated. If an output folder is specified, it is created if necessary.
2. **Temporary Sibling Allocation**: A temporary file is instantiated via `TempFile::sibling(target)` (or `TempFile::in_dir()`). The filename follows the pattern:
   `{original_stem}.mkvbatch-tmp.{random_id}.{ext}`
   This ensures that the temporary file resides on the exact same physical drive/volume as the destination, guaranteeing that the final rename operation is instantaneous and atomic.
3. **Execution & Verification**: The processing tool writes exclusively to the temporary path. If the worker encounters an error, panics, or the user aborts, the RAII `Drop` implementation unlinks the temporary file immediately.
4. **Original File Archival**:
   - `Backup`: Original file is moved to `<drive_root>/<backup_dir>/<relative_path>` or `<same_dir>/<backup_dir>/<filename>`.
   - `Folder`: Original file is moved into the user-selected centralized directory.
   - `Recycle`: Original file is moved to the Windows OS Recycle Bin via `trash::delete()`.
   - `Keep`: Original file is left in place; output file must use a unique non-colliding name.
5. **Atomic Commit**: The temporary file is renamed to the final destination path via `std::fs::rename()`.

### 5.2 Backup Folder Styling
When original files are archived to disk, MKV Batch brands the backup folder:
1. `files::apply_folder_icon` creates or updates a hidden system file `desktop.ini` inside the backup folder.
2. It sets:
   ```ini
   [.ShellClassInfo]
   IconResource=trash.ico,0
   [ViewState]
   Mode=
   Vid=
   FolderType=Generic
   ```
3. Copies `trash.ico` into the directory with hidden system attributes.
4. Sets the directory attributes to `FILE_ATTRIBUTE_SYSTEM` (`0x00000004`), directing Windows Explorer to render the folder with the custom icon.

### 5.3 Subprocess Isolation & Windows NT Process Suspension
1. All processes are spawned with `CREATE_NO_WINDOW = 0x08000000`.
2. Standard output and standard error are piped to background reader threads that split on both `\r` and `\n`, capturing dynamic progress output without buffering delays.
3. When the user toggles "Pause":
   - The job lock is acquired.
   - For all active child processes, `ntdll!NtSuspendProcess(handle)` is invoked.
   - The thread pool condition variable halts unstarted files.
4. When resumed, `ntdll!NtResumeProcess(handle)` is invoked, and worker threads resume immediately.

### 5.4 Character Encoding Heuristics for Subtitles
1. Text files are checked for UTF Byte Order Marks (UTF-8, UTF-16LE, UTF-16BE).
2. If no BOM is present, the byte slice is tested for strict UTF-8 validity via `std::str::from_utf8`.
3. If invalid, the byte buffer is fed into Mozilla's `chardetng::EncodingDetector`. The guessed charset is decoded into standard UTF-8 strings before passing to subtitle parsers.

## 6. Data Models Specification

For comprehensive data model definitions, refer to [specs/data_models.txt](specs/data_models.txt). The primary runtime structures include:
- `Settings`: Root configuration object persisted at `%APPDATA%/MKVBatch/settings.json`.
- `OriginalPolicy`: Enum controlling post-processing file disposition (`Backup`, `Folder`, `Recycle`, `Keep`).
- `Settings.translation_folder`: User-selected parent folder containing the local SMaLL-100 model.
- `Settings.auto_load_translation`: Default-off preference controlling whether the app loads the model on startup.
- `TranslationService`: App-managed mutex-protected local worker with persistent loaded state.
- `JobCtx`: Thread-safe context for executing and controlling batch operations.
- `FileEntry`: Filesystem metadata for items displayed in the UI queue.
- `MkvInfo` / `Track`: Container metadata parsed from `mkvmerge -J`.
- `SubDoc` / `Cue`: In-memory subtitle document representation preserving styling tags.

## 7. Execution Flows & State Transitions

### 7.1 Batch Job Execution State Machine
```
[IDLE]
  │
  ├─ User adds files & selects parameters
  │
[PREPARED]
  │
  ├─ User clicks "Start" -> invoke('start_job')
  │
[RUNNING] ◄─────────────────────────┐
  │                                 │
  ├─ User clicks "Pause"            ├─ User clicks "Resume"
  ▼                                 │
[PAUSED] ───────────────────────────┘
  │ (NtSuspendProcess called)
  │
  ├─ User clicks "Cancel" OR Process Failure OR Success
  ▼
[TERMINATING / CLEANUP]
  │ (Atomic swap, backup policy executed, temp dir deleted)
  ▼
[FINISHED / IDLE]
```

### 7.2 File Scanner Pipeline
1. Input paths (files or directories) are passed from the UI via `invoke('scan_paths')`.
2. `Scanner::walk` scans directories recursively using Windows directory metadata (`read_dir` file type without extra stat calls).
3. Any folder matching backup directory names (`_originals`, `mkv_old`) is pruned from recursion.
4. Matching file extensions are collected and streamed in real-time batches over a `Tauri::ipc::Channel` to render in the UI queue immediately.
5. Once discovery concludes, the full list is naturally sorted via `natural_cmp` and returned.

## 8. Diagram References

Detailed visual architecture and workflow diagrams are stored in `specs/diagrams/`:
- **Architecture Diagram**: [specs/diagrams/architecture.mmd](specs/diagrams/architecture.mmd)
  Illustrates the four-tier architecture, IPC boundary, background worker pools, external tool integrations, and remote translation endpoints.
- **Dataflow Diagram**: [specs/diagrams/dataflow.mmd](specs/diagrams/dataflow.mmd)
  Traces data progression from user file drop, through scanner batching, inspection, Rayon thread pool execution, process pipe streaming, atomic temp file swapping, and UI event notification.
- **Classes & Structs Diagram**: [specs/diagrams/classes.mmd](specs/diagrams/classes.mmd)
  Details class and struct schemas for both Rust backend and JavaScript frontend components.
- **Sequence Diagram**: [specs/diagrams/sequence.mmd](specs/diagrams/sequence.mmd)
  Visualizes chronological message passing between User, Frontend, Tauri IPC, JobRegistry, Worker Threads, Windows NT kernel, and File System during batch execution and pause/resume cycles.


# Developer Guide: MKV Batch

Welcome to the MKV Batch developer documentation. This guide details setup procedures, architecture guidelines, debugging strategies, and instructions for extending the codebase.

---

## 1. Development Environment Setup

### 1.1 Prerequisites
1. **Operating System**: Windows 10 (version 21H2 or newer) or Windows 11 64-bit.
2. **Rust Toolchain**: Rust 1.77+ with the `x86_64-pc-windows-msvc` toolchain.
   - Install via [rustup.rs](https://rustup.rs):
     ```cmd
     winget install Rustlang.Rustup
     rustup default stable-x86_64-pc-windows-msvc
     ```
3. **C++ Build Tools**: Visual Studio Build Tools 2022 with the "Desktop development with C++" workload (provides MSVC linker and Windows SDK).
4. **Microsoft Edge WebView2**: Pre-installed on Windows 10/11.
5. **External Multimedia Binaries**:
   - **MKVToolNix** (v80+): Install to `C:\Program Files\MKVToolNix` or add to system `PATH`.
   - **FFmpeg** (v5+): Place in `C:\ffmpeg\bin` or ensure `ffmpeg.exe` is in `PATH`.
6. **Installer Packaging (Optional)**:
   - **Inno Setup 6**: Download and install from [jrsoftware.org](https://jrsoftware.org/isdl.php).

---

## 2. Project Layout & Architecture Overview

```
mkv/
├── mkv-batch/                     # Active Tauri v2 Desktop Application (v2.x)
│   ├── build-installer.bat        # Automated release build and Inno Setup script
│   ├── installer/
│   │   ├── mkv-batch.ico          # Application & uninstaller icon
│   │   └── mkv-batch.iss          # Inno Setup 6 compilation script
│   ├── src-tauri/                 # Rust Backend (Tauri Core)
│   │   ├── Cargo.toml             # Rust package configuration & dependencies
│   │   ├── tauri.conf.json        # Tauri v2 window & security permissions
│   │   └── src/
│   │       ├── main.rs            # App entrypoint, lifecycle, single-instance
│   │       ├── commands.rs        # 19 Tauri IPC commands
│   │       ├── config.rs          # Settings persistence & binary resolution
│   │       ├── jobs.rs            # Thread pool, Rayon, NT process control
│   │       ├── files.rs           # Atomic file swap, temp files, recursive scan
│   │       ├── mkv.rs             # MKVToolNix wrappers (remux, props, mux, crop)
│   │       ├── process.rs         # Subprocess launcher with CREATE_NO_WINDOW
│   │       ├── subtitles.rs       # SRT, WebVTT, ASS parser & encoding detector
│   │       ├── translate.rs       # Google & OpenAI-compatible LLM translator
│   │       ├── images.rs          # Image converter (pure Rust + WebP)
│   │       ├── audio.rs           # FFmpeg audio conversion & Lofty tagger
│   │       └── langs.rs           # Standard language codes & aliases
│   └── ui/                        # Frontend Application (HTML/CSS/Vanilla JS)
│       ├── index.html             # UI shell & layout
│       ├── css/app.css            # Custom CSS design system & dark/light themes
│       └── js/
│           ├── app.js             # Router, navigation, drag-and-drop, logger
│           ├── api.js             # IPC wrapper for Tauri backend commands
│           ├── page.js            # ToolPage view component
│           ├── queue.js           # File queue table & extension filters
│           ├── settings.js        # Global settings view
│           ├── tools.js           # Tool schemas, track editor, crop panel
│           └── ui.js              # DOM helpers, SVG icons, toasts, modals
└── mkv.pyw / mkv.py / mkvCodes.py # Legacy wxPython Application (v1.x)
```

---

## 3. Running & Compiling

### 3.1 Development Mode (Hot Reload)
If using the Tauri CLI:
```bash
cd mkv-batch
cargo tauri dev
```
*Note*: MKV Batch embeds its frontend directly via `custom-protocol` (`tauri/custom-protocol`). You can also run plain Cargo without `tauri-cli`:
```bash
cd mkv-batch/src-tauri
cargo run
```

### 3.2 Compiling Release Executable
```bash
cd mkv-batch/src-tauri
cargo build --release
```
The optimized executable will be located at:
`mkv-batch/src-tauri/target/release/mkv-batch.exe`.

### 3.3 Building the Complete Installer
To build the release binary and generate the Inno Setup installer executable:
```cmd
cd mkv-batch
build-installer.bat
```
Output artifacts are saved to `mkv-batch/dist/`:
- `dist/MKV Batch.exe` (Portable release executable)
- `dist/MKV-Batch-2.0.0-setup.exe` (Complete Windows installer)

To build and install directly to `C:\Program Files\MKV Batch`:
```cmd
build-installer.bat install
```

---

## 4. Debugging & Logging Architecture

### 4.1 Activity Log Subsystem
The UI features a real-time sliding log drawer (`#logPanel`). Backend worker threads emit log records via:
```rust
ctx.log("cmd", &format!("Executing: {command}"));
ctx.log("info", "Task started");
ctx.log("warn", "Non-fatal warning");
ctx.log("error", "Processing error");
```
In the UI, toggling "show commands" reveals the exact CLI strings executed by `mkvmerge` or `ffmpeg`.

### 4.2 Windows NT Process Debugging
MKV Batch controls subprocess execution directly through Windows NT native APIs:
- When paused, `ntdll!NtSuspendProcess` is invoked on the process handle.
- When resumed, `ntdll!NtResumeProcess` is invoked.
If a child process hangs, verify that `JobCtx::register_child` correctly captured the process handle and that the handle was not dropped before `wait()`.

---

## 5. Extension Guide: Adding Features

### 5.1 How to Add a New Tool Tab
1. **Define the Tool in `ui/js/tools.js`**:
   Add an entry to the `TOOLS` array:
   ```javascript
   {
     id: 'mytool', job: 'mytool', group: 'Media', label: 'My Tool', icon: 'tool-icon',
     title: 'My Custom Tool', startLabel: 'Run Tool',
     blurb: 'Brief description of what this tool performs.',
     exts: EXT.video,
     fields: [
       { type: 'select', key: 'mode', label: 'Processing Mode', default: 'fast', options: [['fast', 'Fast'], ['deep', 'Deep']] }
     ]
   }
   ```
2. **Add Backend Job Handler in `src-tauri/src/commands.rs`**:
   In `commands::start_job`, register the new kind:
   ```rust
   let run: JobFn = match kind.as_str() {
       "remux" => mkv::remux,
       "mytool" => my_module::job,
       ...
   };
   ```
3. **Implement Job Logic**:
   Write the worker function with signature:
   ```rust
   pub fn job(ctx: &JobCtx, s: &Settings, files: &[PathBuf], opts: Value) -> Result<Summary, String> {
       let options: MyOpts = parse_opts(opts)?;
       Ok(run_files(ctx, files, s.parallel_files, |idx, file| {
           // File processing logic
           Ok(Outcome::Done("Success".into()))
       }))
   }
   ```

### 5.2 How to Add a Translation Engine
In `src-tauri/src/translate.rs`:
1. Implement the `Translator` trait:
   ```rust
   pub struct DeepLTranslator { ... }
   impl Translator for DeepLTranslator {
       fn limits(&self) -> (usize, usize, usize) { (50, 10000, 2) }
       fn translate(&self, texts: &[String], src: &str, tgt: &str) -> Result<Vec<String>, TrError> { ... }
   }
   ```
2. Add the provider variant in `translate::build()`.
3. Add the provider option in `ui/js/tools.js` under the translation engine options.

---

## 6. Coding Standards & Safety Rules

1. **Non-Destructive File Operations**:
   - Always write output files to a temporary sibling via `TempFile::sibling(target)` or inside `ctx.temp_dir()`.
   - Never overwrite existing files without user confirmation.
   - Only move or recycle originals after the replacement file has been verified and fully written.
2. **Hidden Subprocesses**:
   - Never use standard `std::process::Command::new()` directly on Windows without setting `CREATE_NO_WINDOW` (flag `0x0800_0000`). Always use `process::command(path)` to prevent flickering console windows.
3. **Progress Throttling**:
   - Never emit high-frequency progress events to the UI. Always use `ctx.progress(index, pct)`, which enforces 0.5% step throttling.
4. **Error Handling**:
   - Do not use `unwrap()` or `expect()` in worker loops. Return informative `Err(String)` or use `Outcome::Warn` so one corrupted file does not abort the entire batch.

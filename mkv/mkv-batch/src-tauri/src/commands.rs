//! Everything the UI can call (`window.__TAURI__.core.invoke(name, args)`).

use crate::config::{self, Settings, SettingsState};
use crate::jobs::{JobCtx, JobRegistry, Summary};
use crate::{audio, files, images, langs, mkv, model, process, translate};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewWindow};

/// Runs blocking work (disk, processes, HTTP) off the async runtime.
async fn blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_settings(state: State<'_, SettingsState>) -> Settings {
    state.get()
}

#[tauri::command]
pub fn save_settings(
    state: State<'_, SettingsState>,
    translation: State<'_, translate::TranslationService>,
    settings: Settings,
) -> Result<(), String> {
    let folder_changed = state.get().translation_folder != settings.translation_folder;
    state.set(settings)?;
    if folder_changed {
        translation.unload();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub id: &'static str,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[tauri::command]
pub async fn tool_status(state: State<'_, SettingsState>) -> Result<Vec<ToolInfo>, String> {
    let s = state.get();
    blocking(move || {
        let info = |id: &'static str, path: Option<PathBuf>, flag: &str| ToolInfo {
            id,
            version: path.as_deref().and_then(|p| config::version_line(p, flag)),
            path: path.map(|p| p.to_string_lossy().into_owned()),
        };
        Ok(vec![
            info("mkvtoolnix", config::mkvtoolnix_exe(&s, "mkvmerge"), "--version"),
            info("ffmpeg", config::ffmpeg_exe(&s), "-version"),
        ])
    })
    .await
}

#[derive(Serialize)]
pub struct LangItem {
    code: &'static str,
    /// ISO 639-2 codes (bibliographic, terminology), used to match tracks tagged "eng", "ger"...
    alt: [&'static str; 2],
    name: &'static str,
    translation: bool,
}

#[tauri::command]
pub fn languages() -> Vec<LangItem> {
    langs::LANGS.iter().map(|l| LangItem {
        code: l.0, alt: [l.1, l.2], name: l.3, translation: langs::translation_supported(l.0),
    }).collect()
}

#[derive(Deserialize)]
pub struct Filter {
    name: String,
    extensions: Vec<String>,
}

#[tauri::command]
pub async fn pick_files(
    window: WebviewWindow,
    title: String,
    filters: Vec<Filter>,
    multiple: bool,
) -> Result<Vec<String>, String> {
    let mut dialog = rfd::FileDialog::new().set_title(&title).set_parent(&window);
    for f in &filters {
        dialog = dialog.add_filter(&f.name, &f.extensions);
    }
    let picked = if multiple {
        dialog.pick_files().unwrap_or_default()
    } else {
        dialog.pick_file().into_iter().collect()
    };
    Ok(picked.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

#[tauri::command]
pub async fn pick_folder(window: WebviewWindow, title: String) -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .set_title(&title)
        .set_parent(&window)
        .pick_folder()
        .map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn scan_paths(
    paths: Vec<String>,
    exts: Vec<String>,
    recursive: bool,
    on_batch: Channel<Vec<files::FileEntry>>,
) -> Result<Vec<files::FileEntry>, String> {
    blocking(move || {
        Ok(files::scan(&paths, &exts, recursive, &mut |batch| {
            let _ = on_batch.send(batch);
        }))
    })
    .await
}

#[tauri::command]
pub async fn mkv_identify(state: State<'_, SettingsState>, path: String) -> Result<mkv::MkvInfo, String> {
    let s = state.get();
    blocking(move || {
        let tools = mkv::tools(&s)?;
        mkv::identify(&tools.mkvmerge, Path::new(&path))
    })
    .await
}

#[tauri::command]
pub async fn mux_preview(
    files: Vec<String>,
    subtitles: bool,
    audio: bool,
    default_lang: String,
) -> Result<Vec<mkv::MuxPreview>, String> {
    blocking(move || {
        Ok(files
            .into_iter()
            .map(|video| mkv::MuxPreview {
                sidecars: mkv::find_sidecars(Path::new(&video), subtitles, audio, &default_lang),
                video,
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn preset_parse(source: String, options_file: String, args: String) -> Result<Vec<String>, String> {
    blocking(move || mkv::preset_args(&source, &options_file, &args)).await
}

type JobFn = fn(&JobCtx, &Settings, Value) -> Result<Summary, String>;

fn unknown_job(_: &JobCtx, _: &Settings, _: Value) -> Result<Summary, String> {
    Err("Unknown job type".into())
}

#[tauri::command]
pub fn start_job(
    app: AppHandle,
    registry: State<'_, JobRegistry>,
    state: State<'_, SettingsState>,
    kind: String,
    files: Vec<String>,
    options: Value,
) -> Result<String, String> {
    if files.is_empty() {
        return Err("No files to process".into());
    }
    let settings = state.get();
    let ctx = registry.create(&app, &kind);
    ctx.queue.append(files, false);
    let id = ctx.id.clone();

    std::thread::spawn(move || {
        let result = if kind == "translate" {
            translate::job(&ctx, &settings, options, app.state::<translate::TranslationService>().inner())
        } else {
            let run: JobFn = match kind.as_str() {
                "remux" => mkv::remux,
                "props" => mkv::props,
                "extract" => mkv::extract,
                "mux" => mkv::mux,
                "crop" => mkv::crop,
                "preset" => mkv::preset,
                "images" => images::convert,
                "audio" => audio::job,
                _ => unknown_job,
            };
            run(&ctx, &settings, options)
        };
        let summary = result.unwrap_or_else(|e| {
            // a job-level problem (missing tool, bad options): nothing was touched
            ctx.log("error", &e);
            let failed = ctx.queue.close();
            for i in 0..failed {
                ctx.status(i, "error", 0.0, &e);
            }
            Summary { failed, ..Summary::default() }
        });
        ctx.finish(summary);
        app.state::<JobRegistry>().remove(&ctx.id);
    });
    Ok(id)
}

#[tauri::command]
pub fn append_job(registry: State<'_, JobRegistry>, id: String, files: Vec<String>, scanning: bool) -> bool {
    registry.get(&id).is_some_and(|job| job.queue.append(files, scanning))
}

#[tauri::command]
pub fn cancel_job(registry: State<'_, JobRegistry>, id: String) {
    if let Some(job) = registry.get(&id) {
        job.cancel();
    }
}

#[tauri::command]
pub fn pause_job(registry: State<'_, JobRegistry>, id: String, paused: bool) {
    if let Some(job) = registry.get(&id) {
        job.set_paused(paused);
    }
}

#[tauri::command]
pub async fn image_thumb(path: String, size: u32) -> Result<images::Thumb, String> {
    blocking(move || images::thumbnail(Path::new(&path), size.clamp(64, 1024))).await
}

#[tauri::command]
pub async fn audio_cover(path: String) -> Result<Option<String>, String> {
    blocking(move || Ok(audio::cover_preview(Path::new(&path)))).await
}

#[tauri::command]
pub async fn crop_preview(
    state: State<'_, SettingsState>,
    path: String,
    time_ms: u64,
    width: u32,
    height: u32,
) -> Result<String, String> {
    let settings = state.get();
    blocking(move || {
        let ffmpeg = config::ffmpeg_exe(&settings)
            .ok_or("ffmpeg not found. Set its path in Settings to preview video.")?;
        if width == 0 || height == 0 {
            return Err("Video dimensions are unavailable for preview.".into());
        }
        let filter = format!(
            "crop={width}:{height}:0:0:exact=1,scale=w='min(960,iw)':h='min(540,ih)':force_original_aspect_ratio=decrease"
        );
        let seek = format!("{:.3}", time_ms as f64 / 1000.0);
        let output = process::command(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-apply_cropping",
                "0",
                "-ss",
                &seek,
                "-i",
                &path,
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-vf",
                &filter,
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "pipe:1",
            ])
            .output()
            .map_err(|e| format!("Could not create video preview: {e}"))?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Could not create video preview: {}", detail.trim()));
        }
        if output.stdout.is_empty() {
            return Err("No video frame was available at this position.".into());
        }
        Ok(format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(output.stdout)
        ))
    })
    .await
}

#[tauri::command]
pub async fn translation_status(
    app: AppHandle,
    state: State<'_, SettingsState>,
) -> Result<TranslationStatus, String> {
    let folder = state.get().translation_folder;
    let model = blocking(move || model::status(&folder)).await?;
    let loaded_device = app.state::<translate::TranslationService>().loaded_device();
    Ok(TranslationStatus {
        model,
        loaded: loaded_device.is_some(),
        loaded_device: loaded_device.unwrap_or_default(),
        loading: app.state::<translate::TranslationService>().is_loading(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationStatus {
    #[serde(flatten)]
    model: model::Status,
    loaded: bool,
    loaded_device: String,
    loading: bool,
}

#[tauri::command]
pub async fn load_translation(app: AppHandle) -> Result<String, String> {
    let folder = app.state::<SettingsState>().get().translation_folder;
    blocking(move || app.state::<translate::TranslationService>().load(&folder)).await
}

#[tauri::command]
pub async fn unload_translation(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        app.state::<translate::TranslationService>().unload();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn download_translation(app: AppHandle) -> Result<(), String> {
    let registry = app.state::<JobRegistry>();
    let folder = app.state::<SettingsState>().get().translation_folder;
    let job = registry.create(&app, "download");
    let id = job.id.clone();
    let result = blocking(move || model::download(&job, &folder)).await;
    registry.remove(&id);
    result
}

#[tauri::command]
pub fn reveal_path(path: String) {
    files::reveal(Path::new(&path));
}

#[tauri::command]
pub fn minimize_to_tray(window: WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn minimize_window(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn toggle_maximize_window(window: WebviewWindow) -> Result<bool, String> {
    let is_max = window.is_maximized().map_err(|e| e.to_string())?;
    if is_max {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub fn is_window_maximized(window: WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn close_window(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}


//! Subtitle translation with one app-wide local model worker.
use crate::config::Settings;
use crate::files::{self, TempFile};
use crate::jobs::{parse_opts, run_files, FileResult, JobCtx, Outcome, Summary, CANCELLED};
use crate::mkv;
use crate::subtitles::{self, Format};
use crate::{langs, model};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

struct Worker {
    child: Arc<Mutex<Child>>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    device: String,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let mut child = self.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }
}

impl Worker {
    fn start(folder: &str) -> Result<Self, String> {
        let mut child = model::worker(folder)?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot start the local translator: {e}"))?;
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let child = Arc::new(Mutex::new(child));
        let mut worker = Self {
            child,
            input,
            output,
            device: String::new(),
        };
        let ready = worker.read(None)?;
        worker.device = ready["device"].as_str().ok_or("Local model did not load")?.to_string();
        Ok(worker)
    }

    fn read(&mut self, ctx: Option<&JobCtx>) -> Result<Value, String> {
        let mut line = String::new();
        let bytes = self
            .output
            .read_line(&mut line)
            .map_err(|e| e.to_string())?;
        if ctx.is_some_and(JobCtx::is_cancelled) {
            return Err(CANCELLED.into());
        }
        if bytes == 0 {
            return Err("Local translator stopped. Check the model installation.".into());
        }
        let msg: Value =
            serde_json::from_str(&line).map_err(|e| format!("Invalid translator response: {e}"))?;
        if let Some(error) = msg["error"].as_str() {
            return Err(error.into());
        }
        Ok(msg)
    }

    fn is_alive(&mut self) -> bool {
        self.child
            .lock()
            .unwrap()
            .try_wait()
            .map(|status| status.is_none())
            .unwrap_or(false)
    }

    fn translate(
        &mut self,
        ctx: &JobCtx,
        texts: &[String],
        tgt: &str,
        mut progress: impl FnMut(f32),
    ) -> Result<Vec<String>, String> {
        let target = if tgt == "nso" { "ns" } else { tgt };
        let request = json!({ "texts": texts, "target": target });
        let key = ctx.register_child(self.child.clone());
        let result = (|| {
            writeln!(self.input, "{request}").map_err(|e| format!("Local translator: {e}"))?;
            loop {
                let mut msg = self.read(Some(ctx))?;
                if let Some(fraction) = msg["progress"].as_f64() {
                    progress(fraction as f32);
                    continue;
                }
                let out: Vec<String> =
                    serde_json::from_value(msg["texts"].take()).map_err(|e| e.to_string())?;
                if out.len() != texts.len() {
                    return Err("Translation changed the subtitle count".into());
                }
                return Ok(out);
            }
        })();
        ctx.unregister_child(key);
        if ctx.is_cancelled() { Err(CANCELLED.into()) } else { result }
    }
}

#[derive(Default)]
pub struct TranslationService {
    operation: Mutex<()>,
    worker: Mutex<Option<Worker>>,
    loading: AtomicBool,
}

impl TranslationService {
    pub fn load(&self, folder: &str) -> Result<String, String> {
        let _operation = self.operation.lock().unwrap();
        let mut slot = self.worker.lock().unwrap();
        if let Some(worker) = slot.as_mut() {
            if worker.is_alive() {
                return Ok(worker.device.clone());
            }
        }
        slot.take();
        self.loading.store(true, Ordering::Release);
        let result = Worker::start(folder);
        self.loading.store(false, Ordering::Release);
        let worker = result?;
        let device = worker.device.clone();
        *slot = Some(worker);
        Ok(device)
    }

    pub fn unload(&self) {
        let _operation = self.operation.lock().unwrap();
        self.worker.lock().unwrap().take();
    }

    fn lease(&self) -> std::sync::MutexGuard<'_, ()> {
        self.operation.lock().unwrap()
    }

    pub fn loaded_device(&self) -> Option<String> {
        let mut slot = self.worker.lock().unwrap();
        if slot.as_mut().is_some_and(Worker::is_alive) {
            slot.as_ref().map(|worker| worker.device.clone())
        } else {
            slot.take();
            None
        }
    }

    pub fn is_loading(&self) -> bool {
        self.loading.load(Ordering::Acquire)
    }

    fn translate(
        &self,
        ctx: &JobCtx,
        texts: &[String],
        target: &str,
        progress: impl FnMut(f32),
    ) -> Result<Vec<String>, String> {
        let mut slot = self.worker.lock().unwrap();
        let Some(worker) = slot.as_mut() else {
            return Err("Load the local model before starting translation".into());
        };
        let result = worker.translate(ctx, texts, target, progress);
        if !worker.is_alive() {
            slot.take();
        }
        result
    }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct TranslateOpts {
    target: String,
    track_lang: String,
    mux_back: bool,
    set_default: bool,
}

pub fn job(ctx: &JobCtx, s: &Settings, opts: Value, service: &TranslationService) -> Result<Summary, String> {
    let o: TranslateOpts = parse_opts(opts)?;
    if !langs::translation_supported(&o.target) {
        return Err("Choose a target language".into());
    }
    let _lease = service.lease();
    if service.loaded_device().is_none() {
        return Err("Load the local model before starting translation".into());
    }
    let scratch = ctx.temp_dir()?;
    Ok(run_files(ctx, 1, |i, f| {
        translate_one(ctx, s, service, &o, &scratch, i, f)
    }))
}

/// `Movie.en` → `Movie` so the output becomes `Movie.ar.srt`, not `Movie.en.ar.srt`.
fn stem_without_lang(file: &Path) -> String {
    let stem = files::stem_of(file);
    match stem.rsplit_once('.') {
        Some((base, last)) if !base.is_empty() && langs::find(last).is_some() => base.to_string(),
        _ => stem,
    }
}

fn translate_one(
    ctx: &JobCtx,
    s: &Settings,
    service: &TranslationService,
    o: &TranslateOpts,
    scratch: &Path,
    index: usize,
    file: &Path,
) -> FileResult {
    let is_mkv = mkv::is_matroska(file);

    // 1. get the subtitle text
    let mut mkv_context = None;
    let (sub_path, format) = if is_mkv {
        let t = mkv::tools(s)?;
        let info = mkv::identify(&t.mkvmerge, file)?;
        let track = info
            .tracks
            .iter()
            .filter(|t| t.kind == "subtitles" && Format::from_codec(&t.codec_id).is_some())
            .find(|t| o.track_lang.trim().is_empty() || langs::matches(&t.language, &o.track_lang))
            .cloned();
        let Some(track) = track else {
            return Ok(Outcome::Skipped(
                "no matching text subtitle track (PGS / VobSub images can't be translated)".into(),
            ));
        };
        let format = Format::from_codec(&track.codec_id).unwrap();
        let extracted = scratch.join(format!("{index}-track{}.{}", track.id, format.ext()));
        let args: Vec<OsString> = vec![
            "--ui-language".into(),
            "en".into(),
            "--gui-mode".into(),
            file.into(),
            "tracks".into(),
            format!("{}:{}", track.id, extracted.display()).into(),
        ];
        mkv::run_tool(ctx, index, &t.mkvextract, &args, (0.0, 5.0))?;
        mkv_context = Some((t, info));
        (extracted, format)
    } else {
        let ext = files::ext_of(file);
        let format = Format::from_ext(&ext)
            .or_else(|| (ext == "sub").then_some(Format::Srt))
            .ok_or("unsupported subtitle format (SRT, VTT, ASS, SSA and MicroDVD SUB are supported)")?;
        (file.to_path_buf(), format)
    };

    // 2. translate
    let bytes = fs::read(&sub_path).map_err(|e| format!("Can't read subtitles: {e}"))?;
    let microdvd = subtitles::is_microdvd(&bytes);
    if files::ext_of(&sub_path) == "sub" && !microdvd {
        return Ok(Outcome::Skipped(
            "VobSub .sub is image-based and can't be translated; use its matching .idx only for muxing".into(),
        ));
    }
    let text = if microdvd {
        subtitles::decode(&subtitles::microdvd_to_srt(&bytes)?)
    } else {
        subtitles::decode(&bytes)
    };
    let mut doc = subtitles::parse(&text, format);
    let texts = doc.texts();
    if texts.is_empty() {
        return Ok(Outcome::Skipped("no subtitle lines found".into()));
    }
    let (from, span) = if is_mkv { (5.0, 85.0) } else { (0.0, 98.0) };
    let translated = service.translate(ctx, &texts, &o.target, |fraction| {
            ctx.progress(index, from + span * fraction);
        })?;
    if ctx.is_cancelled() {
        return Err(CANCELLED.into());
    }
    doc.set_texts(translated);
    let data = subtitles::to_bytes(&doc.render());
    let target_ext = if is_mkv {
        format.ext().to_string()
    } else if files::ext_of(file) == "sub" {
        "srt".into()
    } else {
        files::ext_of(file)
    };
    let lang_name = langs::name(&o.target);

    // 3a. put it back into the MKV as a new track
    if let (true, Some((t, info))) = (o.mux_back, mkv_context) {
        let sub_file = scratch.join(format!("{index}-translated.{target_ext}"));
        fs::write(&sub_file, &data).map_err(|e| format!("Can't write subtitles: {e}"))?;
        let out = file.to_path_buf();
        let tmp = TempFile::new(files::temp_sibling(&out));
        let mut a: Vec<OsString> = vec!["--ui-language".into(), "en".into(), "--gui-mode".into()];
        a.extend(["-o".into(), tmp.path().into()]);
        if o.set_default {
            for track in info.of_kind("subtitles") {
                a.extend([
                    "--default-track-flag".into(),
                    format!("{}:no", track.id).into(),
                ]);
            }
        }
        a.push(file.into());
        a.extend([
            "--language".into(),
            format!("0:{}", o.target).into(),
            "--track-name".into(),
            format!("0:{lang_name}").into(),
            "--default-track-flag".into(),
            (if o.set_default { "0:yes" } else { "0:no" }).into(),
            "--sub-charset".into(),
            "0:UTF-8".into(),
            sub_file.into(),
        ]);
        files::check_space(&out, files::size_of(file))?;
        mkv::run_tool(ctx, index, &t.mkvmerge, &a, (90.0, 100.0))?;
        let fin = files::finalize(s, file, tmp.path(), &out)?;
        let msg = format!(
            "{} lines → {lang_name} track in {}",
            texts.len(),
            files::name_of(&fin.path)
        );
        return Ok(if fin.warning {
            Outcome::Warn(msg)
        } else {
            Outcome::Done(msg)
        });
    }

    // 3b. write a sidecar file
    let dir = file.parent().unwrap_or(Path::new("."));
    let out = files::unique_path(&dir.join(format!(
        "{}.{}.{target_ext}",
        stem_without_lang(file),
        o.target
    )));
    files::write_atomic(&out, &data)?;
    let msg = format!("{} lines → {}", texts.len(), files::name_of(&out));
    Ok(Outcome::Done(msg))
}

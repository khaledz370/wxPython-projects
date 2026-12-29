//! One pinned Windows x64 runtime and SMaLL-100 model. Only explicit setup uses the network.
use crate::files::TEMP_MARKER;
use crate::jobs::{JobCtx, CANCELLED};
use crate::process;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

#[derive(Deserialize)]
struct Asset {
    url: String,
    size: u64,
    sha256: String,
    #[serde(default)]
    gpu: bool,
}

// The webview can reload independently of an in-flight download.
static ACTIVE: Mutex<Option<Status>> = Mutex::new(None);

#[derive(Clone, Serialize)]
pub struct Status {
    ready: bool,
    size: u64,
    folder: String,
    gpu: bool,
    device: String,
    job: Option<String>,
    bytes: u64,
    phase: String,
}

fn assets() -> Vec<Asset> {
    serde_json::from_str(include_str!("translation-assets.json")).expect("translation manifest")
}

const MODEL_DIR: &str = "small100-int8";

fn directory(folder: &str) -> Result<PathBuf, String> {
    let path = Path::new(folder);
    if !path.is_absolute() {
        return Err("Choose a model folder first".into());
    }
    Ok(if path.ends_with(MODEL_DIR) {
        path.to_path_buf()
    } else {
        path.join(MODEL_DIR)
    })
}

fn runtime_dir() -> Result<PathBuf, String> {
    dirs::data_local_dir()
        .map(|dir| dir.join("MKVBatch").join("translator-v1"))
        .ok_or("Local application data folder is unavailable".into())
}

fn needs_gpu_library(runtime: &Path) -> bool {
    crate::config::which("nvidia-smi.exe").is_some()
        && crate::config::which("cublas64_12.dll").is_none()
        && !runtime.join("nvidia/cublas/bin/cublas64_12.dll").is_file()
}

fn installed(runtime: &Path) -> bool {
    runtime.join("python.exe").is_file() && runtime.join("ready").is_file()
}

fn present(asset: &Asset, dir: &Path) -> bool {
    dir.join(asset.name())
        .metadata()
        .is_ok_and(|m| m.len() == asset.size)
}

fn partial(path: &Path) -> PathBuf {
    path.with_file_name(format!(
        "{}{}{}",
        path.file_stem().unwrap().to_string_lossy(),
        TEMP_MARKER,
        path.extension().unwrap_or_default().to_string_lossy()
    ))
}

fn cached(asset: &Asset, path: &Path) -> u64 {
    if path.metadata().is_ok_and(|m| m.len() == asset.size) {
        asset.size
    } else {
        partial(path)
            .metadata()
            .map(|m| m.len())
            .unwrap_or(0)
            .min(asset.size)
    }
}

pub fn status(folder: &str) -> Result<Status, String> {
    if let Some(active) = ACTIVE.lock().unwrap().clone() {
        return Ok(active);
    }
    let runtime = runtime_dir()?;
    let dir = directory(folder).ok();
    let files = assets();
    let runtime_ready = installed(&runtime);
    let ready = runtime_ready
        && dir.as_ref().is_some_and(|path| {
            path.join("ready").is_file()
                && files
                    .iter()
                    .filter(|a| !a.archive())
                    .all(|a| present(a, path))
        });
    let gpu = needs_gpu_library(&runtime);
    let mut size = 0;
    let mut bytes = 0;
    for asset in files {
        if (asset.gpu && !gpu) || (!asset.gpu && asset.archive() && runtime_ready) {
            continue;
        }
        size += asset.size;
        let parent = if asset.archive() {
            Some(&runtime)
        } else {
            dir.as_ref()
        };
        if let Some(parent) = parent {
            bytes += cached(&asset, &parent.join(asset.name()));
        }
    }
    Ok(Status {
        ready,
        size,
        bytes,
        job: None,
        phase: String::new(),
        folder: dir.map(|p| p.display().to_string()).unwrap_or_default(),
        gpu,
        device: fs::read_to_string(runtime.join("ready")).unwrap_or_default(),
    })
}

pub fn worker(folder: &str) -> Result<std::process::Command, String> {
    if !status(folder)?.ready {
        return Err("Download the local model on the Translate page first".into());
    }
    Ok(command(&runtime_dir()?, &directory(folder)?))
}

fn command(runtime: &Path, dir: &Path) -> std::process::Command {
    let mut cmd = process::command(&runtime.join("python.exe"));
    cmd.current_dir(runtime)
        .args([
            "-I",
            "-B",
            "-X",
            "utf8",
            "-u",
            "-c",
            include_str!("translate_local.py"),
        ])
        .arg(dir);
    cmd
}

impl Asset {
    fn name(&self) -> &str {
        self.url.rsplit('/').next().unwrap()
    }

    fn archive(&self) -> bool {
        self.url.ends_with(".whl") || self.url.ends_with(".zip")
    }

    fn fetch(
        &self,
        client: &Client,
        path: &Path,
        mut update: impl FnMut(u64) -> Result<(), String>,
    ) -> Result<(), String> {
        let part = partial(path);
        let existing = path.exists();
        let mut bytes = cached(self, path);
        if existing && bytes != self.size {
            return Err("A different file already exists here. Choose a different folder.".into());
        }
        let mut hash = Sha256::new();
        if existing || bytes > 0 {
            let saved = if existing { path } else { &part };
            if saved.metadata().map_err(|e| e.to_string())?.len() != bytes {
                return Err("Unexpected file size. Choose a different folder.".into());
            }
            // Rehash the prefix before appending so only a verified whole file can be installed.
            let mut input = File::open(saved).map_err(|e| e.to_string())?;
            let mut buffer = vec![0; 256 * 1024];
            loop {
                let n = input.read(&mut buffer).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                hash.update(&buffer[..n]);
                update(bytes)?;
            }
        }
        if bytes < self.size {
            let mut req = client.get(&self.url);
            if bytes > 0 {
                req = req.header(reqwest::header::RANGE, format!("bytes={bytes}-"));
            }
            let mut response = req
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(|e| e.without_url().to_string())?;
            if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
                let expected = format!("bytes {}-{}/{}", bytes, self.size - 1, self.size);
                if response
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    != Some(expected.as_str())
                {
                    return Err("The server returned the wrong download range".into());
                }
            } else {
                // A server may ignore Range and send the complete file instead.
                bytes = 0;
                hash = Sha256::new();
            }
            let mut file = OpenOptions::new()
                .create(true)
                .write(true)
                .append(bytes > 0)
                .truncate(bytes == 0)
                .open(&part)
                .map_err(|e| e.to_string())?;
            let mut buffer = vec![0; 128 * 1024];
            loop {
                let n = response.read(&mut buffer).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                bytes += n as u64;
                if bytes > self.size {
                    return Err("Unexpected download size".into());
                }
                file.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
                hash.update(&buffer[..n]);
                update(bytes)?;
            }
        }
        if bytes != self.size {
            return Err("Download interrupted. Resume to continue.".into());
        }
        if format!("{:x}", hash.finalize()) != self.sha256 {
            if existing {
                return Err("Existing file failed verification. Choose a different folder.".into());
            }
            let _ = fs::remove_file(&part);
            return Err("Download verification failed. Please retry.".into());
        }
        if !existing {
            fs::rename(part, path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

pub fn download(job: &JobCtx, folder: &str) -> Result<(), String> {
    static INSTALL: Mutex<()> = Mutex::new(());
    let Ok(_lock) = INSTALL.try_lock() else {
        return Ok(());
    };
    let mut state = status(folder)?;
    if state.ready {
        return Ok(());
    }
    state.job = Some(job.id.clone());
    state.phase = "Preparing download".into();
    *ACTIVE.lock().unwrap() = Some(state.clone());
    let result = install(job, &state);
    *ACTIVE.lock().unwrap() = None;
    result
}

fn install(job: &JobCtx, state: &Status) -> Result<(), String> {
    let dir = PathBuf::from(&state.folder);
    if !dir.is_absolute() {
        return Err("Choose a model folder first".into());
    }
    let runtime = runtime_dir()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&runtime).map_err(|e| e.to_string())?;
    let report = |bytes, phase: &str| {
        if let Some(progress) = ACTIVE.lock().unwrap().as_mut() {
            progress.bytes = bytes;
            progress.phase = phase.into();
        }
    };
    let client = Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| e.to_string())?;
    let mut done = state.bytes;
    for asset in assets() {
        if (asset.gpu && !state.gpu) || (asset.archive() && !asset.gpu && installed(&runtime)) {
            continue;
        }
        let path = if asset.archive() { &runtime } else { &dir }.join(asset.name());
        let saved = cached(&asset, &path);
        let base = done.saturating_sub(saved);
        let label = if asset.gpu {
            "NVIDIA acceleration"
        } else if asset.archive() {
            "Translation runtime"
        } else {
            "SMaLL-100 model"
        };
        let mut last = None;
        let mut update = |bytes: u64| {
            if job.is_cancelled() {
                return Err(CANCELLED.to_string());
            }
            let step = bytes / 262144;
            if last != Some(step) {
                let action = if bytes == asset.size {
                    "Verifying"
                } else {
                    "Downloading"
                };
                report(base + bytes, &format!("{action} {label}"));
                last = Some(step);
            }
            Ok(())
        };
        update(saved)?;
        asset
            .fetch(&client, &path, update)
            .map_err(|e| format!("{}: {e}", asset.name()))?;
        done = base + asset.size;
        if asset.archive() {
            report(done, &format!("Installing {label}"));
            let file = File::open(&path).map_err(|e| e.to_string())?;
            zip::ZipArchive::new(file)
                .and_then(|mut archive| archive.extract(&runtime))
                .map_err(|e| format!("Cannot install {}: {e}", asset.name()))?;
        }
    }
    report(done, "Checking model");
    let check = command(&runtime, &dir)
        .arg("--check")
        .output()
        .map_err(|e| e.to_string())?;
    if !check.status.success() {
        return Err(format!(
            "Could not load model. {}",
            String::from_utf8_lossy(&check.stderr)
        ));
    }
    if job.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let output = String::from_utf8_lossy(&check.stdout);
    let device = output.lines().last().ok_or("Missing translation device")?;
    fs::write(runtime.join("ready"), device).map_err(|e| e.to_string())?;
    fs::write(dir.join("ready"), b"small100-int8").map_err(|e| e.to_string())?;
    for asset in assets().iter().filter(|a| a.archive()) {
        let _ = fs::remove_file(runtime.join(asset.name()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    #[test]
    fn resume_uses_range_and_restarts_safely_if_ignored() {
        for ranged in [true, false] {
            let server = TcpListener::bind("127.0.0.1:0").unwrap();
            let asset = Asset {
                url: format!("http://{}/model.bin", server.local_addr().unwrap()),
                size: 6,
                sha256: format!("{:x}", Sha256::digest(b"abcdef")),
                gpu: false,
            };
            let responder = std::thread::spawn(move || {
                let (mut socket, _) = server.accept().unwrap();
                let request: Vec<_> = BufReader::new(&socket)
                    .lines()
                    .map(Result::unwrap)
                    .take_while(|line| !line.is_empty())
                    .collect();
                assert!(request
                    .iter()
                    .any(|line| line.eq_ignore_ascii_case("Range: bytes=3-")));
                let response = if ranged {
                    "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 3-5/6\r\nContent-Length: 3\r\n\r\ndef"
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nabcdef"
                };
                socket.write_all(response.as_bytes()).unwrap();
            });
            let path =
                std::env::temp_dir().join(format!("mkv-test-{}-{ranged}.bin", std::process::id()));
            fs::write(partial(&path), b"abc").unwrap();
            let client = Client::builder().no_proxy().build().unwrap();
            asset.fetch(&client, &path, |_| Ok(())).unwrap();
            responder.join().unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"abcdef");
            assert!(!partial(&path).exists());
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn choose_a_parent_or_reopen_an_existing_model_directory() {
        assert!(directory("").is_err());
        let root = std::env::temp_dir().join("Custom Models");
        let dir = directory(root.to_str().unwrap()).unwrap();
        assert_eq!(dir, root.join(MODEL_DIR));
        assert_eq!(directory(dir.to_str().unwrap()).unwrap(), dir);
    }

    #[test]
    fn pinned_assets_include_one_model_and_a_cpu_runtime() {
        let files = assets();
        assert_eq!(files.iter().filter(|a| a.name() == "model.bin").count(), 1);
        assert!(files
            .iter()
            .any(|a| !a.gpu && a.name().starts_with("ctranslate2-")));
        for file in files {
            assert!(file.url.starts_with("https://"));
            assert!(file.size > 0);
            assert_eq!(file.sha256.len(), 64);
        }
    }
}

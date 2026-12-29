//! Background jobs: one job = one tool run over a list of files.
//! Progress is reported to the UI through the "job" event.

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use tauri::{AppHandle, Emitter};

pub const CANCELLED: &str = "Cancelled";

/// What happened to one file.
pub enum Outcome {
    Done(String),
    Warn(String),
    Skipped(String),
}

pub type FileResult = Result<Outcome, String>;

#[derive(Default, Clone, Copy)]
pub struct Summary {
    pub ok: usize,
    pub failed: usize,
    pub skipped: usize,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
enum JobEvent<'a> {
    File {
        job: &'a str,
        index: usize,
        status: &'a str,
        progress: f32,
        message: &'a str,
    },
    Log {
        job: &'a str,
        level: &'a str,
        text: &'a str,
    },
    Done {
        job: &'a str,
        ok: usize,
        failed: usize,
        skipped: usize,
        cancelled: bool,
    },
}

pub fn parse_opts<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|e| format!("Invalid options: {e}"))
}

#[derive(Default)]
struct QueueState {
    pending: VecDeque<PathBuf>,
    next: usize,
    active: usize,
    scanning: bool,
    paused: bool,
    closed: bool,
}

#[derive(Default)]
pub struct FileQueue {
    state: Mutex<QueueState>,
    changed: Condvar,
}

impl FileQueue {
    /// Keep workers available while the UI finishes scanning and sorting new paths.
    pub fn append(&self, files: Vec<String>, scanning: bool) -> bool {
        let mut q = self.state.lock().unwrap();
        if q.closed { return false; }
        q.pending.extend(files.into_iter().map(PathBuf::from));
        q.scanning = scanning;
        self.changed.notify_all();
        true
    }

    fn take(&self, started: impl FnOnce(usize)) -> Option<(usize, PathBuf)> {
        let mut q = self.state.lock().unwrap();
        loop {
            if q.closed || (q.pending.is_empty() && q.active == 0 && !q.scanning) {
                q.closed = true;
                self.changed.notify_all();
                return None;
            }
            if !q.paused {
                if let Some(file) = q.pending.pop_front() {
                    let index = q.next;
                    q.next += 1;
                    q.active += 1;
                    // Publish the start before another worker can take the next row.
                    started(index);
                    return Some((index, file));
                }
            }
            q = self.changed.wait(q).unwrap();
        }
    }

    fn completed(&self) {
        let mut q = self.state.lock().unwrap();
        q.active -= 1;
        if q.active == 0 { self.changed.notify_all(); }
    }

    pub fn close(&self) -> usize {
        let mut q = self.state.lock().unwrap();
        q.closed = true;
        self.changed.notify_all();
        q.next + q.pending.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parallel_workers_claim_rows_in_order_including_live_additions() {
        let queue = FileQueue::default();
        let starts = Mutex::new(Vec::new());
        queue.append((0..16).map(|i| i.to_string()).collect(), true);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    while let Some((i, path)) = queue.take(|i| starts.lock().unwrap().push(i)) {
                        assert_eq!(path, PathBuf::from(i.to_string()));
                        if i == 3 {
                            assert!(queue.append((16..32).map(|i| i.to_string()).collect(), false));
                        }
                        std::thread::yield_now();
                        queue.completed();
                    }
                });
            }
        });
        assert_eq!(*starts.lock().unwrap(), (0..32).collect::<Vec<_>>());
        assert!(!queue.append(vec!["late".into()], false));
    }

    #[test]
    fn active_scan_keeps_queue_open_and_close_wakes_waiters() {
        let queue = FileQueue::default();
        queue.append(vec![], true);
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| queue.take(|_| {}));
            assert!(queue.append(vec!["next".into()], true));
            assert_eq!(waiting.join().unwrap(), Some((0, PathBuf::from("next"))));
            queue.completed();
            let waiting = scope.spawn(|| queue.take(|_| {}));
            queue.close();
            assert_eq!(waiting.join().unwrap(), None);
        });
    }
}

pub struct JobCtx {
    pub id: String,
    app: AppHandle,
    cancelled: AtomicBool,
    pub queue: FileQueue,
    children: Mutex<HashMap<u64, Arc<Mutex<Child>>>>,
    next_child: AtomicU64,
    last_progress: Mutex<HashMap<usize, i32>>,
}

impl JobCtx {
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.queue.close();
        for child in self.children.lock().unwrap().values() {
            let _ = child.lock().unwrap().kill();
        }
    }

    /// Pausing freezes running tools (ffmpeg, mkvmerge...) and holds back files not started yet.
    pub fn set_paused(&self, on: bool) {
        let mut q = self.queue.state.lock().unwrap();
        if q.paused == on {
            return;
        }
        q.paused = on;
        for child in self.children.lock().unwrap().values() {
            suspend(&child.lock().unwrap(), on);
        }
        drop(q);
        self.queue.changed.notify_all();
    }

    /// Blocks while the job is paused (returns straight away on cancel).
    pub fn wait_if_paused(&self) {
        let mut q = self.queue.state.lock().unwrap();
        while q.paused && !self.is_cancelled() {
            q = self.queue.changed.wait(q).unwrap();
        }
    }

    pub fn register_child(&self, child: Arc<Mutex<Child>>) -> u64 {
        let key = self.next_child.fetch_add(1, Ordering::SeqCst);
        // hold the pause lock so a pause can't slip in between spawn and registration
        let q = self.queue.state.lock().unwrap();
        if self.is_cancelled() {
            let _ = child.lock().unwrap().kill();
        } else if q.paused {
            suspend(&child.lock().unwrap(), true);
        }
        self.children.lock().unwrap().insert(key, child);
        drop(q);
        key
    }

    pub fn unregister_child(&self, key: u64) {
        self.children.lock().unwrap().remove(&key);
    }

    pub fn status(&self, index: usize, status: &str, progress: f32, message: &str) {
        let _ = self.app.emit(
            "job",
            JobEvent::File { job: &self.id, index, status, progress, message },
        );
    }

    /// Reports running progress (0-100) for one file; throttled to half-percent steps.
    pub fn progress(&self, index: usize, pct: f32) {
        let pct = pct.clamp(0.0, 100.0);
        let step = (pct * 2.0) as i32;
        {
            let mut last = self.last_progress.lock().unwrap();
            if last.get(&index) == Some(&step) {
                return;
            }
            last.insert(index, step);
        }
        self.status(index, "running", pct, "");
    }

    pub fn log(&self, level: &str, text: &str) {
        let _ = self.app.emit("job", JobEvent::Log { job: &self.id, level, text });
    }

    /// Per-job scratch folder in %TEMP%, removed when the job ends.
    pub fn temp_dir(&self) -> Result<PathBuf, String> {
        let dir = std::env::temp_dir().join("MKVBatch").join(&self.id);
        std::fs::create_dir_all(&dir).map_err(|e| format!("Temp folder: {e}"))?;
        Ok(dir)
    }

    pub fn finish(&self, summary: Summary) {
        let _ = std::fs::remove_dir_all(std::env::temp_dir().join("MKVBatch").join(&self.id));
        let _ = self.app.emit(
            "job",
            JobEvent::Done {
                job: &self.id,
                ok: summary.ok,
                failed: summary.failed,
                skipped: summary.skipped,
                cancelled: self.is_cancelled(),
            },
        );
    }
}

/// Runs `work` for every file (in parallel when `threads > 1`), turning each
/// result into a status event. Panics inside `work` fail only that file.
pub fn run_files<F>(ctx: &JobCtx, threads: usize, work: F) -> Summary
where
    F: Fn(usize, &Path) -> FileResult + Sync,
{
    let ok = AtomicUsize::new(0);
    let failed = AtomicUsize::new(0);
    let skipped = AtomicUsize::new(0);

    let one = |index: usize, path: &PathBuf| {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        match catch_unwind(AssertUnwindSafe(|| work(index, path))) {
            Ok(Ok(Outcome::Done(msg))) => {
                ok.fetch_add(1, Ordering::SeqCst);
                ctx.status(index, "done", 100.0, &msg);
            }
            Ok(Ok(Outcome::Warn(msg))) => {
                ok.fetch_add(1, Ordering::SeqCst);
                ctx.status(index, "warn", 100.0, &msg);
                ctx.log("warn", &format!("{name}: {msg}"));
            }
            Ok(Ok(Outcome::Skipped(msg))) => {
                skipped.fetch_add(1, Ordering::SeqCst);
                ctx.status(index, "skipped", 0.0, &msg);
                ctx.log("info", &format!("{name}: skipped, {msg}"));
            }
            Ok(Err(e)) if e == CANCELLED => ctx.status(index, "cancelled", 0.0, ""),
            Ok(Err(e)) => {
                failed.fetch_add(1, Ordering::SeqCst);
                ctx.status(index, "error", 0.0, &e);
                ctx.log("error", &format!("{name}: {e}"));
            }
            Err(_) => {
                failed.fetch_add(1, Ordering::SeqCst);
                ctx.status(index, "error", 0.0, "Internal error");
                ctx.log("error", &format!("{name}: internal error (panic)"));
            }
        }
    };

    let worker = || {
        while let Some((index, path)) = ctx.queue.take(|i| ctx.status(i, "running", 0.0, "")) {
            one(index, &path);
            ctx.queue.completed();
        }
    };
    if threads > 1 {
        match rayon::ThreadPoolBuilder::new().num_threads(threads).build() {
            Ok(pool) => { pool.broadcast(|_| worker()); }
            Err(_) => worker(),
        }
    } else {
        worker();
    }

    Summary {
        ok: ok.into_inner(),
        failed: failed.into_inner(),
        skipped: skipped.into_inner(),
    }
}

/// Suspends or resumes a whole process (all its threads).
#[cfg(windows)]
fn suspend(child: &Child, on: bool) {
    use std::os::windows::io::AsRawHandle;
    #[link(name = "ntdll")]
    extern "system" {
        fn NtSuspendProcess(process: *mut std::ffi::c_void) -> i32;
        fn NtResumeProcess(process: *mut std::ffi::c_void) -> i32;
    }
    let handle = child.as_raw_handle() as *mut std::ffi::c_void;
    // SAFETY: the handle belongs to a live `Child` we hold a lock on
    unsafe {
        if on { NtSuspendProcess(handle) } else { NtResumeProcess(handle) };
    }
}

#[cfg(not(windows))]
fn suspend(_child: &Child, _on: bool) {}

#[derive(Default)]
pub struct JobRegistry {
    jobs: Mutex<HashMap<String, Arc<JobCtx>>>,
    counter: AtomicU64,
}

impl JobRegistry {
    pub fn create(&self, app: &AppHandle, kind: &str) -> Arc<JobCtx> {
        let n = self.counter.fetch_add(1, Ordering::SeqCst) + 1;
        let ctx = Arc::new(JobCtx {
            id: format!("{kind}-{n}-{}", std::process::id()),
            app: app.clone(),
            cancelled: AtomicBool::new(false),
            queue: FileQueue::default(),
            children: Mutex::new(HashMap::new()),
            next_child: AtomicU64::new(0),
            last_progress: Mutex::new(HashMap::new()),
        });
        self.jobs.lock().unwrap().insert(ctx.id.clone(), ctx.clone());
        ctx
    }

    pub fn get(&self, id: &str) -> Option<Arc<JobCtx>> {
        self.jobs.lock().unwrap().get(id).cloned()
    }

    pub fn remove(&self, id: &str) {
        self.jobs.lock().unwrap().remove(id);
    }

    pub fn any_running(&self) -> bool {
        !self.jobs.lock().unwrap().is_empty()
    }

    pub fn cancel_all(&self) {
        for job in self.jobs.lock().unwrap().values() {
            job.cancel();
        }
    }
}

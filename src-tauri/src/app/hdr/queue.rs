use super::*;
use std::sync::MutexGuard;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Record {
    id: String,
    version: String,
    pair: Pair,
    state: String,
    detail: String,
    output: Option<PathBuf>,
    checksum: String,
}
impl Record {
    pub(super) fn matches(&self, p: &Pair) -> bool {
        if self.version != VERSION || self.pair.key() != p.key() || self.pair.root != p.root {
            return false;
        }
        // A library re-scan can recognise the original pair from an earlier card import.
        if self.pair.destination != p.destination
            && !(self.pair.raw == p.raw && self.pair.jpg == p.jpg && p.library)
        {
            return false;
        }
        match self.state.as_str() {
            "waiting" | "running" => true,
            "done" => self
                .output
                .as_ref()
                .is_some_and(|path| digest(path).is_ok_and(|h| h == self.checksum)),
            _ => false,
        }
    }
    fn receipt(&self) -> Result<&Path, String> {
        let output = self
            .output
            .as_deref()
            .filter(|_| self.state == "done")
            .ok_or("成片尚未完成")?;
        if !valid_output_name(&self.pair.destination, output)
            || output == self.pair.jpg
            || kind(output) != Some(false)
            || digest(output)? != self.checksum
        {
            return Err("成片已更改或移动".into());
        }
        Ok(output)
    }
}
#[derive(Default, Serialize, Deserialize, Clone)]
struct Database {
    paused: bool,
    jobs: Vec<Record>,
}
impl Database {
    fn recover(&mut self) {
        for j in &mut self.jobs {
            if j.state == "running" {
                j.state = "waiting".into();
            }
            if j.version != VERSION && j.state == "waiting" {
                j.state = "failed".into();
                j.detail = "引擎已更新，请重新配对".into();
            }
        }
    }
    fn next(&mut self, busy: &HashSet<String>) -> Option<Record> {
        if self.paused {
            return None;
        }
        let j = self
            .jobs
            .iter_mut()
            .find(|j| j.state == "waiting" && !busy.contains(&j.id))?;
        j.state = "running".into();
        Some(j.clone())
    }
    fn control(&mut self, action: &str, id: Option<&str>) -> Result<(), String> {
        match action {
            "pause" => self.paused = true,
            "resume" => self.paused = false,
            "cancel" | "retry" => {
                for j in self
                    .jobs
                    .iter_mut()
                    .filter(|j| id.is_none_or(|id| id == j.id))
                {
                    match (action, j.state.as_str()) {
                        ("cancel", "waiting" | "running") => {
                            j.state = "cancelled".into();
                            j.detail.clear();
                        }
                        ("retry", "cancelled" | "failed")
                            if (id.is_some() || j.state == "failed") && j.version == VERSION =>
                        {
                            j.state = "waiting".into();
                            j.detail.clear();
                        }
                        _ => {}
                    }
                }
            }
            _ => return Err("无效队列操作".into()),
        }
        Ok(())
    }
}
#[derive(Default)]
pub(in crate::app) struct Queue {
    path: PathBuf,
    db: Database,
    lock: Option<File>,
    active: bool,
    meter: Meter,
    error: Option<String>,
}
impl Queue {
    fn persist(&mut self) -> Result<(), String> {
        let status = write_json(&self.path, &self.db);
        self.error = status.as_ref().err().cloned();
        status
    }
    fn update(
        &mut self,
        f: impl FnOnce(&mut Database) -> Result<(), String>,
    ) -> Result<(), String> {
        let before = self.db.clone();
        if let Err(e) = f(&mut self.db) {
            self.db = before;
            return Err(e);
        }
        if let Err(e) = self.persist() {
            self.db = before;
            return Err(e);
        }
        let active = |db: &Database| {
            db.jobs
                .iter()
                .any(|j| matches!(j.state.as_str(), "waiting" | "running"))
        };
        if !active(&before) && active(&self.db) {
            self.meter = Meter::default();
        }
        if before.paused != self.db.paused {
            self.meter.reset_speed();
        }
        Ok(())
    }
}
fn acquire<'a>(session: &'a Session, app: &AppHandle) -> Result<MutexGuard<'a, Queue>, String> {
    let mut q = session.hdr.lock().map_err(err)?;
    if q.lock.is_none() {
        let dir = data(app)?;
        fs::create_dir_all(&dir).map_err(err)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("uhdr.lock"))
            .map_err(err)?;
        lock.try_lock()
            .map_err(|_| "另一个 AlphaDrop 窗口正在管理 HDR 队列")?;
        q.path = dir.join("uhdr.json");
        match fs::read(&q.path) {
            Ok(bytes) => {
                q.db = serde_json::from_slice(&bytes).map_err(err)?;
                q.db.recover();
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(err(e)),
        }
        q.lock = Some(lock);
    }
    Ok(q)
}
pub(super) fn snapshot(app: &AppHandle) -> Result<Vec<Record>, String> {
    let session = app.state::<Session>();
    let q = acquire(&session, app)?;
    Ok(q.db.jobs.clone())
}
pub(super) fn enqueue(app: &AppHandle, pairs: Vec<Pair>, cross: bool) -> Result<(), String> {
    let session = app.state::<Session>();
    let mut q = acquire(&session, app)?;
    q.update(|db| {
        for pair in pairs {
            if pair.raw_hash.is_empty() || pair.jpg_hash.is_empty() {
                return Err("请先校验本地原片".into());
            }
            let id = blake3::hash(&serde_json::to_vec(&(VERSION, &pair)).map_err(err)?)
                .to_hex()
                .to_string();
            let skip = pair.cross && !cross;
            if db.jobs.iter().any(|j| j.matches(&pair)) {
                continue;
            }
            if let Some(j) = db.jobs.iter_mut().find(|j| j.id == id) {
                if matches!(j.state.as_str(), "waiting" | "running") {
                    continue;
                }
                j.state = if skip { "skipped" } else { "waiting" }.into();
                j.detail.clear();
                j.output = None;
                j.checksum.clear();
                continue;
            }
            db.jobs.push(Record {
                id,
                version: VERSION.into(),
                pair,
                state: if skip { "skipped" } else { "waiting" }.into(),
                detail: if skip { "未确认跨卡配对" } else { "" }.into(),
                output: None,
                checksum: String::new(),
            });
        }
        Ok(())
    })?;
    start(app, &mut q);
    Ok(())
}

fn start(app: &AppHandle, q: &mut Queue) {
    if q.active || q.db.paused || !q.db.jobs.iter().any(|j| j.state == "waiting") {
        return;
    }
    q.active = true;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || run_queue(app));
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(in crate::app) enum Performance {
    Eco,
    #[default]
    Balanced,
    Full,
}

#[derive(Clone, Copy)]
struct Budget {
    photos: usize,
    threads: usize,
}
fn budget(mode: Performance, cpus: usize, free_mib: u64) -> Budget {
    let cpus = cpus.max(1);
    let (limit, threads) = match mode {
        Performance::Eco => (1, cpus.min(2)),
        Performance::Balanced => (3, (cpus - cpus.div_ceil(4)).max(1)),
        Performance::Full => (4, cpus),
    };
    // Leave 2 GiB for Windows; allow 1 GiB per concurrent decoder/encoder pair.
    let memory = (free_mib.saturating_sub(2048) / 1024).max(1) as usize;
    Budget {
        photos: limit.min((threads / 3).max(1)).min(memory),
        threads,
    }
}
#[cfg(windows)]
fn available_mib() -> u64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut info = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: dwLength describes this writable, fully initialized structure.
    if unsafe { GlobalMemoryStatusEx(&mut info) }.is_ok() {
        info.ullAvailPhys >> 20
    } else {
        0
    }
}
#[cfg(not(windows))]
fn available_mib() -> u64 {
    0
}

#[test]
fn pause_keeps_batch_count_but_resets_time_estimate() {
    let mut meter = Meter::default();
    meter.begin();
    meter.completed();
    meter.processed = 1;
    assert!(meter.rate.is_some());
    meter.reset_speed();
    assert_eq!(meter.processed, 1);
    assert!(meter.rate.is_none());
}

#[derive(Default)]
struct Meter {
    processed: usize,
    started: Option<std::time::Instant>,
    completed: usize,
    rate: Option<f64>,
}
impl Meter {
    fn reset_speed(&mut self) {
        self.started = None;
        self.rate = None;
        self.completed = 0;
    }
    fn begin(&mut self) {
        if self.started.is_none() {
            self.started = Some(std::time::Instant::now());
            self.completed = 0;
            self.rate = None;
        }
    }
    fn completed(&mut self) {
        if let Some(start) = self.started {
            self.completed += 1;
            self.rate =
                Some(60.0 * self.completed as f64 / start.elapsed().as_secs_f64().max(0.001));
        }
    }
}

fn importing(session: &Session) -> bool {
    session.task.lock().map_or(true, |task| task.is_some())
}

// Only the coordinator dispatches jobs and publishes verified files. A retry
// cannot reuse an id until the cancelled worker has returned its private result.
fn run_queue(app: AppHandle) {
    use std::sync::mpsc;
    use std::time::Duration;
    let session = app.state::<Session>();
    let cpus = std::thread::available_parallelism().map_or(1, usize::from);
    let (tx, rx) = mpsc::channel();
    let mut busy = HashSet::new();
    let tick = Duration::from_millis(200);
    loop {
        let defer = importing(&session);
        let mode = if defer {
            None
        } else {
            get_settings(app.clone())
                .ok()
                .and_then(|s| s.hdr)
                .map(|h| h.performance)
        };
        let limits = budget(mode.unwrap_or_default(), cpus, available_mib());
        {
            let Ok(mut q) = session.hdr.lock() else {
                return;
            };
            if !defer && q.error.is_none() {
                while busy.len() < limits.photos {
                    let Some(job) = q.db.next(&busy) else { break };
                    q.meter.begin();
                    busy.insert(job.id.clone());
                    let tx = tx.clone();
                    let app = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            let session = app.state::<Session>();
                            authorised(&app, &job.pair)?;
                            process(
                                &job.pair,
                                || {
                                    if importing(&session) {
                                        return 1;
                                    }
                                    let running = session.hdr.lock().map_or(limits.photos, |q| {
                                        q.db.jobs.iter().filter(|j| j.state == "running").count()
                                    });
                                    (limits.threads / running.max(1)).clamp(1, 12)
                                },
                                || {
                                    session.hdr.lock().is_ok_and(|q| {
                                        q.db.jobs
                                            .iter()
                                            .any(|j| j.id == job.id && j.state == "running")
                                    })
                                },
                                |raw, jpg| codec::isolated(raw, jpg, job.pair.strength),
                            )
                        }))
                        .unwrap_or_else(|_| Err("处理异常，原件已保留".into()));
                        let _ = tx.send((job.id, result));
                    });
                }
            }
            if busy.is_empty() {
                // Keep the last rate visible at completion. begin() resets it
                // for the next active interval, without counting the idle time.
                q.meter.started = None;
                if q.error.is_some()
                    || q.db.paused
                    || !q.db.jobs.iter().any(|j| j.state == "waiting")
                {
                    q.active = false;
                    return;
                }
            }
        }
        if busy.is_empty() {
            // Only an import can leave the coordinator waiting without workers.
            std::thread::sleep(tick);
            continue;
        }
        // A completion frees a slot. No need to reread preferences on a timer.
        let Ok((id, pending)) = rx.recv() else {
            return;
        };
        busy.remove(&id);
        let Ok(mut q) = session.hdr.lock() else {
            return;
        };
        // Cancellation wins until this short publication step.
        let Some(item) =
            q.db.jobs
                .iter_mut()
                .find(|j| j.id == id && j.state == "running")
        else {
            continue;
        };
        match pending.and_then(|v| v.publish(&item.pair.destination)) {
            Ok((path, hash)) => {
                item.state = "done".into();
                item.output = Some(path);
                item.checksum = hash;
                q.meter.completed();
                if let Ok(mut index) = session.index.lock() {
                    index.clear();
                }
            }
            Err(e) => {
                item.state = "failed".into();
                item.detail = e;
            }
        }
        q.meter.processed += 1;
        // A write failure blocks new work; finish draining in-flight workers.
        let _ = q.persist();
    }
}
fn authorised(app: &AppHandle, p: &Pair) -> Result<(), String> {
    p.validate()?;
    if !p.picked_folder
        && !get_settings(app.clone())?
            .profiles
            .iter()
            .any(|pr| engine::absolute(&pr.root).is_ok_and(|root| root == p.root))
    {
        return Err("图库预设已变更，请重新确认".into());
    }
    if app
        .state::<Session>()
        .cards
        .lock()
        .map_err(err)?
        .values()
        .any(|c| {
            fs::canonicalize(&c.root).is_ok_and(|r| {
                engine::within(&p.destination, &r)
                    || engine::within(&p.jpg, &r)
                    || engine::within(&p.raw, &r)
            })
        })
    {
        return Err("不能在来源卡或导入目录中生成副本".into());
    }
    Ok(())
}
#[cfg(windows)]
fn free_space(dir: &Path) -> Result<u64, String> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::GetDiskFreeSpaceExW};
    let mut bytes = 0u64;
    let name = HSTRING::from(dir.as_os_str());
    unsafe { GetDiskFreeSpaceExW(&name, Some(&mut bytes), None, None) }.map_err(err)?;
    Ok(bytes)
}
#[cfg(not(windows))]
fn free_space(_: &Path) -> Result<u64, String> {
    Ok(u64::MAX)
}
fn check_space(available: u64, jpeg_size: u64) -> Result<(), String> {
    if available < jpeg_size.saturating_add(codec::EXTRA as u64) {
        return Err("磁盘空间不足".into());
    }
    Ok(())
}
fn snapshot_file(file: &mut File, max: usize, hash: &str) -> Result<Vec<u8>, String> {
    if file.metadata().map_err(err)?.len() > max as u64 {
        return Err("原件过大".into());
    }
    let mut bytes = Vec::with_capacity(file.metadata().map_err(err)?.len() as usize + 1);
    file.take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > max || blake3::hash(&bytes).to_hex().as_str() != hash {
        return Err("原件已变化，请重新配对".into());
    }
    Ok(bytes)
}
pub(super) struct Pending {
    hash: String,
    // Deny writes, renames and deletion until publication.
    _originals: [File; 2],
    _readback: File,
    // Drop the read-only handles before TempPath attempts to remove a cancelled file on Windows.
    temp: tempfile::TempPath,
}
fn valid_output_name(dest: &Path, output: &Path) -> bool {
    if output == dest {
        return true;
    }
    if output.parent() != dest.parent() {
        return false;
    }
    let stem = dest.file_stem().unwrap_or_default().to_string_lossy();
    let name = output.file_name().unwrap_or_default().to_string_lossy();
    name.strip_prefix(&format!("{stem} ("))
        .and_then(|n| n.strip_suffix(").JPG"))
        .and_then(|n| n.parse::<u32>().ok())
        .is_some_and(|n| (2..=10000).contains(&n))
}
impl Pending {
    pub(super) fn publish(self, dest: &Path) -> Result<(PathBuf, String), String> {
        let Pending {
            mut temp,
            hash,
            _originals,
            _readback,
        } = self;
        drop(_readback);
        for n in 1..=10000 {
            let mut path = dest.to_owned();
            if n > 1 {
                path.set_file_name(format!(
                    "{} ({n}).JPG",
                    dest.file_stem().unwrap_or_default().to_string_lossy()
                ));
            }
            engine::no_links(&path)?;
            if path.try_exists().map_err(err)? {
                // Handles a crash between publishing the JPEG and persisting its receipt.
                if digest(&path).is_ok_and(|s| s == hash) {
                    return Ok((path, hash));
                }
                continue;
            }
            match temp.persist_noclobber(&path) {
                Ok(()) => return Ok((path, hash)),
                Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                    temp = e.path;
                }
                Err(e) => return Err(err(e)),
            }
        }
        Err("无法分配副本名称".into())
    }
}
pub(super) fn process(
    pair: &Pair,
    lanes: impl FnOnce() -> usize,
    active: impl Fn() -> bool,
    encode: impl Fn(&[u8], &[u8]) -> Result<Vec<u8>, String>,
) -> Result<Pending, String> {
    pair.validate()?;
    let mut a = open(&pair.raw)?;
    let mut b = open(&pair.jpg)?;
    let dir = pair.destination.parent().ok_or("无效输出目录")?;
    check_space(free_space(&pair.root)?, b.metadata().map_err(err)?.len())?;
    check_metadata(&pair.raw, &pair.jpg)?;
    let raw = snapshot_file(&mut a, codec::RAW_LIMIT, &pair.raw_hash)?;
    let jpg = snapshot_file(&mut b, codec::JPG_LIMIT, &pair.jpg_hash)?;
    if verify::is_hdr(&jpg) {
        return Err("已有增益图".into());
    }
    if !active() {
        return Err("已取消".into());
    }
    let encoded = encode(&raw, &jpg)?;
    drop(raw);
    if !active() {
        return Err("已取消".into());
    }
    engine::no_links(dir)?;
    fs::create_dir_all(dir).map_err(err)?;
    engine::no_links(dir)?;
    let mut file = tempfile::Builder::new()
        .prefix(".alphadrop-hdr-")
        .tempfile_in(dir)
        .map_err(err)?;
    file.write_all(&encoded).map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    let temp = file.into_temp_path();
    let hash = blake3::hash(&encoded).to_hex().to_string();
    drop(encoded);
    let mut reader = open(&temp)?;
    let bytes = snapshot_file(&mut reader, codec::JPG_LIMIT + codec::EXTRA, &hash)
        .map_err(|_| "成片读回校验失败")?;
    if !active() {
        return Err("已取消".into());
    }
    verify::verify_parallel(&jpg, &bytes, lanes())?;
    Ok(Pending {
        temp,
        hash,
        _originals: [a, b],
        _readback: reader,
    })
}

#[derive(Serialize)]
pub(in crate::app) struct Status {
    processed: usize,
    paused: bool,
    jobs: Vec<Summary>,
    per_minute: Option<f64>,
    deferred: bool,
}
#[derive(Serialize)]
struct Summary {
    id: String,
    name: String,
    state: String,
    detail: String,
    output: Option<PathBuf>,
}
#[tauri::command]
pub(in crate::app) async fn hdr_status(app: AppHandle) -> Result<Status, String> {
    blocking(move || {
        let session = app.state::<Session>();
        let deferred = importing(&session);
        let mut q = acquire(&session, &app)?;
        if let Some(e) = &q.error {
            return Err(e.clone());
        }
        start(&app, &mut q);
        Ok(Status {
            paused: q.db.paused,
            deferred,
            processed: q.meter.processed,
            per_minute: q.meter.rate,
            jobs: q
                .db
                .jobs
                .iter()
                .map(|j| Summary {
                    id: j.id.clone(),
                    name: j
                        .pair
                        .jpg
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    state: j.state.clone(),
                    detail: j.detail.clone(),
                    output: j.output.clone(),
                })
                .collect(),
        })
    })
    .await
}
#[tauri::command]
pub(in crate::app) async fn hdr_control(
    app: AppHandle,
    action: String,
    id: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        let session = app.state::<Session>();
        let mut q = acquire(&session, &app)?;
        q.update(|db| db.control(&action, id.as_deref()))?;
        start(&app, &mut q);
        Ok(())
    })
    .await
}
fn output(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let jobs = snapshot(app)?;
    let job = jobs.iter().find(|j| j.id == id).ok_or("找不到成片")?;
    authorised(app, &job.pair)?;
    Ok(job.receipt()?.to_owned())
}
#[tauri::command]
pub(in crate::app) async fn hdr_reveal(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        let p = output(&app, &id)?;
        #[cfg(windows)]
        {
            actions::platform::reveal(&p)
        }
        #[cfg(not(windows))]
        {
            open_folder(p.parent().ok_or("目录无效")?.into())
        }
    })
    .await
}
#[tauri::command]
pub(in crate::app) async fn hdr_original(
    app: AppHandle,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let p = output(&app, &id)?;
        media::original(&p).map(tauri::ipc::Response::new)
    })
    .await
}
#[derive(Serialize)]
pub(in crate::app) struct Images {
    base: String,
    gain: String,
}
#[tauri::command]
pub(in crate::app) async fn hdr_preview(app: AppHandle, id: String) -> Result<Images, String> {
    blocking(move || {
        let p = output(&app, &id)?;
        let mut bytes = Vec::new();
        open(&p)?
            .take((codec::JPG_LIMIT + codec::EXTRA) as u64)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        let url = |b: &[u8]| format!("data:image/jpeg;base64,{}", STANDARD.encode(b));
        Ok(Images {
            base: url(&media::preview(&p)?),
            gain: url(verify::gain(&bytes)?),
        })
    })
    .await
}

#[cfg(test)]
mod queue_tests {
    use super::*;
    fn pair(root: &Path) -> Pair {
        Pair {
            root: root.into(),
            raw: root.join("A.ARW"),
            jpg: root.join("A.JPG"),
            destination: root.join("UHDR/A.JPG"),
            raw_hash: "a".into(),
            jpg_hash: "b".into(),
            cross: false,
            library: true,
            picked_folder: false,
            location: Location::default(),
            strength: Strength::default(),
        }
    }
    fn pending(root: &Path, bytes: &[u8]) -> Pending {
        let mut tmp = tempfile::NamedTempFile::new_in(root.join("UHDR")).unwrap();
        tmp.write_all(bytes).unwrap();
        let temp = tmp.into_temp_path();
        let handle = open(&temp).unwrap();
        let original = root.join("test-original.bin");
        fs::write(&original, b"fixture").unwrap();
        let original = open(&original).unwrap();
        Pending {
            temp,
            hash: blake3::hash(bytes).to_hex().to_string(),
            _originals: [original.try_clone().unwrap(), original],
            _readback: handle,
        }
    }
    #[test]
    fn beside_destination_and_receipt_are_scoped_and_old_pairs_keep_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let old = pair(root);
        let json = serde_json::to_value(&old).unwrap();
        assert!(json.get("location").is_none());
        assert!(json.get("strength").is_none());
        let old_read: Pair = serde_json::from_value(json).unwrap();
        assert_eq!(old.key(), old_read.key());

        let mut beside = old.clone();
        beside.location = Location::Beside;
        beside.destination = beside_destination(&beside.jpg).unwrap();
        assert!(beside.validate().is_ok());
        assert_ne!(old.key(), beside.key());
        assert!(valid_output_name(
            &beside.destination,
            &root.join("A_HDR (2).JPG")
        ));
        assert!(!valid_output_name(&beside.destination, &beside.jpg));
        assert!(!valid_output_name(
            &beside.destination,
            &root.join("A_HDR (1).JPG")
        ));
        let mut strong = beside.clone();
        strong.strength = Strength::Strong;
        assert_ne!(beside.key(), strong.key());
        beside.destination = beside.jpg.clone();
        assert!(beside.validate().is_err());
    }
    #[test]
    fn beside_conflict_preserves_original_and_existing_copy() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("UHDR")).unwrap();
        let p = pair(root);
        let dest = beside_destination(&p.jpg).unwrap();
        fs::write(&dest, b"historical").unwrap();
        fs::write(&p.jpg, b"original").unwrap();
        let (out, hash) = pending(root, b"new").publish(&dest).unwrap();
        assert_eq!(out, root.join("A_HDR (2).JPG"));
        assert_eq!(digest(&out).unwrap(), hash);
        assert_eq!(fs::read(dest).unwrap(), b"historical");
        assert_eq!(fs::read(&p.jpg).unwrap(), b"original");
    }
    #[test]
    fn cancelled_pending_drops_only_its_own_temp() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        let dir = root.join("UHDR");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("prior.JPG"), "original").unwrap();
        let job = pending(root, b"new");
        let scratch = job.temp.to_path_buf();
        drop(job);
        assert!(!scratch.exists());
        assert_eq!(fs::read(dir.join("prior.JPG")).unwrap(), b"original");
    }
    #[test]
    fn stale_snapshot_bad_paths_and_space_fail_closed() {
        let d = tempfile::tempdir().unwrap();
        let mut p = pair(d.path());
        fs::write(&p.raw, b"changed").unwrap();
        assert!(snapshot_file(&mut open(&p.raw).unwrap(), 100, &p.raw_hash).is_err());
        assert!(check_space(100, 50).is_err());
        assert!(check_space(u64::MAX, 50).is_ok());
        p.destination = d.path().join("UHDR/../A.JPG");
        assert!(p.validate().is_err());
        p.destination = d.path().join("A.JPG");
        assert!(p.validate().is_err());
        p.destination = d.path().join("UHDR/A.JPG");
        p.jpg = d.path().join("UOR/A.JPG");
        assert!(p.validate().is_err());
    }
    #[test]
    fn budgets_respect_cpu_memory_and_legacy_settings() {
        let legacy: HdrPreferences =
            serde_json::from_str(r#"{"auto":true,"location":"beside","strength":"soft"}"#).unwrap();
        assert_eq!(legacy.performance, Performance::Balanced);
        assert_eq!(budget(Performance::Eco, 20, 8192).photos, 1);
        assert_eq!(budget(Performance::Balanced, 20, 8192).photos, 3);
        assert_eq!(budget(Performance::Full, 20, 8192).photos, 4);
        assert_eq!(budget(Performance::Full, 20, 4100).photos, 2);
        assert_eq!(budget(Performance::Full, 20, 0).photos, 1);
        for cpus in 1..=32 {
            for mode in [Performance::Eco, Performance::Balanced, Performance::Full] {
                let b = budget(mode, cpus, 16384);
                assert!((1..=cpus).contains(&b.threads));
                assert!((1..=b.threads).contains(&b.photos));
            }
        }
    }

    #[test]
    fn cancelled_worker_cannot_publish_or_claim_its_retry() {
        let mut db = Database::default();
        let mut busy = HashSet::new();
        for id in ["a", "b", "c"] {
            db.jobs.push(Record {
                id: id.into(),
                version: VERSION.into(),
                pair: pair(Path::new("fixture")),
                state: "waiting".into(),
                detail: String::new(),
                output: None,
                checksum: String::new(),
            });
        }
        busy.insert(db.next(&busy).unwrap().id);
        busy.insert(db.next(&busy).unwrap().id);
        db.control("cancel", Some("a")).unwrap();
        db.control("retry", Some("a")).unwrap();
        assert_eq!(db.next(&busy).unwrap().id, "c");
        assert!(db.next(&busy).is_none());
        assert_eq!(db.jobs[0].state, "waiting");
        busy.remove("a");
        assert_eq!(db.next(&busy).unwrap().id, "a");
        db.recover();
        assert!(db.jobs.iter().all(|j| j.state == "waiting"));
    }

    #[test]
    fn paused_queue_reloads_and_retries_only_requested_failures() {
        let d = tempfile::tempdir().unwrap();
        let db_file = d.path().join("queue.json");
        let mut db = Database::default();
        for n in 0..100 {
            db.jobs.push(Record {
                id: n.to_string(),
                version: VERSION.into(),
                pair: pair(d.path()),
                state: "waiting".into(),
                detail: String::new(),
                output: None,
                checksum: String::new(),
            });
        }
        db.jobs[0].state = "done".into();
        db.jobs[1].state = "failed".into();
        assert_eq!(db.next(&HashSet::new()).unwrap().id, "2");
        db.control("pause", None).unwrap();
        write_json(&db_file, &db).unwrap();
        let mut db: Database = serde_json::from_slice(&fs::read(db_file).unwrap()).unwrap();
        db.recover();
        assert!(db.next(&HashSet::new()).is_none());
        db.control("resume", None).unwrap();
        assert_eq!(db.next(&HashSet::new()).unwrap().id, "2");
        db.control("cancel", None).unwrap();
        assert_eq!(
            db.jobs.iter().filter(|j| j.state == "cancelled").count(),
            98
        );
        db.control("retry", None).unwrap();
        assert_eq!(db.next(&HashSet::new()).unwrap().id, "1");
        assert_eq!(db.jobs[0].state, "done");
        assert_eq!(db.jobs[2].state, "cancelled");
        db.control("retry", Some("2")).unwrap();
        assert_eq!(db.next(&HashSet::new()).unwrap().id, "2");
    }
}

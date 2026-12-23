use crate::{device, engine, media, model::*};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager};
mod actions;
mod catalog;
mod export;
mod hdr;
mod studio;
mod video;
#[cfg(windows)]
pub(crate) mod mpv;

#[derive(Clone, Serialize, Deserialize)]
struct HdrPreferences {
    auto: bool,
    location: String,
    strength: String,
    #[serde(default)]
    performance: hdr::queue::Performance,
}

#[derive(Clone, Serialize, Deserialize)]
struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hdr: Option<HdrPreferences>,
    profiles: Vec<Profile>,
    active: String,
    theme: String,
    // Only a missing configuration triggers setup. Never restore this flag from disk.
    #[serde(skip_deserializing, skip_serializing_if = "std::ops::Not::not")]
    first_run: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            hdr: None,
            profiles: vec![Profile {
                id: "default".into(),
                name: "我的照片".into(),
                root: PathBuf::new(),
                template: "{YYYY}/{YYYY}-{MM}-{DD}".into(),
                split: false,
                xml: false,
                proxy: false,
                mtime: true,
                clear_index: false,
            }],
            active: "default".into(),
            theme: "system".into(),
            first_run: true,
        }
    }
}

#[test]
fn onboarding_is_not_replayed_from_saved_settings() {
    let defaults = Settings::default();
    assert!(defaults.first_run);
    let restored: Settings =
        serde_json::from_value(serde_json::to_value(defaults).unwrap()).unwrap();
    assert!(!restored.first_run);
    assert!(serde_json::to_value(&restored)
        .unwrap()
        .get("first_run")
        .is_none());
    assert!(restored.profiles[0].root.as_os_str().is_empty());
}

#[derive(Clone, Serialize, Deserialize)]
struct Run {
    at: String,
    status: String,
    root: PathBuf,
    outcome: Outcome,
    error: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    next: Option<Preview>,
}
#[derive(Clone)]
struct Plan {
    token: String,
    cards: Vec<Card>,
    profile: Profile,
    items: Vec<Item>,
    thumbnails: HashMap<usize, Vec<PathBuf>>,
    last_written: HashSet<PathBuf>,
    retained: HashSet<PathBuf>,
}
static THUMB_WORKERS: std::sync::LazyLock<tokio::sync::Semaphore> = std::sync::LazyLock::new(|| {
    let threads = std::thread::available_parallelism().map_or(6, |n| n.get());
    tokio::sync::Semaphore::new((threads / 3).clamp(2, 5))
});
#[derive(Clone, Serialize)]
struct Preview {
    token: String,
    items: Vec<Item>,
}
#[derive(Default)]
struct Session {
    previews: crate::thumb_cache::PreviewCache,
    hdr: Mutex<hdr::Queue>,
    hdr_cache: Mutex<HashMap<String, bool>>,
    hdr_ticket: Mutex<Vec<hdr::Ticket>>,
    undo: Arc<Mutex<Option<actions::undo::Receipt>>>,
    removal: Mutex<Option<actions::removal::Pending>>,
    batch_removal: Mutex<Option<actions::removal::Batch>>,
    recycle: Mutex<Option<actions::RecycleConfirmation>>,
    viewer: Mutex<Option<studio::Selection>>,
    video: Mutex<Option<video::Ticket>>,
    edits: Mutex<()>,
    local_only: bool,
    cards: Mutex<HashMap<String, Card>>,
    plan: Mutex<Option<Arc<Plan>>>,
    library: Mutex<Option<(String, Vec<PathBuf>, bool)>>,
    viewer_catalog: Mutex<Option<(String, Vec<PathBuf>, bool)>>,
    library_request: AtomicU64,
    index: Mutex<HashMap<PathBuf, catalog::Index>>,
    task: Mutex<Option<Arc<AtomicBool>>>,
    seq: AtomicU64,
}
struct Job(AppHandle, Arc<AtomicBool>);
impl Job {
    fn start(app: &AppHandle) -> Result<Self, String> {
        let session = app.state::<Session>();
        let mut task = session.task.lock().map_err(err)?;
        if task.is_some() {
            return Err("上一项任务仍在进行".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        *task = Some(flag.clone());
        Ok(Self(app.clone(), flag))
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut task) = self.0.state::<Session>().task.lock() {
            *task = None;
        }
    }
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}
fn data(app: &AppHandle) -> Result<PathBuf, String> {
    if app.state::<Session>().local_only {
        if let Some(root) = std::env::var_os("ALPHADROP_LOCAL_DATA") {
            let root = PathBuf::from(root);
            if root.is_absolute() {
                return Ok(root);
            }
        }
        return app
            .path()
            .app_data_dir()
            .map(|p| p.join("local-only"))
            .map_err(err);
    }
    app.path().app_data_dir().map_err(err)
}
fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path.parent().ok_or("无效的设置目录")?;
    fs::create_dir_all(parent).map_err(err)?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    serde_json::to_writer_pretty(&mut file, value).map_err(err)?;
    file.flush().map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    file.persist(path).map_err(err)?;
    Ok(())
}
#[tauri::command]
fn get_settings(app: AppHandle) -> Result<Settings, String> {
    match fs::read(data(&app)?.join("profiles.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(err),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let mut settings = Settings::default();
            if let Ok(pictures) = app.path().picture_dir() {
                settings.profiles[0].root = pictures.join("AlphaDrop");
            }
            Ok(settings)
        }
        Err(e) => Err(err(e)),
    }
}
#[tauri::command]
fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let mut ids = HashSet::new();
    if settings.profiles.is_empty()
        || !settings.profiles.iter().any(|p| p.id == settings.active)
        || settings.profiles.iter().any(|p| {
            p.id.is_empty()
                || !ids.insert(&p.id)
                || p.name.trim().is_empty()
                || !p.root.is_absolute()
                || p.template.trim().is_empty()
        })
    {
        return Err("请检查预设名称、目标绝对路径及日期模板".into());
    }
    let file = data(&app)?.join("profiles.json");
    if !file.try_exists().map_err(err)? {
        for profile in &settings.profiles {
            let root = &profile.root;
            if root.parent().is_none() {
                return Err("请选择盘符下的文件夹".into());
            }
            engine::no_links(root)?;
            if !root
                .ancestors()
                .find(|p| p.exists())
                .is_some_and(|p| p.is_dir())
            {
                return Err("保存位置不可用，请选择其他文件夹".into());
            }
        }
    }
    write_json(&file, &settings)
}
#[tauri::command]
async fn volumes(app: AppHandle) -> Result<Vec<Card>, String> {
    blocking(move || {
        let session = app.state::<Session>();
        let result = if session.local_only {
            std::env::args_os()
                .skip(1)
                .filter(|arg| arg != "--local-only")
                .map(|arg| device::local(PathBuf::from(arg)))
                .collect::<Result<Vec<_>, _>>()?
        } else {
            device::volumes()?
        };
        let mut known = session.cards.lock().map_err(err)?;
        known.retain(|key, _| key.starts_with("local:"));
        for c in &result {
            known.insert(c.id.clone(), c.clone());
        }
        Ok(result)
    })
    .await
}
#[tauri::command]
async fn local_card(app: AppHandle, root: PathBuf) -> Result<Card, String> {
    blocking(move || {
        let card = device::local(root)?;
        app.state::<Session>()
            .cards
            .lock()
            .map_err(err)?
            .insert(card.id.clone(), card.clone());
        Ok(card)
    })
    .await
}
#[tauri::command]
async fn make_plan(
    app: AppHandle,
    cards: Vec<Card>,
    profile: Profile,
    note: Option<String>,
) -> Result<Preview, String> {
    let job = Job::start(&app)?;
    blocking(move || {
        let session = app.state::<Session>();
        *session.plan.lock().map_err(err)? = None;
        let cards = {
            let known = session.cards.lock().map_err(err)?;
            let mut ids = HashSet::new();
            cards
                .into_iter()
                .map(|c| {
                    if !ids.insert(c.id.clone()) {
                        return Err("同一来源重复选择".to_string());
                    }
                    known
                        .get(&c.id)
                        .cloned()
                        .ok_or_else(|| "来源已断开，请刷新".to_string())
                })
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut media_files = Vec::new();
        for (index, card) in cards.iter().enumerate() {
            let _ = app.emit(
                "progress",
                Progress {
                    phase: "scan".into(),
                    path: card.label.clone(),
                    done: index as u64,
                    total: cards.len() as u64,
                    file_done: 0,
                    file_total: 0,
                    speed: 0.,
                },
            );
            media_files.extend(media::scan_with_progress(
                card,
                &profile,
                &job.1,
                |done, total| {
                    let _ = app.emit(
                        "progress",
                        Progress {
                            phase: "scan".into(),
                            path: card.label.clone(),
                            done: index as u64,
                            total: cards.len() as u64,
                            file_done: done,
                            file_total: total,
                            speed: 0.,
                        },
                    );
                },
            )?);
        }
        let _ = app.emit(
            "progress",
            Progress {
                phase: "scan".into(),
                path: String::new(),
                done: cards.len() as u64,
                total: cards.len() as u64,
                file_done: media_files.len() as u64,
                file_total: media_files.len() as u64,
                speed: 0.,
            },
        );
        let items = engine::plan_with_note(
            &cards,
            media_files,
            &profile,
            &job.1,
            note.as_deref().unwrap_or_default(),
        )?;
        if job.1.load(Ordering::Relaxed) {
            return Err("扫描已取消".into());
        }
        publish_plan(
            &session,
            cards,
            profile,
            items,
            HashSet::new(),
            HashSet::new(),
        )
    })
    .await
}

fn publish_plan(
    session: &Session,
    cards: Vec<Card>,
    profile: Profile,
    items: Vec<Item>,
    last_written: HashSet<PathBuf>,
    retained: HashSet<PathBuf>,
) -> Result<Preview, String> {
    let token = session.seq.fetch_add(1, Ordering::Relaxed).to_string();
    let result = Preview {
        token: token.clone(),
        items: items.clone(),
    };
    let mut thumbnails: HashMap<usize, Vec<PathBuf>> = HashMap::new();
    for kind in ["jpg", "heif", "raw", "video", "proxy"] {
        for i in &items {
            if let Some(m) = i.sources.first().filter(|m| m.kind == kind) {
                thumbnails.entry(i.group).or_default().push(m.path.clone());
            }
        }
    }
    *session.plan.lock().map_err(err)? = Some(Arc::new(Plan {
        token,
        cards,
        profile,
        items,
        thumbnails,
        last_written,
        retained,
    }));
    Ok(result)
}
fn lookup(app: &AppHandle, token: &str) -> Result<Arc<Plan>, String> {
    app.state::<Session>()
        .plan
        .lock()
        .map_err(err)?
        .as_ref()
        .filter(|p| p.token == token)
        .cloned()
        .ok_or_else(|| "预览已过期，请重新扫描".into())
}
#[tauri::command]
async fn thumbnail(app: AppHandle, token: String, group: usize) -> Result<String, String> {
    let _permit = THUMB_WORKERS.acquire().await.map_err(err)?;
    read_photo(app, token, group, false).await
}

#[tauri::command]
async fn preview(app: AppHandle, token: String, group: usize) -> Result<String, String> {
    // One current frame and one adjacent frame can decode together.
    static LARGE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = LARGE.acquire().await.map_err(err)?;
    read_photo(app, token, group, true).await
}

async fn read_photo(
    app: AppHandle,
    token: String,
    group: usize,
    large: bool,
) -> Result<String, String> {
    let paths = photo_paths(&app, &token, group)?;
    let cache = data(&app)?.join("thumbnail-cache");
    blocking(move || {
        let mut failure = String::from("无可用内嵌预览");
        for path in paths {
            engine::no_links(&path)?;
            let image = if large {
                app.state::<Session>().previews.get(&path, media::preview)
            } else {
                crate::thumb_cache::thumbnail(&cache, &path)
            };
            match image {
                Ok(bytes) => return Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))),
                Err(e) if e.contains("HEIF_") => failure = e,
                Err(_) => {}
            }
        }
        Err(failure)
    })
    .await
}

fn photo_paths(app: &AppHandle, token: &str, group: usize) -> Result<Vec<PathBuf>, String> {
    Ok(if token.starts_with("library-") {
        let session = app.state::<Session>();
        let library = session.library.lock().map_err(err)?;
        let viewer_catalog = session.viewer_catalog.lock().map_err(err)?;
        let path = library
            .as_ref()
            .filter(|(k, _, _)| k == token)
            .or_else(|| viewer_catalog.as_ref().filter(|(key, _, _)| key == token))
            .and_then(|(_, files, _)| files.get(group))
            .ok_or("图库已更新，请刷新")?;
        vec![path.clone()]
    } else {
        lookup(app, token)?
            .thumbnails
            .get(&group)
            .cloned()
            .unwrap_or_default()
    })
}

#[derive(Serialize)]
struct LibraryFile {
    path: PathBuf,
    video: bool,
    #[serde(flatten)]
    edits: studio::Edits,
    readonly: bool,
    id: usize,
    name: String,
    folder: String,
    size: u64,
}
#[derive(Serialize)]
struct Library {
    token: String,
    files: Vec<LibraryFile>,
}

#[tauri::command]
async fn library(
    app: AppHandle,
    profile_id: String,
    refresh: Option<bool>,
) -> Result<Library, String> {
    let request = app
        .state::<Session>()
        .library_request
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    blocking(move || {
        let session = app.state::<Session>();
        let profile = get_settings(app.clone())?
            .profiles
            .into_iter()
            .find(|p| p.id == profile_id)
            .ok_or("找不到图库预设")?;
        let root = profile.root;
        if !root.is_absolute() || root.parent().is_none() {
            return Err("请在设置中选择图库文件夹".into());
        }
        engine::no_links(&root)?;
        let mut index = if refresh.unwrap_or(false) {
            catalog::Index::default()
        } else {
            session
                .index
                .lock()
                .map_err(err)?
                .remove(&root)
                .unwrap_or_default()
        };
        let entries = index.list(&root, || {
            request != session.library_request.load(Ordering::SeqCst)
        })?;
        {
            let mut cache = session.index.lock().map_err(err)?;
            if cache.len() >= 4 {
                cache.clear();
            }
            cache.insert(root.clone(), index);
        }
        let mut paths = Vec::with_capacity(entries.len());
        let _guard = session.edits.lock().map_err(err)?;
        let edits = studio::read_edits(&app)?;
        let mut files = Vec::with_capacity(entries.len());
        for (id, (path, metadata)) in entries.into_iter().enumerate() {
            let relative = path.strip_prefix(&root).map_err(err)?;
            files.push(LibraryFile {
                path: path.clone(),
                video: media::is_video(&path),
                edits: edits
                    .get(&studio::edit_key(&path, &metadata))
                    .cloned()
                    .unwrap_or_default(),
                readonly: metadata.permissions().readonly(),
                id,
                name: relative
                    .file_name()
                    .ok_or("无效照片名")?
                    .to_string_lossy()
                    .into_owned(),
                folder: relative
                    .parent()
                    .unwrap_or(Path::new(""))
                    .to_string_lossy()
                    .into_owned(),
                size: metadata.len(),
            });
            paths.push(path);
        }
        let token = format!("library-{request}");
        let mut current = session.library.lock().map_err(err)?;
        if request != session.library_request.load(Ordering::SeqCst) {
            return Err("图库已切换".into());
        }
        // Keep the viewer's specific listing available across a refresh, so
        // an outstanding tag can still be saved against its original file stamp.
        if current.as_ref().is_some_and(|(key, _, _)| {
            session
                .viewer
                .lock()
                .ok()
                .is_some_and(|v| v.as_ref().is_some_and(|s| s.token == *key))
        }) {
            *session.viewer_catalog.lock().map_err(err)? = current.take();
        }
        *current = Some((token.clone(), paths, profile.split));
        Ok(Library { token, files })
    })
    .await
}
#[tauri::command]
fn cancel(app: AppHandle) -> Result<(), String> {
    if let Some(task) = app.state::<Session>().task.lock().map_err(err)?.as_ref() {
        task.store(true, Ordering::Relaxed);
    }
    Ok(())
}
// A selection can only narrow the current plan. Never interpret an empty
// selection or a stale ID as "all", particularly when cleanup was requested.
fn selected_groups(
    items: &[Item],
    dates: &HashSet<String>,
    requested: Option<Vec<usize>>,
) -> Result<Option<HashSet<usize>>, String> {
    let Some(ids) = requested else { return Ok(None) };
    let available: HashSet<_> = items.iter()
        .filter(|item| dates.contains(&item.date))
        .map(|item| item.group)
        .collect();
    let unique: HashSet<_> = ids.iter().copied().collect();
    if ids.is_empty() || unique.len() != ids.len() || !unique.is_subset(&available) {
        return Err("所选照片已变化，请重新选择".into());
    }
    Ok(Some(unique))
}

#[tauri::command]
async fn run_import(
    app: AppHandle,
    token: String,
    dates: Vec<String>,
    clean: Vec<String>,
    clean_existing: bool,
    last_only: Option<bool>,
    only_paths: Option<Vec<PathBuf>>,
    group_ids: Option<Vec<usize>>,
    hdr_ticket: Option<String>,
    hdr_cross: Option<bool>,
) -> Result<Run, String> {
    let job = Job::start(&app)?;
    let plan = lookup(&app, &token)?;
    blocking(move || {
        let last_only = last_only.unwrap_or(false);
        if last_only && (clean.is_empty() || !clean_existing) {
            return Err("请选择需要删除副本的卡".into());
        }
        let selected: HashSet<_> = dates.iter().cloned().collect();
        let groups = selected_groups(&plan.items, &selected, group_ids)?;
        let items: Vec<_> = plan
            .items
            .iter()
            .filter(|i| selected.contains(&i.date))
            .filter(|i| groups.as_ref().is_none_or(|ids| ids.contains(&i.group)))
            .filter(|i| {
                !last_only
                    || (i.action == "exists"
                        && plan.last_written.contains(&i.target)
                        && i.sources.iter().any(|m| clean.contains(&m.card)))
            })
            .cloned()
            .collect();
        let hdr_allowed = !last_only && only_paths.is_none();
        let items = match only_paths {
            Some(paths) if clean_existing && !last_only => {
                if paths.iter().any(|p| !plan.retained.contains(p)) {
                    return Err("只能补删上次保留的只读文件".into());
                }
                exact_cleanup(items, &clean, paths)?
            }
            Some(_) => return Err("单独补删需要已归档的文件".into()),
            None => items,
        };
        if items.is_empty() {
            return Err("请选择要导入的日期".into());
        }
        if clean
            .iter()
            .any(|id| !plan.cards.iter().any(|c| c.id == *id))
        {
            return Err("清理卡不在本次计划中".into());
        }
        *app.state::<Session>().plan.lock().map_err(err)? = None;
        let now = Local::now();
        let archive = data(&app)?.join("history").join(format!(
            "{}-{}-{}.json",
            now.format("%Y%m%d-%H%M%S-%9f"),
            std::process::id(),
            plan.token
        ));
        let mut run = Run {
            at: now.to_rfc3339(),
            status: "running".into(),
            root: plan.profile.root.clone(),
            outcome: Outcome::default(),
            error: None,
            next: None,
        };
        write_json(&archive, &run)?;
        let mut profile = plan.profile.clone();
        if groups.is_some() || last_only || items.iter().all(|item| item.action == "exists") {
            profile.clear_index = false;
        }
        let res = engine::execute_verified(
            &plan.cards,
            &items,
            &profile,
            &clean,
            clean_existing,
            &job.1,
            |p| {
                let _ = app.emit("progress", p);
            },
            &mut run.outcome,
        );
        run.status = match &res {
            Ok(_) => "completed".into(),
            Err(e) => {
                run.error = Some(e.clone());
                if job.1.load(Ordering::Relaxed) {
                    "cancelled".into()
                } else {
                    "failed".into()
                }
            }
        };
        if let Err(e) = write_json(&archive, &run) {
            run.outcome.warnings.push(format!("历史记录未能更新：{e}"));
        }
        if !run.outcome.written.is_empty() {
            if let Ok(mut cache) = app.state::<Session>().index.lock() {
                cache.remove(&plan.profile.root);
            }
        }
        if let Ok(hashes) = res {
            // Only after original verification, cleanup and history persistence. HDR
            // never participates in the deletion decision or changes Run.status.
            if let Some(id) = hdr_ticket.as_deref().filter(|_| hdr_allowed) {
                if let Err(e) = hdr::after_import(
                    &app, id, &token, &dates, &items, &hashes, hdr_cross.unwrap_or(false),
                ) {
                    run.outcome.warnings.push(format!("Ultra HDR 未排队：{e}"));
                }
            }
            let remaining = remaining_items(&plan.items, &items, hashes, &run.outcome);
            run.next = Some(publish_plan(
                &app.state::<Session>(),
                plan.cards.clone(),
                plan.profile.clone(),
                remaining,
                run.outcome.written.iter().cloned().collect(),
                run.outcome.protected.iter().cloned().collect(),
            )?);
        }
        Ok(run)
    })
    .await
}

// A targeted retry may only shrink an existing, verified cleanup plan.
// Match both card and exact path and keep the original per-source file stamps.
fn exact_cleanup(
    items: Vec<Item>,
    clean: &[String],
    paths: Vec<PathBuf>,
) -> Result<Vec<Item>, String> {
    let count = paths.len();
    let mut requested: HashSet<_> = paths.into_iter().collect();
    if count == 0 || requested.len() != count || clean.is_empty() {
        return Err("请选择要补删的文件".into());
    }
    let mut selected = Vec::new();
    for mut item in items {
        if item.action != "exists" || item.sources.len() != item.stamps.len() {
            continue;
        }
        let (sources, stamps): (Vec<_>, Vec<_>) = item
            .sources
            .into_iter()
            .zip(item.stamps)
            .filter(|(m, _)| clean.contains(&m.card) && !m.readonly && requested.remove(&m.path))
            .unzip();
        if !sources.is_empty() {
            item.sources = sources;
            item.stamps = stamps;
            selected.push(item);
        }
    }
    if !requested.is_empty() {
        return Err("补删范围已变化，请重新选择".into());
    }
    Ok(selected)
}

fn remaining_items(
    all: &[Item],
    processed: &[Item],
    hashes: Vec<String>,
    outcome: &Outcome,
) -> Vec<Item> {
    let mut verified: HashMap<_, _> = processed.iter().map(|i| &i.target).zip(hashes).collect();
    let removed: HashSet<_> = outcome.deleted.iter().collect();
    let protected: HashSet<_> = outcome.protected.iter().collect();
    let mut remaining = Vec::new();
    for mut item in all.iter().cloned() {
        if let Some(hash) = verified.remove(&item.target) {
            item.expected = Some(hash);
            item.action = "exists".into();
            let retained = item
                .sources
                .into_iter()
                .zip(item.stamps)
                .filter(|(source, _)| !removed.contains(&source.path));
            (item.sources, item.stamps) = retained.unzip();
            for source in &mut item.sources {
                source.readonly |= protected.contains(&source.path);
            }
        }
        if !item.sources.is_empty() {
            remaining.push(item);
        }
    }
    remaining
}

#[test]
fn selected_import_keeps_pairs_and_leaves_unselected_sources_untouched() {
    let temp = tempfile::tempdir().unwrap();
    let mut profile = Settings::default().profiles.remove(0);
    profile.root = temp.path().join("library");
    let cancel = AtomicBool::new(false);
    let root = temp.path().join("card");
    let dcim = root.join("DCIM/100MSDCF");
    fs::create_dir_all(&dcim).unwrap();
    for name in ["DSC00001.JPG", "DSC00001.ARW", "DSC00002.JPG"] {
        fs::write(dcim.join(name), name.as_bytes()).unwrap();
    }
    let cards = [device::local(root).unwrap()];
    let media = media::scan(&cards[0], &profile, &cancel).unwrap();
    let items = engine::plan(&cards, media, &profile, &cancel).unwrap();
    let group = items.iter().find(|i| i.sources[0].path.ends_with("DSC00001.JPG")).unwrap().group;
    let dates = items.iter().map(|i| i.date.clone()).collect();
    for bad in [vec![], vec![group, group], vec![usize::MAX]] {
        assert!(selected_groups(&items, &dates, Some(bad)).is_err());
    }
    assert!(selected_groups(&items, &HashSet::new(), Some(vec![group])).is_err());
    assert!(selected_groups(&items, &dates, None).unwrap().is_none());
    let ids = selected_groups(&items, &dates, Some(vec![group])).unwrap().unwrap();
    let chosen: Vec<_> = items.iter().filter(|i| ids.contains(&i.group)).cloned().collect();
    assert_eq!(chosen.len(), 2);
    let mut out = Outcome::default();
    let hashes = engine::execute_verified(&cards, &chosen, &profile, &[cards[0].id.clone()],
        true, &cancel, |_| {}, &mut out).unwrap();
    assert_eq!(out.written.len(), 2);
    assert_eq!(out.deleted.len(), 2);
    let next = remaining_items(&items, &chosen, hashes, &out);
    assert_eq!(next.len(), 1);
    assert!(!next[0].target.exists());
    assert_eq!(fs::read(dcim.join("DSC00002.JPG")).unwrap(), b"DSC00002.JPG");
}

#[test]
fn exact_retry_preserves_other_sources_and_stamps() {
    let temp = tempfile::tempdir().unwrap();
    let mut profile = Settings::default().profiles.remove(0);
    profile.root = temp.path().join("library");
    let mut cards = Vec::new();
    let cancel = AtomicBool::new(false);
    let mut media = Vec::new();
    for name in ["A", "B"] {
        let root = temp.path().join(name);
        fs::create_dir_all(root.join("DCIM")).unwrap();
        for f in ["keep.JPG", "retry.ARW"] {
            fs::write(root.join("DCIM").join(f), f.as_bytes()).unwrap();
        }
        let c = device::local(root).unwrap();
        media.extend(media::scan(&c, &profile, &cancel).unwrap());
        cards.push(c);
    }
    let items = engine::plan(&cards, media, &profile, &cancel).unwrap();
    let clean = [cards[0].id.clone()];
    let retry = cards[0].root.join("DCIM/retry.ARW");
    assert!(exact_cleanup(items.clone(), &clean, vec![retry.clone()]).is_err());
    let mut out = Outcome::default();
    let hashes = engine::execute_verified(
        &cards,
        &items,
        &profile,
        &[],
        false,
        &cancel,
        |_| {},
        &mut out,
    )
    .unwrap();
    let next = remaining_items(&items, &items, hashes, &out);
    for invalid in [
        vec![],
        vec![retry.clone(), retry.clone()],
        vec![cards[1].root.join("DCIM/retry.ARW")],
        vec![retry.clone(), temp.path().join("extra")],
    ] {
        assert!(exact_cleanup(next.clone(), &clean, invalid).is_err());
    }
    let exact = exact_cleanup(next.clone(), &clean, vec![retry.clone()]).unwrap();
    let mut cleanup = Outcome::default();
    let hashes = engine::execute_verified(
        &cards,
        &exact,
        &profile,
        &clean,
        true,
        &cancel,
        |_| {},
        &mut cleanup,
    )
    .unwrap();
    assert_eq!(cleanup.deleted, [retry.clone()]);
    assert!(!retry.exists());
    assert_eq!(
        remaining_items(&next, &exact, hashes, &cleanup)
            .iter()
            .map(|i| i.sources.len())
            .sum::<usize>(),
        3
    );
    assert!(cards[0].root.join("DCIM/keep.JPG").exists());
    assert!(cards[1].root.join("DCIM/retry.ARW").exists());
    assert!(cards[1].root.join("DCIM/keep.JPG").exists());
}

#[test]
fn cached_import_rechecks_target_and_keeps_unselected_items_new() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("card");
    fs::create_dir_all(root.join("DCIM")).unwrap();
    for name in ["A.JPG", "B.JPG"] {
        fs::write(root.join("DCIM").join(name), b"original").unwrap();
    }
    let card = device::local(root).unwrap();
    let mut profile = Settings::default().profiles.remove(0);
    profile.root = temp.path().join("archive");
    let cancel = AtomicBool::new(false);
    let media = media::scan(&card, &profile, &cancel).unwrap();
    let cards = [card];
    let items = engine::plan(&cards, media, &profile, &cancel).unwrap();
    let mut outcome = Outcome::default();
    let hashes = engine::execute_verified(
        &cards,
        &items[..1],
        &profile,
        &[],
        false,
        &cancel,
        |_| {},
        &mut outcome,
    )
    .unwrap();
    let next = remaining_items(&items, &items[..1], hashes, &outcome);
    assert_eq!(next[0].action, "exists");
    assert_eq!(next[1].action, "new");
    assert_eq!(
        next[0].expected.as_deref(),
        Some(blake3::hash(b"original").to_hex().as_str())
    );
    fs::write(&next[0].target, b"modified").unwrap();
    let mut cleanup = Outcome::default();
    let error = engine::execute(
        &cards,
        &next[..1],
        &profile,
        &[cards[0].id.clone()],
        true,
        &cancel,
        |_| {},
        &mut cleanup,
    )
    .unwrap_err();
    assert!(error.contains("目标内容发生变化"));
    assert!(cleanup.deleted.is_empty());
    assert_eq!(fs::read(&next[0].sources[0].path).unwrap(), b"original");
}
#[tauri::command]
fn history(app: AppHandle) -> Result<Vec<Run>, String> {
    let path = data(&app)?.join("history");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut files = fs::read_dir(path)
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    files.sort_by_key(|e| std::cmp::Reverse(e.file_name()));
    let mut out = Vec::new();
    for e in files
        .iter()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
    {
        let r: Run = serde_json::from_slice(&fs::read(e.path()).map_err(err)?).map_err(err)?;
        out.push(r);
    }
    Ok(out)
}
#[tauri::command]
fn open_heif_store() -> Result<(), String> {
    let explorer = PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到系统目录")?)
        .join("explorer.exe");
    std::process::Command::new(explorer)
        .arg("ms-windows-store://pdp/?ProductId=9PMMSR1CGPWG")
        .spawn()
        .map_err(err)?;
    Ok(())
}

#[tauri::command]
fn open_folder(root: PathBuf) -> Result<(), String> {
    if !root.is_absolute() || !root.is_dir() {
        return Err("目标目录尚未创建".into());
    }
    let explorer =
        PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到系统目录")?).join("explorer.exe");
    std::process::Command::new(explorer)
        .arg(root)
        .spawn()
        .map_err(err)?;
    Ok(())
}
#[tauri::command]
async fn eject(app: AppHandle, id: String) -> Result<(), String> {
    if app.state::<Session>().local_only {
        return Err("本地目录模式不访问设备".into());
    }
    let job = Job::start(&app)?;
    let card = app
        .state::<Session>()
        .cards
        .lock()
        .map_err(err)?
        .get(&id)
        .cloned()
        .ok_or("卷已离线")?;
    blocking(move || {
        let _hold = job;
        device::eject(&card)
    })
    .await
}
pub fn run() {
    let mode = std::env::args_os().nth(1);
    if mode.as_deref() == Some(std::ffi::OsStr::new("--uhdr-license")) {
        println!("{}", hdr::NOTICE);
        return;
    }
    if mode.as_deref() == Some(std::ffi::OsStr::new("--uhdr-encode-stdio")) {
        if hdr::worker().is_err() { std::process::exit(1); }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("alphavideo", video::protocol)
        .manage(Session {
            local_only: std::env::args_os().any(|arg| arg == "--local-only"),
            ..Session::default()
        })
        .on_window_event(|window, event| {
            if window.label() == "viewer" && matches!(event, tauri::WindowEvent::Destroyed) {
                let session = window.state::<Session>();
                if let Ok(mut cache) = session.viewer_catalog.lock() {
                    *cache = None;
                }
                if let Ok(mut selection) = session.viewer.lock() {
                    *selection = None;
                };
            }
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::Destroyed = event {
                if let Ok(mut video) = window.state::<Session>().video.lock() { *video=None; }
                if let Some(viewer) = window.get_webview_window("viewer") {
                    let _ = viewer.close();
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Ok(task) = window.state::<Session>().task.lock() {
                    if let Some(flag) = task.as_ref() {
                        api.prevent_close();
                        flag.store(true, Ordering::Relaxed);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            hdr::thumbnail_info,
            hdr::hdr_index,
            hdr::queue::hdr_original,
            hdr::hdr_folder,
            hdr::hdr_plan,
            hdr::hdr_enqueue,
            hdr::queue::hdr_status,
            hdr::queue::hdr_control,
            hdr::queue::hdr_preview,
            hdr::queue::hdr_reveal,
            actions::removal::prepare_removal,
            actions::removal::remove_photo,
            actions::undo::undo_removal,
            actions::removal::prepare_source_batch,
            actions::removal::remove_source_batch,
            actions::removal::open_recovery,
            actions::recycle_preflight,
            actions::recycle_photos,
            actions::photo_action,
            actions::external_editors,
            actions::add_external_editor,
            actions::remove_external_editor,
            export::estimate::estimate_jpg,
            export::export_jpg,
            studio::open_viewer,
            studio::viewer_selection,
            studio::close_viewer,
            studio::photo_details,
            studio::save_photo,
            studio::batch_edit,
            catalog::play_video,
            video::open_video,
            video::video_info,
            #[cfg(windows)]
            video::original_start,
            #[cfg(windows)]
            video::original_control,
            video::close_video,
            catalog::original,
            catalog::thumbnail_cache,
            studio::set_viewer_protection,
            studio::set_card_lock,
            studio::set_library_lock,
            get_settings,
            save_settings,
            volumes,
            local_card,
            make_plan,
            run_import,
            thumbnail,
            preview,
            library,
            cancel,
            history,
            open_heif_store,
            open_folder,
            eject
        ])
        .run(tauri::generate_context!())
        .expect("AlphaDrop 无法启动");
}

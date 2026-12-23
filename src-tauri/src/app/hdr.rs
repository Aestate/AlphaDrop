//! Ultra HDR is a consumer of verified local files. It has no card write capability.
use super::*;
use std::{fs::File, io::Read};
mod codec;
pub(super) mod queue;
mod sensor;
mod verify;
pub(super) use codec::worker;
pub(super) use queue::Queue;
use queue::*;
#[cfg(test)]
mod tests;

// Keep the upstream MIT notice in both source and binary distributions.
pub(super) const NOTICE: &str = include_str!("../../native/uhdr/LICENSE");
const VERSION: &str = "alphadrop-uhdr-1-2000";
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Location {
    #[default]
    Subfolder,
    Beside,
}
impl Location {
    fn is_default(&self) -> bool { *self == Self::default() }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Strength {
    Soft,
    #[default]
    Normal,
    Strong,
}
impl Strength {
    fn is_default(&self) -> bool { *self == Self::default() }
    fn cap(self) -> u32 {
        match self {
            Self::Soft => 1500,
            Self::Normal => 2000,
            Self::Strong => 3000,
        }
    }
}
fn beside_destination(jpg: &Path) -> Result<PathBuf, String> {
    let stem = jpg.file_stem().and_then(|s| s.to_str()).ok_or("无效文件名")?;
    Ok(jpg.with_file_name(format!("{stem}_HDR.JPG")))
}
#[derive(Clone, Serialize, Deserialize)]
struct Pair {
    root: PathBuf,
    raw: PathBuf,
    jpg: PathBuf,
    destination: PathBuf,
    raw_hash: String,
    jpg_hash: String,
    cross: bool,
    library: bool,
    #[serde(default)]
    picked_folder: bool,
    #[serde(default, skip_serializing_if = "Location::is_default")]
    location: Location,
    #[serde(default, skip_serializing_if = "Strength::is_default")]
    strength: Strength,
}
impl Pair {
    fn key(&self) -> String {
        let mut key = format!("{VERSION}:{}:{}", self.raw_hash, self.jpg_hash);
        if !self.location.is_default() || !self.strength.is_default() {
            key.push_str(&format!(":{:?}:{:?}", self.location, self.strength));
        }
        blake3::hash(key.as_bytes())
            .to_hex()
            .to_string()
    }
    fn validate(&self) -> Result<(), String> {
        if !self.root.is_absolute()
            || self.root.parent().is_none()
            || match self.location {
                Location::Subfolder => !self.destination.starts_with(self.root.join("UHDR")),
                Location::Beside => self.destination != beside_destination(&self.jpg)?,
            }
            || !self
                .destination
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("jpg") || s.eq_ignore_ascii_case("jpeg"))
        {
            return Err("Ultra HDR 输出目录无效".into());
        }
        for (path, raw) in [(&self.raw, true), (&self.jpg, false)] {
            if !path.starts_with(&self.root)
                || kind(path) != Some(raw)
                || reserved(path.strip_prefix(&self.root).map_err(err)?)
            {
                return Err("请选择图库内的两份原件".into());
            }
            engine::no_links(path)?;
        }
        if self.picked_folder
            && (reserved(&self.root)
                || self.raw.parent() != Some(&self.root)
                || self.jpg.parent() != Some(&self.root)
                || (self.location == Location::Subfolder && self.destination
                    != self
                        .root
                        .join("UHDR")
                        .join(self.jpg.file_name().ok_or("无效文件名")?)))
        {
            return Err("请选择本地原片目录".into());
        }
        engine::no_links(&self.destination)?;
        #[cfg(windows)]
        actions::platform::fixed_path(&self.destination)?;
        Ok(())
    }
}

#[derive(Serialize)]
pub(super) struct Row {
    name: String,
    raw: Option<PathBuf>,
    jpg: Option<PathBuf>,
    state: String,
    detail: String,
}
#[derive(Serialize)]
pub(super) struct PreviewRows {
    ticket: String,
    rows: Vec<Row>,
}
pub(super) struct Ticket {
    id: String,
    token: String,
    dates: HashSet<String>,
    local: bool,
    pairs: Vec<Pair>,
}
struct Source {
    path: PathBuf,
    target: PathBuf,
    dir: PathBuf,
    card: usize,
    hash: String,
    raw: bool,
}
fn kind(path: &Path) -> Option<bool> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "arw" => Some(true),
        "jpg" | "jpeg" => Some(false),
        _ => None,
    }
}
fn reserved(path: &Path) -> bool {
    path.components().any(|c| {
        ["UHDR", "UOR", "UHT"]
            .iter()
            .any(|name| c.as_os_str().eq_ignore_ascii_case(name))
    })
}
fn open(path: &Path) -> Result<File, String> {
    engine::no_links(path)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let file = options.open(path).map_err(err)?;
    if !file.metadata().map_err(err)?.is_file() {
        return Err("只接受照片文件".into());
    }
    Ok(file)
}
fn digest(path: &Path) -> Result<String, String> {
    let mut file = open(path)?;
    let mut h = blake3::Hasher::new();
    h.update_reader(&mut file).map_err(err)?;
    Ok(h.finalize().to_hex().to_string())
}
fn existing_hdr(path: &Path) -> Result<bool, String> {
    verify::declares_hdr(&mut open(path)?)
}
#[derive(PartialEq)]
struct Capture {
    time: String,
    sub: String,
    orientation: u32,
    offset: String,
    body: String,
}
fn capture(path: &Path) -> Result<Capture, String> {
    use exif::{In, Tag, Value};
    engine::no_links(path)?;
    let fields = media::file_exif(path).ok_or("无法读取原片 EXIF")?;
    let text = |tag| {
        if let Some(Value::Ascii(values)) = fields.get_field(tag, In::PRIMARY).map(|f| &f.value) {
            if let Some(v) = values.first() {
                return String::from_utf8_lossy(v).trim().to_owned();
            }
        }
        String::new()
    };
    if text(Tag::Model) != "ILCE-7RM5" {
        return Err("目前仅支持 ILCE-7RM5 原片".into());
    }
    let time = text(Tag::DateTimeOriginal);
    let sub = text(Tag::SubSecTimeOriginal);
    if chrono::NaiveDateTime::parse_from_str(&time, "%Y:%m:%d %H:%M:%S").is_err()
        || sub.is_empty()
        || !sub.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("缺少可靠的拍摄时间或亚秒".into());
    }
    let orientation = fields
        .get_field(Tag::Orientation, In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .filter(|v| (1..=8).contains(v))
        .ok_or("缺少拍摄方向")?;
    Ok(Capture {
        time,
        sub: sub.trim_end_matches('0').into(),
        orientation,
        offset: text(Tag::OffsetTimeOriginal),
        body: text(Tag::BodySerialNumber),
    })
}
fn check_metadata(a: &Path, b: &Path) -> Result<(), String> {
    if capture(a)? != capture(b)? {
        return Err("拍摄时间、机身或方向不一致".into());
    }
    Ok(())
}

fn source_list(plan: &Plan, dates: &HashSet<String>, groups: Option<&HashSet<usize>>) -> Result<Vec<Source>, String> {
    let mut sources = Vec::new();
    for item in plan.items.iter().filter(|i| dates.contains(&i.date) && groups.is_none_or(|g| g.contains(&i.group))) {
        for source in &item.sources {
            let Some(raw) = kind(&source.path) else {
                continue;
            };
            let card = plan
                .cards
                .iter()
                .position(|c| c.id == source.card)
                .ok_or("来源已变化")?;
            let relative = source
                .path
                .strip_prefix(&plan.cards[card].root)
                .map_err(err)?;
            let dir = relative.parent().unwrap_or(Path::new("")).to_owned();
            sources.push(Source {
                path: source.path.clone(),
                target: item.target.clone(),
                card: card + 1,
                dir,
                raw,
                hash: item.expected.clone().unwrap_or_default(),
            });
        }
    }
    Ok(sources)
}
fn library_list(
    session: &Session,
    token: &str,
    root: &Path,
    ids: Vec<usize>,
) -> Result<Vec<Source>, String> {
    let lock = session.library.lock().map_err(err)?;
    let (_, paths, split) = lock
        .as_ref()
        .filter(|(t, _, _)| t == token)
        .ok_or("图库已更新，请刷新")?;
    let mut seen = HashSet::new();
    let mut sources = Vec::new();
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let path = paths.get(id).ok_or("照片已变化")?;
        let Some(raw) = kind(path) else { continue };
        let mut dir = path
            .strip_prefix(root)
            .map_err(err)?
            .parent()
            .unwrap_or(Path::new(""))
            .to_owned();
        if *split
            && dir
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case(if raw { "RAW" } else { "JPG" }))
        {
            dir.pop();
        }
        sources.push(Source {
            path: path.clone(),
            target: path.clone(),
            dir,
            raw,
            card: 0,
            hash: String::new(),
        });
    }
    Ok(sources)
}
fn row(raw: Option<&Source>, jpg: Option<&Source>, state: &str, detail: &str) -> Row {
    let name = jpg
        .or(raw)
        .unwrap()
        .path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    Row {
        name,
        raw: raw.map(|r| r.path.clone()),
        jpg: jpg.map(|j| j.path.clone()),
        state: state.into(),
        detail: detail.into(),
    }
}
fn prepare(root: &Path, sources: Vec<Source>, prior: &[Record], location: Location, strength: Strength) -> (Vec<Row>, Vec<Pair>) {
    let mut rows = vec![];
    let mut pairs = vec![];
    let mut groups = std::collections::BTreeMap::new();
    for s in sources {
        if reserved(&s.dir) || (!s.raw && existing_hdr(&s.path).unwrap_or(false)) {
            rows.push(row(
                s.raw.then_some(&s),
                (!s.raw).then_some(&s),
                "existing",
                "已有增益图或位于保留目录",
            ));
            continue;
        }
        let stem = s
            .path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        groups.entry(stem).or_insert_with(Vec::new).push(s);
    }
    for files in groups.values() {
        let mut used = HashSet::new();
        let raws: Vec<_> = files.iter().filter(|s| s.raw).collect();
        let jpgs: Vec<_> = files.iter().filter(|s| !s.raw).collect();
        for &j in &jpgs {
            let same: Vec<_> = raws
                .iter()
                .copied()
                .filter(|r| r.dir == j.dir && r.card == j.card)
                .collect();
            let cross = same.is_empty()
                && j.card != 0
                && raws.len() == 1
                && jpgs.len() == 1
                && raws[0].card != j.card;
            let r = if cross {
                raws[0]
            } else if same.len() == 1
                && jpgs
                    .iter()
                    .filter(|p| p.dir == j.dir && p.card == j.card)
                    .count()
                    == 1
            {
                same[0]
            } else {
                let ambiguous = raws.iter().any(|r| r.card != j.card || r.dir == j.dir);
                rows.push(if ambiguous {
                    row(None, Some(j), "conflict", "存在多个候选或来源不明确")
                } else {
                    row(None, Some(j), "missing", "缺少同拍 ARW")
                });
                continue;
            };
            used.insert(&r.path);
            let result = (|| -> Result<(Pair, String), String> {
                check_metadata(&r.path, &j.path)?;
                let info = sensor::describe(&r.path, &j.path)?;
                let mut dest = root.join("UHDR");
                if j.card != 0 {
                    dest.push(format!("卡{}", j.card));
                }
                dest.push(&j.dir);
                dest.push(j.path.file_name().ok_or("无效文件名")?);
                if location == Location::Beside {
                    dest = beside_destination(&j.target)?;
                }
                let hash = |s: &Source| {
                    if s.card == 0 {
                        digest(&s.path)
                    } else {
                        Ok(s.hash.clone())
                    }
                };
                let pair = Pair {
                    root: root.into(),
                    raw: r.target.clone(),
                    jpg: j.target.clone(),
                    destination: dest,
                    raw_hash: hash(r)?,
                    jpg_hash: hash(j)?,
                    cross,
                    library: j.card == 0,
                    picked_folder: false,
                    location,
                    strength,
                };
                pair.validate()?;
                Ok((pair, info))
            })();
            match result {
                Err(e) => rows.push(row(
                    Some(r),
                    Some(j),
                    if e.contains("不一致") {
                        "conflict"
                    } else {
                        "unsupported"
                    },
                    &e,
                )),
                Ok((pair, info)) => {
                    let known = prior.iter().any(|job| job.matches(&pair));
                    let (state, detail) = if known {
                        ("existing", "已有结果或已排队")
                    } else if cross {
                        ("cross", info.as_str())
                    } else {
                        ("ready", info.as_str())
                    };
                    rows.push(row(Some(r), Some(j), state, detail));
                    if !known {
                        pairs.push(pair);
                    }
                }
            }
        }
        for r in raws.iter().filter(|r| !used.contains(&r.path)) {
            rows.push(row(Some(r), None, "missing", "缺少独立相机 JPG"));
        }
    }
    (rows, pairs)
}
#[tauri::command]
pub(super) async fn hdr_plan(
    app: AppHandle,
    token: String,
    dates: Option<Vec<String>>,
    ids: Option<Vec<usize>>,
    profile_id: String,
    group_ids: Option<Vec<usize>>,
    location: Option<Location>,
    strength: Option<Strength>,
) -> Result<PreviewRows, String> {
    blocking(move || {
        let session = app.state::<Session>();
        let profile = get_settings(app.clone())?
            .profiles
            .into_iter()
            .find(|p| p.id == profile_id)
            .ok_or("预设已变化")?;
        let dates: HashSet<_> = dates.unwrap_or_default().into_iter().collect();
        let (root, sources, local) = if token.starts_with("library-") {
            let mut sources =
                library_list(&session, &token, &profile.root, ids.unwrap_or_default())?;
            for s in &mut sources {
                s.target = engine::absolute(&s.path)?;
            }
            (engine::absolute(&profile.root)?, sources, true)
        } else {
            let plan = lookup(&app, &token)?;
            if plan.profile.id != profile.id || plan.profile.root != profile.root {
                return Err("预设已变化".into());
            }
            let groups = super::selected_groups(&plan.items, &dates, group_ids)?;
            let sources = source_list(&plan, &dates, groups.as_ref())?;
            let local = plan
                .items
                .iter()
                .filter(|i| dates.contains(&i.date) && groups.as_ref().is_none_or(|g| g.contains(&i.group)))
                .all(|i| i.action == "exists" && i.expected.is_some());
            (engine::absolute(&profile.root)?, sources, local)
        };
        let prior = snapshot(&app)?;
        let (rows, pairs) = prepare(&root, sources, &prior, location.unwrap_or_default(), strength.unwrap_or_default());
        let id = store_ticket(&session, token, dates, local, pairs)?;
        Ok(PreviewRows { ticket: id, rows })
    })
    .await
}
pub(super) fn after_import(
    app: &AppHandle,
    id: &str,
    token: &str,
    dates: &[String],
    items: &[Item],
    hashes: &[String],
    cross: bool,
) -> Result<(), String> {
    let mut ticket = take_ticket(app, id)?;
    if ticket.token != token || ticket.dates != dates.iter().cloned().collect() {
        return Err("配对预览已过期".into());
    }
    let verified: HashMap<_, _> = items
        .iter()
        .zip(hashes)
        .map(|(i, h)| (&i.target, h))
        .collect();
    for p in &mut ticket.pairs {
        p.raw_hash = (*verified.get(&p.raw).ok_or("ARW 尚未校验")?).clone();
        p.jpg_hash = (*verified.get(&p.jpg).ok_or("JPG 尚未校验")?).clone();
    }
    enqueue(app, ticket.pairs, cross)
}
fn take_ticket(app: &AppHandle, id: &str) -> Result<Ticket, String> {
    let session = app.state::<Session>();
    let mut lock = session.hdr_ticket.lock().map_err(err)?;
    let index = lock
        .iter()
        .position(|t| t.id == id)
        .ok_or("配对预览已过期")?;
    Ok(lock.swap_remove(index))
}
#[tauri::command]
pub(super) async fn hdr_enqueue(
    app: AppHandle,
    ticket: String,
    cross: Option<bool>,
) -> Result<(), String> {
    blocking(move || {
        let t = take_ticket(&app, &ticket)?;
        if !t.local {
            return Err("请先导入并校验两份原件".into());
        }
        if t.token.starts_with("library-") {
            if !app
                .state::<Session>()
                .library
                .lock()
                .map_err(err)?
                .as_ref()
                .is_some_and(|(key, _, _)| key == &t.token)
            {
                return Err("图库已切换，请重新选择".into());
            }
        } else if t.token != "folder" {
            lookup(&app, &t.token)?;
        }
        enqueue(&app, t.pairs, cross.unwrap_or(false))
    })
    .await
}

// A native folder pick grants only this folder's immediate files and its UHDR
// subdirectory. It never expands the import scanner or any cleanup selection.
fn folder_sources(root: &Path) -> Result<Vec<Source>, String> {
    engine::no_links(root)?;
    if !root.is_absolute() || root.parent().is_none() || reserved(root) {
        return Err("请选择本地原片目录".into());
    }
    #[cfg(windows)]
    actions::platform::fixed_path(root)?;
    let mut sources = Vec::new();
    for entry in fs::read_dir(root).map_err(err)? {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        let Some(raw) = kind(&path) else { continue };
        let md = entry.metadata().map_err(err)?;
        if md.is_file() && !media::unsafe_link(&md) {
            sources.push(Source {
                path: path.clone(),
                target: path,
                raw,
                card: 0,
                dir: PathBuf::new(),
                hash: String::new(),
            });
        }
    }
    Ok(sources)
}
#[tauri::command]
pub(super) async fn hdr_folder(
    app: AppHandle,
    window: tauri::WebviewWindow,
    english: bool,
    location: Option<Location>,
    strength: Option<Strength>,
) -> Result<Option<PreviewRows>, String> {
    use tauri_plugin_dialog::DialogExt;
    if window.label() != "main" {
        return Err("请从主窗口选择照片".into());
    }
    blocking(move || {
        let title = if english {
            "Choose a local folder with original ARW and JPG files"
        } else {
            "选择同拍 ARW 和 JPG 所在的文件夹"
        };
        let Some(selected) = app
            .dialog()
            .file()
            .set_title(title)
            .set_parent(&window)
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let root = engine::absolute(&selected.into_path().map_err(err)?)?;
        let sources = folder_sources(&root)?;
        let session = app.state::<Session>();
        let (rows, mut pairs) = prepare(&root, sources, &snapshot(&app)?, location.unwrap_or_default(), strength.unwrap_or_default());
        for p in &mut pairs {
            p.picked_folder = true;
        }
        let ticket = store_ticket(&session, "folder".into(), HashSet::new(), true, pairs)?;
        Ok(Some(PreviewRows { ticket, rows }))
    })
    .await
}
fn store_ticket(
    session: &Session,
    token: String,
    dates: HashSet<String>,
    local: bool,
    pairs: Vec<Pair>,
) -> Result<String, String> {
    let id = format!("hdr-{}", session.seq.fetch_add(1, Ordering::Relaxed));
    let mut tickets = session.hdr_ticket.lock().map_err(err)?;
    // Keep an armed import independent from subsequent library previews.
    tickets.retain(|t| t.local != local);
    tickets.push(Ticket {
        id: id.clone(),
        token,
        dates,
        local,
        pairs,
    });
    Ok(id)
}

pub(super) fn has_hdr(session: &Session, path: &Path) -> bool {
    if kind(path) != Some(false) {
        return false;
    }
    let Ok(mut file) = open(path) else {
        return false;
    };
    let Ok(key) = engine::stamp(&file) else {
        return false;
    };
    if let Some(value) = session
        .hdr_cache
        .lock()
        .ok()
        .and_then(|c| c.get(&key).copied())
    {
        return value;
    }
    let value = verify::probe(&mut file).unwrap_or(false);
    if let Ok(mut cache) = session.hdr_cache.lock() {
        if cache.len() >= 32768 {
            cache.clear();
        }
        cache.insert(key, value);
    }
    value
}
#[tauri::command]
pub(super) async fn thumbnail_info(
    app: AppHandle,
    token: String,
    group: usize,
) -> Result<(String, bool), String> {
    let _permit = THUMB_WORKERS.acquire().await.map_err(err)?;
    let paths = photo_paths(&app, &token, group)?;
    let cache = data(&app)?.join("thumbnail-cache");
    blocking(move || {
        let session = app.state::<Session>();
        let mut failure = "无可用内嵌预览".to_string();
        for path in paths {
            engine::no_links(&path)?;
            match crate::thumb_cache::thumbnail(&cache, &path) {
                Ok(bytes) => return Ok((
                    format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)),
                    has_hdr(&session, &path),
                )),
                Err(e) if e.contains("HEIF_EXTENSION_REQUIRED") => failure = e,
                Err(_) => {}
            }
        }
        Err(failure)
    })
    .await
}
#[tauri::command]
pub(super) async fn hdr_index(app: AppHandle, token: String) -> Result<Vec<usize>, String> {
    blocking(move || {
        let session = app.state::<Session>();
        let seq = session.library_request.load(Ordering::SeqCst);
        let paths = session
            .library
            .lock()
            .map_err(err)?
            .as_ref()
            .filter(|(t, _, _)| *t == token)
            .map(|(_, p, _)| p.clone())
            .ok_or("图库已更新，请刷新")?;
        let mut result = Vec::new();
        for (id, path) in paths.iter().enumerate() {
            if session.library_request.load(Ordering::SeqCst) != seq {
                return Err("图库已切换".into());
            }
            if has_hdr(&session, path) {
                result.push(id);
            }
        }
        Ok(result)
    })
    .await
}

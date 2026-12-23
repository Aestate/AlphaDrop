//! Offline-first import planner and transactional copy/verification engine.
//! No device enumeration, camera commands, or implicit card cleanup occurs here.
use crate::model::{Card, Item, Media, Outcome, Profile, Progress};
use chrono::Datelike;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Instant, UNIX_EPOCH},
};

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn check(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err("已取消".into())
    } else {
        Ok(())
    }
}
fn linked(m: &fs::Metadata) -> bool {
    if m.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return m.file_attributes() & 0x400 != 0;
    }
    #[cfg(not(windows))]
    {
        false
    }
}
pub(crate) fn no_links(path: &Path) -> Result<(), String> {
    let mut part = PathBuf::new();
    for component in path.components() {
        if matches!(component, Component::ParentDir | Component::CurDir) {
            return Err("路径含有相对跳转".into());
        }
        part.push(component);
        // C: and \\?\C: are prefix fragments, not filesystem objects.
        if matches!(component, Component::Prefix(_)) {
            continue;
        }
        match fs::symlink_metadata(&part) {
            Ok(m) if linked(&m) => return Err(format!("拒绝链接或重解析点: {}", part.display())),
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(err(e)),
        }
    }
    Ok(())
}
pub(crate) fn absolute(path: &Path) -> Result<PathBuf, String> {
    let p = if path.is_absolute() {
        path.to_owned()
    } else {
        std::env::current_dir().map_err(err)?.join(path)
    };
    no_links(&p)?;
    let mut existing = p.clone();
    let mut tail = Vec::new();
    while !existing.exists() {
        tail.push(existing.file_name().ok_or("无效根目录")?.to_owned());
        existing.pop();
    }
    let mut result = fs::canonicalize(existing).map_err(err)?;
    for name in tail.into_iter().rev() {
        result.push(name);
    }
    Ok(result)
}
pub(crate) fn within(path: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let path = path.to_string_lossy().to_lowercase();
        let root = root
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_lowercase();
        return path == root
            || path
                .strip_prefix(&root)
                .is_some_and(|tail| tail.starts_with(['\\', '/']));
    }
    #[cfg(not(windows))]
    {
        path.starts_with(root)
    }
}
fn safe_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return Err(format!("非法文件名: {name}"));
    }
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if ["CON", "PRN", "AUX", "NUL"].contains(&base.as_str())
        || ((base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && matches!(base.as_bytes()[3], b'1'..=b'9'))
    {
        return Err("Windows 保留文件名".into());
    }
    Ok(())
}
fn roots(cards: &[Card], profile: &Profile) -> Result<(PathBuf, HashMap<String, PathBuf>), String> {
    let destination = absolute(&profile.root)?;
    let mut sources = HashMap::new();
    for card in cards {
        let root = absolute(&card.root)?;
        if !root.is_dir() {
            return Err("来源卡目录不存在".into());
        }
        if within(&root, &destination) || within(&destination, &root) {
            return Err("图库与来源卡不得重叠或互相嵌套".into());
        }
        if sources
            .values()
            .any(|p: &PathBuf| within(&root, p) || within(p, &root))
        {
            return Err("来源卡目录重复或互相嵌套".into());
        }
        if sources.insert(card.id.clone(), root).is_some() {
            return Err("来源卡 ID 重复".into());
        }
    }
    Ok((destination, sources))
}
fn source_path(media: &Media, cards: &HashMap<String, PathBuf>) -> Result<PathBuf, String> {
    let root = cards.get(&media.card).ok_or("来源卡未授权")?;
    let path = absolute(&media.path)?;
    if !within(&path, root) || path == *root {
        return Err("来源文件越过卡目录".into());
    }
    safe_name(&media.name)?;
    if !path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(&media.name))
    {
        return Err("来源名称与路径不一致".into());
    }
    let m = fs::symlink_metadata(&path).map_err(err)?;
    if !m.is_file() || linked(&m) || m.len() != media.size {
        return Err("来源文件已变化或不是普通文件".into());
    }
    Ok(path)
}
fn open_read(path: &Path, deletion: bool) -> Result<File, String> {
    no_links(path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ: deny write, rename and deletion while held.
        if deletion {
            options.access_mode(0x80000000 | 0x00010000);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = deletion;
    }
    let file = options.open(path).map_err(err)?;
    if !file.metadata().map_err(err)?.is_file() {
        return Err("仅允许普通文件".into());
    }
    Ok(file)
}
pub(crate) fn stamp(file: &File) -> Result<String, String> {
    let m = file.metadata().map_err(err)?;
    let modified = m
        .modified()
        .map_err(err)?
        .duration_since(UNIX_EPOCH)
        .map_err(err)?
        .as_nanos();
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Info {
            attr: u32,
            creation: [u32; 2],
            access: [u32; 2],
            write: [u32; 2],
            volume: u32,
            high: u32,
            low: u32,
            links: u32,
            index_high: u32,
            index_low: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(h: *mut std::ffi::c_void, info: *mut Info) -> i32;
        }
        let mut info: Info = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(err(std::io::Error::last_os_error()));
        }
        return Ok(format!(
            "{}:{modified}:{}:{}:{}",
            m.len(),
            info.volume,
            info.index_high,
            info.index_low
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        return Ok(format!("{}:{modified}:{}:{}", m.len(), m.dev(), m.ino()));
    }
    #[cfg(not(any(unix, windows)))]
    {
        Ok(format!("{}:{modified}", m.len()))
    }
}
pub(crate) fn photo_stamp(path: &Path) -> Result<String, String> {
    stamp(&open_read(path, false)?)
}

pub(crate) fn set_file_lock(path: &Path, expected: &str, readonly: bool) -> Result<(), String> {
    no_links(path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // READ_ATTRIBUTES | WRITE_ATTRIBUTES. The handle denies replacement while checking identity.
        options
            .access_mode(0x80 | 0x100)
            .share_mode(1)
            .custom_flags(0x00200000);
    }
    let file = options
        .open(path)
        .map_err(|e| format!("无法修改只读属性，请检查介质写保护或文件占用：{e}"))?;
    let metadata = file.metadata().map_err(err)?;
    if !metadata.is_file() || linked(&metadata) || stamp(&file)? != expected {
        return Err("文件已变化，请刷新后重试".into());
    }
    let mut permissions = metadata.permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(readonly);
    file.set_permissions(permissions).map_err(err)?;
    if file.metadata().map_err(err)?.permissions().readonly() != readonly {
        return Err("文件只读属性未能更新".into());
    }
    Ok(())
}
#[test]
fn lock_rejects_replaced_source() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("card.jpg");
    fs::write(&path, b"first photo").unwrap();
    let identity = photo_stamp(&path).unwrap();
    fs::write(&path, b"different photo").unwrap();
    assert!(set_file_lock(&path, &identity, true).is_err());
    assert!(!fs::metadata(&path).unwrap().permissions().readonly());
}
fn hash(file: &mut File, cancel: &AtomicBool) -> Result<String, String> {
    let mut state = blake3::Hasher::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        check(cancel)?;
        let n = file.read(&mut buffer).map_err(err)?;
        if n == 0 {
            break;
        }
        state.update(&buffer[..n]);
    }
    Ok(state.finalize().to_hex().to_string())
}
fn path_hash(path: &Path, cancel: &AtomicBool) -> Result<String, String> {
    hash(&mut open_read(path, false)?, cancel)
}
fn date_dir(profile: &Profile, media: &Media, note: &str) -> Result<PathBuf, String> {
    let t = media.time;
    let mut value = profile.template.clone();
    for (token, text) in [
        ("{YYYY}", format!("{:04}", t.year())),
        ("{YY}", format!("{:02}", t.year().rem_euclid(100))),
        ("{MM}", format!("{:02}", t.month())),
        ("{M}", t.month().to_string()),
        ("{DD}", format!("{:02}", t.day())),
        ("{D}", t.day().to_string()),
    ] {
        value = value.replace(token, &text);
    }
    if value.contains(['{', '}']) || value.is_empty() {
        return Err("未知或空目录模板".into());
    }
    let mut out = PathBuf::new();
    for part in value.split(['/', '\\']) {
        safe_name(part)?;
        out.push(part);
    }
    if !note.is_empty() {
        let folder = out
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("未知或空目录模板")?;
        let leaf = format!("{folder} {note}");
        safe_name(&leaf)?;
        out.set_file_name(leaf);
    }
    Ok(out)
}
fn stem(media: &Media) -> String {
    if matches!(media.kind.as_str(), "video" | "xml" | "proxy") {
        crate::media::primary_stem(Path::new(&media.name)).to_ascii_lowercase()
    } else {
        Path::new(&media.name)
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase()
    }
}
fn photo(kind: &str) -> bool {
    matches!(kind, "raw" | "jpg" | "heif")
}
fn suffixed(name: &str, suffix: usize) -> String {
    if suffix == 1 {
        return name.into();
    }
    let p = Path::new(name);
    let base = p.file_stem().unwrap_or_default().to_string_lossy();
    match p.extension() {
        Some(ext) => format!("{base}_{suffix}.{}", ext.to_string_lossy()),
        None => format!("{base}_{suffix}"),
    }
}
fn existing_case(path: &Path) -> Result<Option<PathBuf>, String> {
    if path.exists() {
        no_links(path)?;
        return Ok(Some(path.to_owned()));
    }
    #[cfg(windows)]
    {
        return Ok(None);
    }
    #[cfg(not(windows))]
    {
        let parent = path.parent().ok_or("目标目录无效")?;
        if !parent.exists() {
            return Ok(None);
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        for entry in fs::read_dir(parent).map_err(err)? {
            let entry = entry.map_err(err)?;
            if entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(&name)
            {
                no_links(&entry.path())?;
                return Ok(Some(entry.path()));
            }
        }
        Ok(None)
    }
}

/// Uses metadata buckets first; hashes only duplicate candidates or existing targets.
pub fn plan(
    cards: &[Card],
    media: Vec<Media>,
    profile: &Profile,
    cancel: &AtomicBool,
) -> Result<Vec<Item>, String> {
    plan_with_note(cards, media, profile, cancel, "")
}

pub fn plan_with_note(
    cards: &[Card],
    media: Vec<Media>,
    profile: &Profile,
    cancel: &AtomicBool,
    note: &str,
) -> Result<Vec<Item>, String> {
    // Append literal text only after expanding and validating every template segment.
    let cleaned: String = note
        .chars()
        .filter(|c| !c.is_control() && !"<>:\"/\\|?*".contains(*c))
        .collect();
    let note = cleaned
        .trim()
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let (root, card_roots) = roots(cards, profile)?;
    let mut all: Vec<Media> = media
        .into_iter()
        .filter(|m| (m.kind != "xml" || profile.xml) && (m.kind != "proxy" || profile.proxy))
        .collect();
    all.sort_by_key(|m| {
        (
            stem(m),
            if m.kind == "raw" { 0 } else { 1 },
            m.time,
            m.card.clone(),
            m.path.clone(),
        )
    });
    let mut buckets: HashMap<(String, u64), Vec<usize>> = HashMap::new();
    for (i, m) in all.iter().enumerate() {
        check(cancel)?;
        source_path(m, &card_roots)?;
        if !matches!(
            m.kind.as_str(),
            "raw" | "jpg" | "heif" | "video" | "xml" | "proxy"
        ) {
            return Err("未知媒体类型".into());
        }
        buckets
            .entry((m.name.to_ascii_lowercase(), m.size))
            .or_default()
            .push(i);
    }
    let mut hashes = HashMap::<usize, String>::new();
    for indexes in buckets.values() {
        if indexes.len() > 1 {
            for i in indexes {
                hashes.insert(*i, path_hash(&all[*i].path, cancel)?);
            }
        }
    }
    let mut items: Vec<Item> = Vec::new();
    let mut same_content = HashMap::<(String, String), Vec<usize>>::new();
    for (i, m) in all.into_iter().enumerate() {
        check(cancel)?;
        let expected = hashes.get(&i).cloned();
        let mut merged = false;
        if let Some(ref h) = expected {
            if let Some(indexes) = same_content.get(&(m.name.to_ascii_lowercase(), h.clone())) {
                for i in indexes {
                    let item = &mut items[*i];
                    if !item.sources.iter().any(|s| s.card == m.card) {
                        let f = open_read(&m.path, false)?;
                        item.stamps.push(stamp(&f)?);
                        item.sources.push(m.clone());
                        merged = true;
                        break;
                    }
                }
            }
        }
        if !merged {
            let st = stamp(&open_read(&m.path, false)?)?;
            if let Some(h) = &expected {
                same_content
                    .entry((m.name.to_ascii_lowercase(), h.clone()))
                    .or_default()
                    .push(items.len());
            }
            items.push(Item {
                sources: vec![m],
                target: PathBuf::new(),
                group: 0,
                date: String::new(),
                action: "new".into(),
                conflict: false,
                expected,
                stamps: vec![st],
            });
        }
    }
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut stem_groups = HashMap::<(bool, String), Vec<usize>>::new();
    for i in 0..items.len() {
        let m = &items[i].sources[0];
        let mut candidates = Vec::new();
        let key = (photo(&m.kind), stem(m));
        if let Some(possible) = stem_groups.get(&key) {
            for g in possible {
                let g = *g;
                let indexes = &groups[g];
                let a = &items[indexes[0]].sources[0];
                if photo(&a.kind) != photo(&m.kind)
                    || stem(a) != stem(m)
                    || indexes.iter().any(|j| items[*j].sources[0].kind == m.kind)
                {
                    continue;
                }
                if indexes.iter().all(|j| {
                    (items[*j].sources[0].time - m.time)
                        .num_milliseconds()
                        .abs()
                        <= 5000
                }) {
                    let shared = indexes.iter().any(|j| {
                        items[*j]
                            .sources
                            .iter()
                            .any(|s| items[i].sources.iter().any(|t| s.card == t.card))
                    });
                    candidates.push((!shared, g));
                }
            }
        }
        candidates.sort();
        if let Some((_, g)) = candidates.first() {
            groups[*g].push(i);
        } else {
            stem_groups.entry(key).or_default().push(groups.len());
            groups.push(vec![i]);
        }
    }
    let mut reserved = HashSet::new();
    for (g, indexes) in groups.into_iter().enumerate() {
        let anchor = *indexes
            .iter()
            .find(|i| items[**i].sources[0].kind == "raw")
            .unwrap_or_else(|| {
                indexes
                    .iter()
                    .min_by_key(|i| items[**i].sources[0].time)
                    .unwrap()
            });
        let date = items[anchor].sources[0].time.format("%Y-%m-%d").to_string();
        let directory = root.join(date_dir(profile, &items[anchor].sources[0], note)?);
        let mut suffix = 1;
        let mut conflict = false;
        loop {
            check(cancel)?;
            let mut paths = Vec::new();
            let mut blocked = false;
            for i in &indexes {
                let m = &items[*i].sources[0];
                let mut dir = directory.clone();
                if profile.split {
                    dir.push(match m.kind.as_str() {
                        "raw" => "RAW",
                        "jpg" | "heif" => "JPG",
                        "proxy" => "Proxy",
                        _ => "Video",
                    });
                }
                let path = dir.join(suffixed(&m.name, suffix));
                no_links(&path)?;
                if reserved.contains(&path.to_string_lossy().to_ascii_lowercase()) {
                    blocked = true;
                    break;
                }
                let mut action = "new";
                let actual = if let Some(existing) = existing_case(&path)? {
                    if !existing.is_file() {
                        blocked = true;
                        break;
                    }
                    let source_hash = match &items[*i].expected {
                        Some(h) => h.clone(),
                        None => {
                            let h = path_hash(&m.path, cancel)?;
                            items[*i].expected = Some(h.clone());
                            h
                        }
                    };
                    if path_hash(&existing, cancel)? != source_hash {
                        blocked = true;
                        break;
                    }
                    action = "exists";
                    existing
                } else {
                    path
                };
                paths.push((*i, actual, action));
            }
            if blocked {
                conflict = true;
                suffix += 1;
                if suffix > 1_000_000 {
                    return Err("无法分配目标名称".into());
                }
                continue;
            }
            for (i, path, action) in paths {
                reserved.insert(path.to_string_lossy().to_ascii_lowercase());
                items[i].target = path;
                items[i].group = g;
                items[i].date = date.clone();
                items[i].action = action.into();
                items[i].conflict = conflict;
            }
            break;
        }
    }
    Ok(items)
}

struct Temp(Option<PathBuf>);
impl Drop for Temp {
    fn drop(&mut self) {
        if let Some(p) = &self.0 {
            let _ = fs::remove_file(p);
        }
    }
}
fn publish(from: &Path, to: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn MoveFileExW(a: *const u16, b: *const u16, flags: u32) -> i32;
        }
        let a: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
        let b: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 8) } == 0 {
            return Err(err(std::io::Error::last_os_error()));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        fs::hard_link(from, to).map_err(err)?;
        fs::remove_file(from).map_err(err)
    }
}
fn delete_open(file: File, path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Disposition {
            delete: u8,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn SetFileInformationByHandle(
                h: *mut std::ffi::c_void,
                class: i32,
                data: *const std::ffi::c_void,
                size: u32,
            ) -> i32;
        }
        let d = Disposition { delete: 1 };
        let _ = path;
        if unsafe {
            SetFileInformationByHandle(file.as_raw_handle(), 4, &d as *const _ as *const _, 1)
        } == 0
        {
            return Err(err(std::io::Error::last_os_error()));
        }
        drop(file);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        if stamp(&file)? != stamp(&open_read(path, false)?)? {
            return Err("删除前来源身份变化".into());
        }
        fs::remove_file(path).map_err(err)
    }
}
fn progress(
    emit: &impl Fn(Progress),
    phase: &str,
    path: &Path,
    done: u64,
    total: u64,
    file_done: u64,
    file_total: u64,
    start: Instant,
) {
    emit(Progress {
        phase: phase.into(),
        path: path.to_string_lossy().into(),
        done,
        total,
        file_done,
        file_total,
        speed: done as f64 / start.elapsed().as_secs_f64().max(0.001),
    });
}

// Emit the first block and final block deterministically, then at most 25Hz.
// Cancellation is checked on every block, independently of UI event throttling.
fn observed_hash(
    file: &mut File,
    cancel: &AtomicBool,
    emit: &impl Fn(Progress),
    phase: &str,
    path: &Path,
    done: &mut u64,
    total: u64,
    size: u64,
    start: Instant,
) -> Result<String, String> {
    if file.metadata().map_err(err)?.len() != size {
        return Err("待校验文件大小已变化".into());
    }
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0; 1024 * 1024];
    let mut read = 0u64;
    let mut last = Instant::now();
    let mut first = true;
    loop {
        check(cancel)?;
        let n = file.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        read += n as u64;
        *done = done.saturating_add(n as u64);
        if first || read == size || last.elapsed().as_millis() >= 40 {
            progress(emit, phase, path, *done, total, read, size, start);
            last = Instant::now();
            first = false;
        }
    }
    if read != size {
        return Err("哈希读取期间文件大小已变化".into());
    }
    check(cancel)?;
    Ok(hasher.finalize().to_hex().to_string())
}

// Indexes are not media copies. Archive every index byte, independently read it
// back, then rehash each live index before removing its exact open handle.
fn clean_index(
    card: &Path,
    library: &Path,
    cancel: &AtomicBool,
    stage: &impl Fn(&str, &Path),
) -> Result<Option<PathBuf>, String> {
    fn walk(
        path: &Path,
        inside: bool,
        files: &mut Vec<PathBuf>,
        dirs: &mut Vec<PathBuf>,
    ) -> Result<(), String> {
        no_links(path)?;
        for e in fs::read_dir(path).map_err(err)? {
            let p = e.map_err(err)?.path();
            let m = fs::symlink_metadata(&p).map_err(err)?;
            if linked(&m) {
                return Err("卡含链接或重解析点，保留索引".into());
            }
            let is_index = inside;
            if m.is_dir() {
                walk(&p, is_index, files, dirs)?;
                if is_index {
                    dirs.push(p);
                }
            } else if m.is_file() {
                if !is_index {
                    return Err("卡仍有媒体或未知文件，保留索引".into());
                }
                if m.permissions().readonly() {
                    return Err("索引含保护文件，保留索引".into());
                }
                files.push(p);
            } else {
                return Err("卡含未知条目，保留索引".into());
            }
        }
        Ok(())
    }
    // Full-card preflight: no non-index files, including unrecognized formats.
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut index_root = None;
    for e in fs::read_dir(card).map_err(err)? {
        let p = e.map_err(err)?.path();
        let m = fs::symlink_metadata(&p).map_err(err)?;
        if linked(&m) {
            return Err("卡含链接或重解析点，保留索引".into());
        }
        let index = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .eq_ignore_ascii_case("AVF_INFO");
        if m.is_dir() {
            walk(&p, index, &mut files, &mut dirs)?;
            if index {
                index_root = Some(p.clone());
                dirs.push(p);
            }
        } else {
            return Err("卡仍有媒体或未知文件，保留索引".into());
        }
    }
    if index_root.is_none() {
        return Ok(None);
    }
    check(cancel)?;
    no_links(library)?;
    fs::create_dir_all(library).map_err(err)?;
    let archive = tempfile::Builder::new()
        .prefix(".alphadrop-index-")
        .tempdir_in(library)
        .map_err(err)?
        .keep();
    let mut backups = Vec::new();
    for p in &files {
        check(cancel)?;
        stage("index-copy", p);
        check(cancel)?;
        let mut source = open_read(p, false)?;
        let before = stamp(&source)?;
        let target = archive.join(p.strip_prefix(card).map_err(err)?);
        fs::create_dir_all(target.parent().ok_or("归档目录无效")?).map_err(err)?;
        let mut writer = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&target)
            .map_err(err)?;
        let mut hasher = blake3::Hasher::new();
        let mut buf = vec![0; 1024 * 1024];
        loop {
            check(cancel)?;
            let n = source.read(&mut buf).map_err(err)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n]).map_err(err)?;
            hasher.update(&buf[..n]);
        }
        writer.sync_all().map_err(err)?;
        drop(writer);
        let expected = hasher.finalize().to_hex().to_string();
        stage("index-verify", &target);
        check(cancel)?;
        if stamp(&source)? != before || path_hash(&target, cancel)? != expected {
            return Err(format!(
                "索引归档核验失败，已保留来源；归档位置 {}",
                archive.display()
            ));
        }
        backups.push((p.clone(), target, before, expected));
    }
    // Re-run full-card preflight after archiving; a new media file forbids cleanup.
    let mut fresh_files = Vec::new();
    let mut fresh_dirs = Vec::new();
    for e in fs::read_dir(card).map_err(err)? {
        let p = e.map_err(err)?.path();
        let m = fs::symlink_metadata(&p).map_err(err)?;
        if linked(&m) || !m.is_dir() {
            return Err("归档后卡目录已变化，保留索引".into());
        }
        walk(
            &p,
            Some(&p) == index_root.as_ref(),
            &mut fresh_files,
            &mut fresh_dirs,
        )?;
    }
    let old: HashSet<_> = files.iter().collect();
    let fresh: HashSet<_> = fresh_files.iter().collect();
    if old != fresh {
        return Err("归档后索引文件集合已变化，保留索引".into());
    }
    for (p, target, before, expected) in backups {
        check(cancel)?;
        stage("index-clean", &p);
        check(cancel)?;
        let mut backup = open_read(&target, false)?;
        if hash(&mut backup, cancel)? != expected {
            return Err("索引归档已变化，停止清理".into());
        }
        let mut source = open_read(&p, true)?;
        if source.metadata().map_err(err)?.permissions().readonly()
            || stamp(&source)? != before
            || hash(&mut source, cancel)? != expected
        {
            return Err("索引来源已变化，停止清理".into());
        }
        check(cancel)?;
        delete_open(source, &p)?;
    }
    for p in dirs {
        check(cancel)?;
        no_links(&p)?;
        fs::remove_dir(&p).map_err(err)?;
    }
    Ok(Some(archive))
}

/// Copies the whole batch before any cleanup. Cleanup independently verifies each source.
pub fn execute(
    cards: &[Card],
    items: &[Item],
    profile: &Profile,
    clean: &[String],
    clean_existing: bool,
    cancel: &AtomicBool,
    emit: impl Fn(Progress),
    out: &mut Outcome,
) -> Result<(), String> {
    execute_verified(
        cards,
        items,
        profile,
        clean,
        clean_existing,
        cancel,
        emit,
        out,
    )
    .map(|_| ())
}

// Keep the digests from the independent readback in memory for this session.
// A subsequent cleanup still passes through every source and target check.
pub(crate) fn execute_verified(
    cards: &[Card],
    items: &[Item],
    profile: &Profile,
    clean: &[String],
    clean_existing: bool,
    cancel: &AtomicBool,
    emit: impl Fn(Progress),
    out: &mut Outcome,
) -> Result<Vec<String>, String> {
    let (root, card_roots) = roots(cards, profile)?;
    check(cancel)?;
    if clean.iter().any(|id| !card_roots.contains_key(id)) {
        return Err("清理卡未授权".into());
    }
    let mut targets = HashSet::new();
    let mut sources = HashSet::new();
    for item in items {
        if item.sources.is_empty()
            || item.sources.len() != item.stamps.len()
            || !matches!(item.action.as_str(), "new" | "exists")
        {
            return Err("导入计划结构无效".into());
        }
        let target = absolute(&item.target)?;
        if !within(&target, &root)
            || target == root
            || !targets.insert(target.to_string_lossy().to_ascii_lowercase())
        {
            return Err("目标越界或重复".into());
        }
        safe_name(
            target
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("目标名无效")?,
        )?;
        for (n, m) in item.sources.iter().enumerate() {
            let p = source_path(m, &card_roots)?;
            if !sources.insert(p) {
                return Err("计划包含重复来源".into());
            }
            let f = open_read(&m.path, false)?;
            if stamp(&f)? != item.stamps[n] {
                return Err("确认后来源文件已变化，请重新扫描".into());
            }
        }
    }
    // New media: source read + target write + independent target read = 3x.
    // Existing media: fresh source hash + target hash = 2x. Each selected,
    // unprotected source additionally needs its own target/source hash pair.
    let mut total = 0u64;
    let mut cleanup_budget = HashSet::new();
    for item in items {
        total = total.saturating_add(
            item.sources[0]
                .size
                .saturating_mul(if item.action == "new" { 3 } else { 2 }),
        );
        if item.action == "exists" && !clean_existing {
            continue;
        }
        for m in &item.sources {
            if clean.contains(&m.card)
                && !m.readonly
                && !fs::metadata(&m.path).map_err(err)?.permissions().readonly()
            {
                cleanup_budget.insert(m.path.clone());
                total = total.saturating_add(m.size.saturating_mul(2));
            }
        }
    }
    let mut done = 0u64;
    let start = Instant::now();
    // This vector is populated only after full, independently read verification.
    let mut verified = Vec::new();
    for item in items {
        check(cancel)?;
        let source = &item.sources[0];
        no_links(&item.target)?;
        if item.action == "exists" {
            let mut src = open_read(&source.path, false)?;
            if stamp(&src)? != item.stamps[0] {
                return Err("来源已变化".into());
            }
            progress(
                &emit,
                "existing-source",
                &source.path,
                done,
                total,
                0,
                source.size,
                start,
            );
            let src_hash = observed_hash(
                &mut src,
                cancel,
                &emit,
                "existing-source",
                &source.path,
                &mut done,
                total,
                source.size,
                start,
            )?;
            if item.expected.as_ref().is_some_and(|h| h != &src_hash) {
                return Err("既有来源内容发生变化".into());
            }
            progress(
                &emit,
                "existing-target",
                &item.target,
                done,
                total,
                0,
                source.size,
                start,
            );
            if observed_hash(
                &mut open_read(&item.target, false)?,
                cancel,
                &emit,
                "existing-target",
                &item.target,
                &mut done,
                total,
                source.size,
                start,
            )? != src_hash
            {
                return Err("既有目标内容发生变化".into());
            }
            out.existing.push(item.target.clone());
            verified.push(src_hash);
            continue;
        }
        if existing_case(&item.target)?.is_some() {
            return Err("计划后目标出现文件，请重新扫描；未覆盖".into());
        }
        let parent = item.target.parent().ok_or("无目标父目录")?;
        fs::create_dir_all(parent).map_err(err)?;
        no_links(parent)?;
        let mut temp_name = item.target.as_os_str().to_owned();
        temp_name.push(".alphadrop.tmp");
        let temp_path = PathBuf::from(temp_name);
        let mut writer = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(err)?;
        let mut temp = Temp(Some(temp_path.clone()));
        let mut reader = open_read(&source.path, false)?;
        if stamp(&reader)? != item.stamps[0] {
            return Err("来源已变化".into());
        }
        let mut hasher = blake3::Hasher::new();
        let mut buffer = vec![0u8; 1024 * 1024];
        let mut file_done = 0;
        let mut first = true;
        let mut last = Instant::now();
        progress(
            &emit,
            "copy",
            &item.target,
            done,
            total,
            0,
            source.size,
            start,
        );
        loop {
            check(cancel)?;
            let n = reader.read(&mut buffer).map_err(err)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buffer[..n]).map_err(err)?;
            hasher.update(&buffer[..n]);
            file_done += n as u64;
            done = done.saturating_add((n as u64).saturating_mul(2));
            if first || file_done == source.size || last.elapsed().as_millis() >= 40 {
                progress(
                    &emit,
                    "copy",
                    &item.target,
                    done,
                    total,
                    file_done,
                    source.size,
                    start,
                );
                last = Instant::now();
                first = false;
            }
        }
        if file_done != source.size || stamp(&reader)? != item.stamps[0] {
            return Err("复制期间来源变化".into());
        }
        writer.sync_all().map_err(err)?;
        drop(writer);
        let src_hash = hasher.finalize().to_hex().to_string();
        if item.expected.as_ref().is_some_and(|h| h != &src_hash) {
            return Err("来源与确认计划的哈希不一致".into());
        }
        progress(
            &emit,
            "verify",
            &temp_path,
            done,
            total,
            0,
            source.size,
            start,
        );
        if observed_hash(
            &mut open_read(&temp_path, false)?,
            cancel,
            &emit,
            "verify",
            &temp_path,
            &mut done,
            total,
            source.size,
            start,
        )? != src_hash
        {
            return Err("目标独立回读校验失败，保留全部来源".into());
        }
        check(cancel)?;
        if profile.mtime {
            OpenOptions::new()
                .write(true)
                .open(&temp_path)
                .map_err(err)?
                .set_times(fs::FileTimes::new().set_modified(source.time.into()))
                .map_err(err)?;
        }
        no_links(parent)?;
        publish(&temp_path, &item.target)?;
        temp.0 = None;
        out.written.push(item.target.clone());
        verified.push(src_hash);
    }
    // No deletion can happen on a partial/cancelled/failed copy batch.
    check(cancel)?;
    for (i, item) in items.iter().enumerate() {
        if item.action == "exists" && !clean_existing {
            continue;
        }
        for (n, m) in item.sources.iter().enumerate() {
            check(cancel)?;
            if !clean.contains(&m.card) {
                continue;
            }
            source_path(m, &card_roots)?;
            if m.readonly || fs::metadata(&m.path).map_err(err)?.permissions().readonly() {
                if cleanup_budget.remove(&m.path) {
                    total = total.saturating_sub(m.size.saturating_mul(2));
                }
                out.protected.push(m.path.clone());
                continue;
            }
            if cleanup_budget.insert(m.path.clone()) {
                total = total.saturating_add(m.size.saturating_mul(2));
            }
            progress(
                &emit,
                "clean-target",
                &item.target,
                done,
                total,
                0,
                m.size,
                start,
            );
            let mut target = open_read(&item.target, false)?;
            let dst_hash = observed_hash(
                &mut target,
                cancel,
                &emit,
                "clean-target",
                &item.target,
                &mut done,
                total,
                m.size,
                start,
            )?;
            if dst_hash != verified[i] {
                return Err("正式目标已改变，停止清理".into());
            }
            let mut source = open_read(&m.path, true)?;
            if stamp(&source)? != item.stamps[n] {
                return Err("删除前来源身份已变化".into());
            }
            progress(
                &emit,
                "clean-source",
                &m.path,
                done,
                total,
                0,
                m.size,
                start,
            );
            let src_hash = observed_hash(
                &mut source,
                cancel,
                &emit,
                "clean-source",
                &m.path,
                &mut done,
                total,
                m.size,
                start,
            )?;
            if src_hash != dst_hash {
                return Err("独立来源哈希不匹配，停止清理".into());
            }
            check(cancel)?;
            progress(&emit, "clean", &m.path, done, total, m.size, m.size, start);
            check(cancel)?;
            delete_open(source, &m.path)?;
            out.deleted.push(m.path.clone());
        }
    }
    if cards
        .iter()
        .any(|c| c.id.starts_with("volume:") && out.deleted.iter().any(|p| p.starts_with(&c.root)))
    {
        out.warnings
            .push("若相机回放异常，请在机内修复影像数据库。".into());
    }
    if profile.clear_index {
        for id in clean {
            check(cancel)?;
            let card = &card_roots[id];
            match clean_index(card, &root, cancel, &|phase, path| {
                progress(&emit, phase, path, done, total, 0, 0, start)
            }) {
                Ok(Some(archive)) => out.warnings.push(format!(
                    "AVF_INFO 已逐件归档并回读后清理；归档: {}",
                    archive.display()
                )),
                Ok(None) => (),
                Err(e) => {
                    check(cancel)?;
                    out.warnings.push(format!("{}: {e}", card.display()));
                }
            }
        }
    }
    progress(&emit, "done", &root, done, total, 0, 0, start);
    Ok(verified)
}

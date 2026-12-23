use super::*;
pub(super) mod removal;
pub(super) mod undo;
#[cfg(windows)]
use std::process::Command;
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

#[cfg(windows)]
#[path = "windows_actions.rs"]
pub(super) mod platform;

fn validate_window(app: &AppHandle, window: &str, token: &str, group: usize) -> Result<(), String> {
    match window {
        "main" => Ok(()),
        "viewer" => {
            let session = app.state::<Session>();
            if session
                .viewer
                .lock()
                .map_err(err)?
                .as_ref()
                .is_some_and(|selection| selection.token == token && selection.contains(group))
            {
                Ok(())
            } else {
                Err("照片不在此查看器的来源清单内".into())
            }
        }
        _ => Err("此窗口无法操作照片".into()),
    }
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum PhotoAction {
    Reveal,
    CopyFiles,
    OpenDefault,
    OpenWith,
    OpenExternal,
}

#[tauri::command]
pub(super) async fn photo_action(
    app: AppHandle,
    window: WebviewWindow,
    token: String,
    group: usize,
    groups: Option<Vec<usize>>,
    action: PhotoAction,
    editor_id: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        validate_window(&app, window.label(), &token, group)?;
        let mut paths = if token.starts_with("library-") {
            let session = app.state::<Session>();
            let library = session.library.lock().map_err(err)?;
            let viewer_catalog = session.viewer_catalog.lock().map_err(err)?;
            let (_, paths, split) = library
                .as_ref()
                .filter(|entry| entry.0 == token)
                .or_else(|| {
                    viewer_catalog
                        .as_ref()
                        .filter(|entry| window.label() == "viewer" && entry.0 == token)
                })
                .ok_or("图库已更新，请刷新")?;
            let primary = paths.get(group).ok_or("照片不在当前图库清单内")?;
            if let Some(groups) = groups.filter(|_| action == PhotoAction::CopyFiles) {
                if !groups.contains(&group) {
                    return Err("复制清单缺少当前照片".into());
                }
                let paired = library_pairs(paths, *split);
                if groups.len() > 1 {
                    validate_pair(paths, *split, &paired, &groups)?;
                }
                groups.iter().map(|id| paths[*id].clone()).collect()
            } else {
                vec![primary.clone()]
            }
        } else {
            source_paths(&app, &token, group, action == PhotoAction::CopyFiles)?
        };
        if action != PhotoAction::CopyFiles {
            paths.truncate(1);
        }
        if paths.is_empty() {
            return Err("照片不在当前来源清单内".into());
        }
        for path in &paths {
            regular_file(path)?;
        }
        #[cfg(windows)]
        return match action {
            PhotoAction::Reveal => platform::reveal(&paths[0]),
            PhotoAction::CopyFiles => {
                let hwnd = window.hwnd().map_err(err)?;
                platform::copy_files(hwnd.0, &paths)
            }
            PhotoAction::OpenDefault => platform::open_default(&paths[0]),
            PhotoAction::OpenWith => {
                if !media::is_video(&paths[0]) {
                    return Err("未找到视频".into());
                }
                platform::open_with(window.hwnd().map_err(err)?, &paths[0])
            }
            PhotoAction::OpenExternal => open_editor(&app, editor_id.as_deref(), &paths[0]),
        };
        #[cfg(not(windows))]
        Err("仅 Windows 支持此文件操作".into())
    })
    .await
}

fn source_paths(
    app: &AppHandle,
    token: &str,
    group: usize,
    copy_files: bool,
) -> Result<Vec<PathBuf>, String> {
    let plan = lookup(app, token)?;
    let paths = plan
        .thumbnails
        .get(&group)
        .ok_or("照片不在当前来源清单内")?;
    let paths = if copy_files {
        paths.as_slice()
    } else {
        &paths[..paths.len().min(1)]
    };
    let session = app.state::<Session>();
    let cards = session.cards.lock().map_err(err)?;
    for path in paths {
        let (source, stamp) = plan
            .items
            .iter()
            .filter(|item| item.group == group)
            .filter_map(|item| item.sources.first().zip(item.stamps.first()))
            .find(|(source, _)| source.path == *path)
            .ok_or("文件不在当前来源清单内")?;
        if !cards.contains_key(&source.card) || engine::photo_stamp(path)? != *stamp {
            return Err("来源已离线或文件已变化，请刷新".into());
        }
    }
    Ok(paths.to_vec())
}

fn regular_file(path: &Path) -> Result<fs::Metadata, String> {
    if !path.is_absolute() {
        return Err("文件路径必须是绝对路径".into());
    }
    engine::no_links(path)?;
    let metadata = fs::symlink_metadata(path).map_err(err)?;
    if !metadata.is_file() {
        return Err("仅支持清单内的普通文件".into());
    }
    Ok(metadata)
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct EditorInfo {
    id: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
struct Editor {
    #[serde(flatten)]
    info: EditorInfo,
    path: PathBuf,
    stamp: String,
}

static EDITORS_LOCK: Mutex<()> = Mutex::new(());

fn editor_settings(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data(app)?.join("external-editors.json"))
}

fn read_editors(path: &Path) -> Result<Vec<Editor>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(err),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command]
pub(super) async fn external_editors(app: AppHandle) -> Result<Vec<EditorInfo>, String> {
    blocking(move || {
        let store = editor_settings(&app)?;
        Ok(read_editors(&store)?
            .into_iter()
            .map(|editor| editor.info)
            .collect())
    })
    .await
}

#[tauri::command]
pub(super) async fn add_external_editor(
    app: AppHandle,
    window: WebviewWindow,
    english: Option<bool>,
) -> Result<Option<EditorInfo>, String> {
    if window.label() != "main" && window.label() != "viewer" {
        return Err("此窗口无法配置外部修图程序".into());
    }
    blocking(move || {
        let (title, filter) = if english.unwrap_or(false) {
            ("Choose an external photo editor", "Windows application")
        } else {
            ("选择外部修图程序", "Windows 程序")
        };
        let Some(selection) = app
            .dialog()
            .file()
            .set_title(title)
            .add_filter(filter, &["exe"])
            .set_parent(&window)
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = selection.into_path().map_err(err)?;
        let path = editor_path(&path)?;
        let stamp = engine::photo_stamp(&path)?;
        let _guard = EDITORS_LOCK.lock().map_err(err)?;
        let store = editor_settings(&app)?;
        let mut editors = read_editors(&store)?;
        if let Some(editor) = editors.iter_mut().find(|editor| editor.path == path) {
            editor.stamp = stamp;
            let info = editor.info.clone();
            write_json(&store, &editors)?;
            return Ok(Some(info));
        }
        let info = EditorInfo {
            id: blake3::hash(path.to_string_lossy().to_lowercase().as_bytes())
                .to_hex()
                .to_string(),
            name: path
                .file_stem()
                .ok_or("修图程序缺少名称")?
                .to_string_lossy()
                .into_owned(),
        };
        if editors.iter().any(|editor| editor.info.id == info.id) {
            return Err("已有同名路径的修图程序，请先移除旧配置".into());
        }
        editors.push(Editor {
            info: info.clone(),
            path,
            stamp,
        });
        write_json(&store, &editors)?;
        Ok(Some(info))
    })
    .await
}

#[tauri::command]
pub(super) async fn remove_external_editor(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        let _guard = EDITORS_LOCK.lock().map_err(err)?;
        let store = editor_settings(&app)?;
        let mut editors = read_editors(&store)?;
        let len = editors.len();
        editors.retain(|editor| editor.info.id != id);
        if editors.len() != len {
            write_json(&store, &editors)?;
        }
        Ok(())
    })
    .await
}

fn editor_path(path: &Path) -> Result<PathBuf, String> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err("请选择现有的 Windows .exe 程序".into());
    }
    regular_file(path)?;
    #[cfg(windows)]
    return platform::fixed_path(&fs::canonicalize(path).map_err(err)?);
    #[cfg(not(windows))]
    Err("仅 Windows 支持外部修图程序".into())
}

#[cfg(windows)]
fn open_editor(app: &AppHandle, id: Option<&str>, photo: &Path) -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    if media::is_video(photo) {
        return Err("外部修图程序仅支持照片".into());
    }
    let id = id.ok_or("请先配置外部修图程序")?;
    let _guard = EDITORS_LOCK.lock().map_err(err)?;
    let editor = read_editors(&editor_settings(app)?)?
        .into_iter()
        .find(|editor| editor.info.id == id)
        .ok_or("未找到此修图程序，请重新选择")?;
    let path = editor_path(&editor.path)?;
    let _exe = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .map_err(err)?;
    if engine::photo_stamp(&path)? != editor.stamp {
        return Err("修图程序文件已更改，请在设置中重新选择".into());
    }
    Command::new(&path)
        .current_dir(path.parent().ok_or("无效的修图程序目录")?)
        .arg(platform::shell_path(photo)?)
        .spawn()
        .map(drop)
        .map_err(|e| format!("无法启动外部修图程序：{e}"))
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct PairKey {
    folder: PathBuf,
    stem: String,
    split: bool,
}

fn pair_key(path: &Path, split: bool) -> Option<(PairKey, bool)> {
    let ext = path.extension()?;
    let raw = ext.eq_ignore_ascii_case("arw");
    if !raw && !ext.eq_ignore_ascii_case("jpg") && !ext.eq_ignore_ascii_case("jpeg") {
        return None;
    }
    let parent = path.parent()?;
    let split = split
        && parent
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case(if raw { "raw" } else { "jpg" }));
    let folder = if split { parent.parent()? } else { parent };
    Some((
        PairKey {
            folder: folder.to_owned(),
            stem: path.file_stem()?.to_str()?.to_lowercase(),
            split,
        },
        raw,
    ))
}

fn library_pairs(paths: &[PathBuf], split: bool) -> HashMap<PairKey, Vec<usize>> {
    let mut pairs = HashMap::<_, Vec<_>>::new();
    for (id, path) in paths.iter().enumerate() {
        if let Some((key, _)) = pair_key(path, split) {
            pairs.entry(key).or_default().push(id);
        }
    }
    pairs
}

fn validate_pair(
    paths: &[PathBuf],
    split: bool,
    pairs: &HashMap<PairKey, Vec<usize>>,
    groups: &[usize],
) -> Result<(), String> {
    let invalid = "RAW 与 JPG 选项和当前图库配对不一致，请刷新图库";
    let ids: HashSet<_> = groups.iter().copied().collect();
    if ids.len() != groups.len() || ids.len() < 2 {
        return Err(invalid.into());
    }
    let first = paths
        .get(groups[0])
        .and_then(|p| pair_key(p, split))
        .ok_or(invalid)?;
    let expected = pairs.get(&first.0).ok_or(invalid)?;
    if expected.len() != ids.len()
        || !expected.iter().all(|id| ids.contains(id))
        || !expected
            .iter()
            .any(|id| pair_key(&paths[*id], split).is_some_and(|(_, raw)| raw != first.1))
    {
        return Err(invalid.into());
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq)]
struct CheckedFile {
    path: PathBuf,
    stamp: String,
}

struct CheckedGroup {
    ids: Vec<usize>,
    files: Vec<CheckedFile>,
}

pub(super) struct RecycleConfirmation {
    selected: bool,
    id: String,
    token: String,
    created: std::time::Instant,
    excluded: RecycleCounts,
    groups: Vec<CheckedGroup>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecycleCounts {
    file_count: usize,
    group_count: usize,
    protected_count: usize,
    protected_file_count: usize,
    skipped_count: usize,
}

#[derive(Serialize)]
pub(super) struct RecyclePreview {
    confirmation: String,
    #[serde(flatten)]
    counts: RecycleCounts,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecycleResult {
    undo: Option<String>,
    #[serde(flatten)]
    counts: RecycleCounts,
    failed_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

enum GroupState {
    Ready(Vec<CheckedFile>),
    Protected,
    Skipped,
}

#[cfg(test)]
fn inspect_group(
    paths: &[PathBuf],
    ids: &[usize],
    edits: &HashMap<String, studio::Edits>,
) -> GroupState {
    check_photos(paths, ids, edits, true)
}

// A deliberate single or batch selection does not require an earlier reject flag.
// Both paths enforce the same protection, favorite and file identity checks.
fn check_photos(
    paths: &[PathBuf],
    ids: &[usize],
    edits: &HashMap<String, studio::Edits>,
    require_reject: bool,
) -> GroupState {
    let mut members = Vec::with_capacity(ids.len());
    let mut rejected = false;
    for id in ids {
        let Some(path) = paths
            .get(*id)
            .filter(|path| !require_reject || !media::is_video(path))
        else {
            return GroupState::Skipped;
        };
        let Ok(_) = regular_file(path) else {
            return GroupState::Skipped;
        };
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1); // Keep the identity and metadata stable during inspection.
        }
        let Ok(file) = options.open(path) else {
            return GroupState::Skipped;
        };
        let Ok(md) = file.metadata() else {
            return GroupState::Skipped;
        };
        if !md.is_file() {
            return GroupState::Skipped;
        }
        let flags = edits.get(&studio::edit_key(path, &md));
        if md.permissions().readonly() || flags.is_some_and(studio::Edits::is_favorite) {
            return GroupState::Protected;
        }
        rejected |= flags.is_some_and(studio::Edits::is_rejected);
        let Ok(stamp) = engine::stamp(&file) else {
            return GroupState::Skipped;
        };
        members.push(CheckedFile {
            path: path.clone(),
            stamp,
        });
    }
    if require_reject && !rejected {
        return GroupState::Skipped;
    }
    GroupState::Ready(members)
}

fn recycle_groups(
    paths: &[PathBuf],
    split: bool,
    ids: Vec<usize>,
    merged: Vec<Vec<usize>>,
) -> Result<Vec<Vec<usize>>, String> {
    let mut result = Vec::new();
    let mut selected: HashSet<_> = ids.iter().copied().collect();
    if selected.is_empty() || selected.iter().any(|id| *id >= paths.len()) {
        return Err("请从当前图库选择待废照片".into());
    }
    if !merged.is_empty() {
        let pairs = library_pairs(paths, split);
        for group in merged {
            validate_pair(paths, split, &pairs, &group)?;
            if !group.iter().all(|id| selected.remove(id)) {
                return Err("配对文件必须在待废片选择内，且只能选择一次".into());
            }
            result.push(group);
        }
    }
    result.extend(
        ids.into_iter()
            .filter(|id| selected.remove(id))
            .map(|id| vec![id]),
    );
    Ok(result)
}

// A misconfigured library preset can point at a connected source. Never
// treat those originals as disposable library files.
fn exclude_sources(session: &Session, files: &[CheckedFile]) -> Result<(), String> {
    let sources: Vec<_> = session
        .cards
        .lock()
        .map_err(err)?
        .values()
        .map(|c| c.root.clone())
        .collect();
    if sources.is_empty() {
        return Ok(());
    }
    for file in files {
        let resolved = fs::canonicalize(&file.path).map_err(err)?;
        for root in &sources {
            if engine::within(&file.path, root)
                || fs::canonicalize(root).is_ok_and(|r| engine::within(&resolved, &r))
            {
                return Err("不能从图库清理来源卡或导入目录中的文件".into());
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn recycle_preflight(
    app: AppHandle,
    window: WebviewWindow,
    token: String,
    groups: Vec<usize>,
    merged_groups: Option<Vec<Vec<usize>>>,
    selected: Option<bool>,
) -> Result<RecyclePreview, String> {
    if window.label() != "main" {
        return Err("请在图库中确认待废片回收".into());
    }
    blocking(move || {
        let session = app.state::<Session>();
        let _guard = session.edits.lock().map_err(err)?;
        let mut pending = session.recycle.lock().map_err(err)?;
        *pending = None;
        let library = session.library.lock().map_err(err)?;
        let (_, paths, split) = library
            .as_ref()
            .filter(|entry| entry.0 == token)
            .ok_or("图库已更新，请刷新")?;
        let groups = recycle_groups(paths, *split, groups, merged_groups.unwrap_or_default())?;
        let edits = studio::read_edits(&app)?;
        let mut checked = Vec::new();
        let mut excluded = RecycleCounts::default();
        // Bind the chosen scope to this one-use confirmation, including at execution.
        let selected = selected.unwrap_or(false);
        let mut files_to_recycle = 0;
        for ids in groups {
            match check_photos(paths, &ids, &edits, !selected) {
                GroupState::Ready(files) => {
                    exclude_sources(&session, &files)?;
                    for file in &files {
                        recycle_path(&file.path)?;
                    }
                    files_to_recycle += files.len();
                    checked.push(CheckedGroup { ids, files });
                }
                GroupState::Protected => {
                    excluded.protected_count += 1;
                    excluded.protected_file_count += ids.len();
                }
                GroupState::Skipped => excluded.skipped_count += 1,
            }
        }
        let id = format!("recycle-{}", session.seq.fetch_add(1, Ordering::Relaxed));
        let mut counts = excluded.clone();
        counts.file_count = files_to_recycle;
        counts.group_count = checked.len();
        *pending = Some(RecycleConfirmation {
            selected,
            id: id.clone(),
            token,
            created: std::time::Instant::now(),
            excluded,
            groups: checked,
        });
        Ok(RecyclePreview {
            confirmation: id,
            counts,
        })
    })
    .await
}

fn recycle_path(path: &Path) -> Result<PathBuf, String> {
    #[cfg(windows)]
    return platform::recycle_path(path);
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("仅 Windows 支持回收站操作".into())
    }
}

struct RecycleAttempt {
    moved: usize,
    error: Option<String>,
}

fn recycle_checked(
    paths: &[PathBuf],
    edits: &HashMap<String, studio::Edits>,
    request: RecycleConfirmation,
    mut recycle: impl FnMut(&[CheckedFile]) -> RecycleAttempt,
    mut progress: impl FnMut(usize, &Path),
) -> RecycleResult {
    let mut result = RecycleResult {
        counts: request.excluded,
        ..RecycleResult::default()
    };
    let mut done = 0;
    for group in request.groups {
        match check_photos(paths, &group.ids, edits, !request.selected) {
            GroupState::Ready(files) if files == group.files => {
                let run = recycle(&files);
                result.counts.file_count += run.moved;
                result.counts.group_count += usize::from(run.moved == files.len());
                result.failed_count += files.len() - run.moved;
                if result.error.is_none() {
                    result.error = run.error;
                }
            }
            GroupState::Protected => {
                result.counts.protected_count += 1;
                result.counts.protected_file_count += group.ids.len();
            }
            _ => result.counts.skipped_count += 1,
        }
        done += group.files.len();
        if let Some(last) = group.files.last() {
            progress(done, &last.path);
        }
    }
    result
}

#[tauri::command]
pub(super) async fn recycle_photos(
    app: AppHandle,
    window: WebviewWindow,
    confirmation: String,
) -> Result<RecycleResult, String> {
    if window.label() != "main" {
        return Err("请在图库中确认待废片回收".into());
    }
    let job = Job::start(&app)?;
    blocking(move || {
        let session = app.state::<Session>();
        let _guard = session.edits.lock().map_err(err)?;
        let request = {
            let mut pending = session.recycle.lock().map_err(err)?;
            if !pending.as_ref().is_some_and(|p| p.id == confirmation) {
                return Err("回收清单已变化，请重新确认".into());
            }
            pending.take().ok_or("回收清单已变化，请重新确认")?
        };
        if request.created.elapsed() > std::time::Duration::from_secs(600) {
            return Err("回收确认已过期，请重新确认".into());
        }
        let library = session.library.lock().map_err(err)?;
        let (_, paths, _) = library
            .as_ref()
            .filter(|entry| entry.0 == request.token)
            .ok_or("图库已更新，请重新确认回收")?;
        let edits = studio::read_edits(&app)?;
        let total = request.groups.iter().map(|g| g.files.len()).sum::<usize>();
        let mut saved = Vec::new();
        let mut progress = undo::Progress::new(&app, &confirmation, total);
        let mut result = recycle_checked(
            paths,
            &edits,
            request,
            |files| {
                if let Err(reason) = exclude_sources(&session, files) {
                    return RecycleAttempt {
                        moved: 0,
                        error: Some(reason),
                    };
                }
                if job.1.load(Ordering::Relaxed) {
                    return RecycleAttempt {
                        moved: 0,
                        error: Some("回收已取消".into()),
                    };
                }
                #[cfg(windows)]
                return platform::recycle(files, &mut saved);
                #[cfg(not(windows))]
                {
                    let _ = files;
                    RecycleAttempt {
                        moved: 0,
                        error: Some("仅 Windows 支持回收站操作".into()),
                    }
                }
            },
            |done, path| progress.update(done, path),
        );
        result.undo = undo::remember(&session, saved);
        Ok(result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recycle_excludes_import_sources_even_in_library() {
        let tmp = tempfile::tempdir().unwrap();
        let file = files(tmp.path(), &["card/DCIM/shot.jpg", "card-other/shot.jpg"]);
        let session = Session::default();
        session.cards.lock().unwrap().insert(
            "local".into(),
            Card {
                id: "local".into(),
                root: tmp.path().join("card"),
                label: "test".into(),
                total: 0,
                free: 0,
            },
        );
        let checked: Vec<_> = file
            .into_iter()
            .map(|path| CheckedFile {
                path,
                stamp: String::new(),
            })
            .collect();
        assert!(exclude_sources(&session, &checked[..1]).is_err());
        assert!(exclude_sources(&session, &checked[1..]).is_ok());
    }
    fn files(root: &Path, names: &[&str]) -> Vec<PathBuf> {
        names
            .iter()
            .map(|name| {
                let file = root.join(name);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(&file, b"test photo").unwrap();
                file
            })
            .collect()
    }

    fn flag(edits: &mut HashMap<String, studio::Edits>, path: &Path, flag: &str) {
        let key = studio::edit_key(path, &fs::metadata(path).unwrap());
        let edit = serde_json::from_value(serde_json::json!({
            "rating": 0, "tag": "", "rotation": 0, "flag": flag,
        }))
        .unwrap();
        edits.insert(key, edit);
    }

    #[test]
    fn direct_recycle_preserves_batch_rules_and_blocks_favorite_pair() {
        let root = tempfile::tempdir().unwrap();
        let paths = files(root.path(), &["A.JPG", "A.ARW"]);
        let ids = [0, 1];
        let mut edits = HashMap::new();
        assert!(matches!(
            inspect_group(&paths, &ids, &edits),
            GroupState::Skipped
        ));
        assert!(
            matches!(check_photos(&paths,&ids,&edits,false),GroupState::Ready(files) if files.len()==2)
        );
        flag(&mut edits, &paths[1], "favorite");
        assert!(matches!(
            check_photos(&paths, &ids, &edits, false),
            GroupState::Protected
        ));
    }

    #[test]
    fn selected_batch_rechecks_favorite_and_does_not_require_reject() {
        let temp = tempfile::tempdir().unwrap();
        let paths = files(temp.path(), &["A.JPG", "A.ARW", "B.JPG", "C.MP4", "D.JPG"]);
        let mut edits = HashMap::new();
        let mut request = confirm(&paths, vec![], &edits);
        request.selected = true;
        for ids in [vec![0, 1], vec![2], vec![3]] {
            let GroupState::Ready(files) = check_photos(&paths, &ids, &edits, false) else {
                panic!("selected unflagged media should be eligible");
            };
            request.groups.push(CheckedGroup { ids, files });
        }
        flag(&mut edits, &paths[1], "favorite");
        let mut moved = Vec::new();
        let result = recycle_checked(
            &paths,
            &edits,
            request,
            |files| {
                moved.extend(files.iter().map(|file| file.path.clone()));
                RecycleAttempt {
                    moved: files.len(),
                    error: None,
                }
            },
            |_, _| {},
        );
        assert_eq!(moved, paths[2..4]);
        assert_eq!(result.counts.protected_file_count, 2);
        assert_eq!(result.counts.file_count, 2);
        assert!(paths[4].exists());
    }

    fn confirm(
        paths: &[PathBuf],
        groups: Vec<Vec<usize>>,
        edits: &HashMap<String, studio::Edits>,
    ) -> RecycleConfirmation {
        let groups = groups
            .into_iter()
            .map(|ids| {
                let GroupState::Ready(files) = inspect_group(paths, &ids, edits) else {
                    panic!("expected confirmed files");
                };
                CheckedGroup { ids, files }
            })
            .collect();
        RecycleConfirmation {
            selected: false,
            id: "test".into(),
            token: "library-test".into(),
            created: std::time::Instant::now(),
            excluded: RecycleCounts::default(),
            groups,
        }
    }

    #[test]
    fn merged_pairs_require_catalog_members_but_single_files_keep_individual_scope() {
        let root = tempfile::tempdir().unwrap();
        let paths = files(root.path(), &["RAW/A.ARW", "JPG/A.JPEG", "A.JPG", "X.JPG"]);
        let actual = recycle_groups(&paths, true, vec![0, 1, 2, 3, 3], vec![vec![0, 1]]).unwrap();
        assert_eq!(actual, vec![vec![0, 1], vec![2], vec![3]]);
        assert!(recycle_groups(&paths, false, vec![0, 1], vec![vec![0, 1]]).is_err());
        assert!(recycle_groups(&paths, true, vec![0, 2], vec![vec![0, 2]]).is_err());
        assert!(recycle_groups(&paths, true, vec![0], vec![vec![0, 1]]).is_err());
        let mut edits = HashMap::new();
        flag(&mut edits, &paths[0], "reject");
        assert!(matches!(
            inspect_group(&paths, &[1], &edits),
            GroupState::Skipped
        ));
        assert!(
            matches!(inspect_group(&paths, &[0, 1], &edits), GroupState::Ready(files) if files.len() == 2)
        );
        flag(&mut edits, &paths[1], "favorite");
        assert!(matches!(
            inspect_group(&paths, &[0, 1], &edits),
            GroupState::Protected
        ));
    }

    #[test]
    fn fake_recycle_rechecks_protection_flag_and_identity_of_every_file() {
        let root = tempfile::tempdir().unwrap();
        let paths = files(
            root.path(),
            &["A.ARW", "A.JPG", "B.ARW", "B.JPG", "C.JPG", "D.JPG"],
        );
        let mut edits = HashMap::new();
        for id in [0, 2, 4, 5] {
            flag(&mut edits, &paths[id], "reject");
        }
        let request = confirm(
            &paths,
            vec![vec![0, 1], vec![2, 3], vec![4], vec![5]],
            &edits,
        );
        flag(&mut edits, &paths[1], "favorite");
        let original = fs::metadata(&paths[3]).unwrap().permissions();
        let mut read_only = original.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&paths[3], read_only).unwrap();
        fs::write(&paths[4], b"replacement photo changed after confirmation").unwrap();
        flag(&mut edits, &paths[4], "reject");
        let fake_bin = root.path().join("fake recycle bin");
        fs::create_dir(&fake_bin).unwrap();
        let result = recycle_checked(
            &paths,
            &edits,
            request,
            |checked| {
                for file in checked {
                    fs::rename(&file.path, fake_bin.join(file.path.file_name().unwrap())).unwrap();
                }
                RecycleAttempt {
                    moved: checked.len(),
                    error: None,
                }
            },
            |_, _| {},
        );
        fs::set_permissions(&paths[3], original).unwrap();
        assert_eq!(result.counts.file_count, 1);
        assert_eq!(result.counts.group_count, 1);
        assert_eq!(result.counts.protected_count, 2);
        assert_eq!(result.counts.protected_file_count, 4);
        assert_eq!(result.counts.skipped_count, 1);
        assert_eq!(result.failed_count, 0);
        assert!(paths[..5].iter().all(|path| path.is_file()));
        assert!(!paths[5].exists());
        assert!(fake_bin.join("D.JPG").is_file());
    }

    #[test]
    fn fake_recycle_reports_partial_group_accurately() {
        let root = tempfile::tempdir().unwrap();
        let paths = files(root.path(), &["A.ARW", "A.JPG"]);
        let mut edits = HashMap::new();
        flag(&mut edits, &paths[1], "reject");
        let request = confirm(&paths, vec![vec![0, 1]], &edits);
        let fake_bin = root.path().join("fake recycle bin");
        fs::create_dir(&fake_bin).unwrap();
        let result = recycle_checked(
            &paths,
            &edits,
            request,
            |checked| {
                assert_eq!(checked.len(), 2);
                fs::rename(&checked[0].path, fake_bin.join("A.ARW")).unwrap();
                RecycleAttempt {
                    moved: 1,
                    error: Some("fake Shell failure".into()),
                }
            },
            |_, _| {},
        );
        assert_eq!(result.counts.file_count, 1);
        assert_eq!(result.counts.group_count, 0);
        assert_eq!(result.failed_count, 1);
        assert_eq!(result.error.as_deref(), Some("fake Shell failure"));
        assert!(paths[1].is_file());
    }
}

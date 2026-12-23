use super::*;

const STALE: &str = "照片已变化，请重新选择";
const LOCKED: &str = "请先取消保护或收藏";
const RECOVERY: &str = "Removed Photos";

pub(in crate::app) struct Pending {
    id: String,
    window: String,
    token: String,
    group: usize,
    ids: Vec<usize>,
    choices: Vec<Vec<CheckedFile>>,
    created: std::time::Instant,
}

#[derive(Serialize)]
pub(in crate::app) struct PreviewRemoval {
    confirmation: String,
    choices: Vec<Choice>,
}
#[derive(Serialize)]
struct Choice {
    paths: Vec<PathBuf>,
    protected: bool,
}

fn recovery_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = if app.state::<Session>().local_only {
        data(app)?
    } else {
        app.path().app_local_data_dir().map_err(err)?
    };
    let dir = root.join(RECOVERY);
    engine::no_links(&dir)?;
    Ok(dir)
}

#[tauri::command]
pub(in crate::app) fn open_recovery(app: AppHandle) -> Result<(), String> {
    let root = recovery_root(&app)?;
    if !root.is_dir() {
        return Err("暂无已移除的照片".into());
    }
    open_folder(root)
}

fn source_choices(plan: &Plan, group: usize) -> Result<Vec<Vec<CheckedFile>>, String> {
    let mut choices = vec![];
    for item in plan.items.iter().filter(|item| item.group == group) {
        for (m, stamp) in item.sources.iter().zip(&item.stamps) {
            if !matches!(m.kind.as_str(), "raw" | "jpg" | "heif") {
                continue;
            }
            if engine::photo_stamp(&m.path)? != *stamp {
                return Err(STALE.into());
            }
            choices.push(vec![CheckedFile {
                path: m.path.clone(),
                stamp: stamp.clone(),
            }]);
        }
    }
    if choices.is_empty() {
        return Err(STALE.into());
    }
    Ok(choices)
}

fn library_files(
    app: &AppHandle,
    token: &str,
    group: usize,
    ids: &[usize],
) -> Result<Vec<CheckedFile>, String> {
    let session = app.state::<Session>();
    let _guard = session.edits.lock().map_err(err)?;
    let catalog = session.library.lock().map_err(err)?;
    let (_, paths, split) = catalog.as_ref().filter(|c| c.0 == token).ok_or(STALE)?;
    if !ids.contains(&group) {
        return Err(STALE.into());
    }
    if ids.len() > 1 {
        validate_pair(paths, *split, &library_pairs(paths, *split), ids)?;
    }
    let edits = studio::read_edits(app)?;
    match check_photos(paths, ids, &edits, false) {
        GroupState::Ready(files) => {
            exclude_sources(&session, &files)?;
            for f in &files {
                recycle_path(&f.path)?;
            }
            Ok(files)
        }
        GroupState::Protected => Err(LOCKED.into()),
        GroupState::Skipped => Err(STALE.into()),
    }
}

#[tauri::command]
pub(in crate::app) async fn prepare_removal(
    app: AppHandle,
    window: WebviewWindow,
    token: String,
    group: usize,
    groups: Option<Vec<usize>>,
) -> Result<PreviewRemoval, String> {
    blocking(move || {
        validate_window(&app, window.label(), &token, group)?;
        let session = app.state::<Session>();
        let ids = groups.unwrap_or_else(|| vec![group]);
        if window.label() == "viewer" && ids != [group] {
            return Err(STALE.into());
        }
        let candidates = if token.starts_with("library-") {
            vec![library_files(&app, &token, group, &ids)?]
        } else {
            let plan = lookup(&app, &token)?;
            source_choices(&plan, group)?
        };
        let choices = candidates
            .iter()
            .map(|files| Choice {
                paths: files.iter().map(|f| f.path.clone()).collect(),
                protected: files
                    .iter()
                    .any(|f| regular_file(&f.path).map_or(true, |md| md.permissions().readonly())),
            })
            .collect();
        let id = format!("photo-{}", session.seq.fetch_add(1, Ordering::Relaxed));
        *session.removal.lock().map_err(err)? = Some(Pending {
            id: id.clone(),
            window: window.label().to_owned(),
            token,
            group,
            ids,
            choices: candidates,
            created: std::time::Instant::now(),
        });
        Ok(PreviewRemoval {
            confirmation: id,
            choices,
        })
    })
    .await
}

// A removable volume may have no Windows Recycle Bin. Preserve one exact
// physical file in local recovery storage using the existing verified engine.
// Never forward the rest of a merged item, other cards or camera indexes.
fn move_source(
    plan: &Plan,
    group: usize,
    checked: &CheckedFile,
    known: &HashMap<String, Card>,
    root: &Path,
    cancel: &AtomicBool,
) -> Result<Option<undo::Entry>, String> {
    move_items(plan, &plan.items, group, checked, known, root, cancel)
}

fn move_items(
    plan: &Plan,
    items: &[Item],
    group: usize,
    checked: &CheckedFile,
    known: &HashMap<String, Card>,
    root: &Path,
    cancel: &AtomicBool,
) -> Result<Option<undo::Entry>, String> {
    let (item, source) = items
        .iter()
        .filter(|i| i.group == group)
        .find_map(|i| {
            i.sources
                .iter()
                .zip(&i.stamps)
                .find(|(m, s)| {
                    m.path == checked.path
                        && **s == checked.stamp
                        && matches!(m.kind.as_str(), "jpg" | "raw" | "heif" | "video")
                })
                .map(|(m, _)| (i, m))
        })
        .ok_or(STALE)?;
    let card = plan
        .cards
        .iter()
        .find(|c| c.id == source.card && known.get(&c.id).is_some_and(|k| k.root == c.root))
        .ok_or(STALE)?;
    if source.readonly || regular_file(&source.path)?.permissions().readonly() {
        return Err(LOCKED.into());
    }
    if engine::photo_stamp(&source.path)? != checked.stamp
        || known
            .values()
            .any(|c| engine::within(root, &c.root) || engine::within(&c.root, root))
    {
        return Err(STALE.into());
    }
    engine::no_links(root)?;
    fs::create_dir_all(root).map_err(err)?;
    engine::no_links(root)?;
    let resolved = fs::canonicalize(root).map_err(err)?;
    for candidate in known.values() {
        if let Ok(from) = fs::canonicalize(&candidate.root) {
            if engine::within(&resolved, &from) || engine::within(&from, &resolved) {
                return Err(STALE.into());
            }
        }
    }
    #[cfg(windows)]
    platform::fixed_path(root)?;
    let prefix = Local::now().format("%Y-%m-%d_%H%M%S-").to_string();
    let dir = tempfile::Builder::new()
        .prefix(&prefix)
        .tempdir_in(root)
        .map_err(err)?
        .keep();
    let mut profile = plan.profile.clone();
    profile.root = dir.clone();
    profile.clear_index = false;
    let mut one = item.clone();
    one.sources = vec![source.clone()];
    one.stamps = vec![checked.stamp.clone()];
    one.target = dir.join(&source.name);
    one.action = "new".into();
    one.expected = None;
    let folder = source
        .path
        .parent()
        .and_then(|path| undo::folder_id(path).ok());
    let saved = one.target.clone();
    let mut outcome = Outcome::default();
    let result = engine::execute_verified(
        std::slice::from_ref(card),
        &[one],
        &profile,
        std::slice::from_ref(&source.card),
        false,
        cancel,
        |_| {},
        &mut outcome,
    );
    if outcome.written.is_empty() {
        let _ = fs::remove_dir(&dir);
    }
    result?;
    if outcome.deleted != [source.path.clone()] {
        return Err(STALE.into());
    }
    Ok(folder.and_then(|id| undo::Entry::source(&source.path, id, &saved, card).ok()))
}

#[tauri::command]
pub(in crate::app) async fn remove_photo(
    app: AppHandle,
    window: WebviewWindow,
    confirmation: String,
    choice: usize,
) -> Result<(), String> {
    let job = Job::start(&app)?;
    blocking(move || {
        let session = app.state::<Session>();
        let req = {
            let mut pending = session.removal.lock().map_err(err)?;
            if !pending
                .as_ref()
                .is_some_and(|p| p.id == confirmation && p.window == window.label())
            {
                return Err(STALE.into());
            }
            pending.take().ok_or(STALE)?
        };
        if req.created.elapsed() > std::time::Duration::from_secs(300) {
            return Err(STALE.into());
        }
        validate_window(&app, window.label(), &req.token, req.group)?;
        let selected = req.choices.get(choice).ok_or(STALE)?;
        let library = req.token.starts_with("library-");
        let mut saved = Vec::new();
        let result = if library {
            let files = library_files(&app, &req.token, req.group, &req.ids)?;
            if &files != selected || job.1.load(Ordering::Relaxed) {
                return Err(STALE.into());
            }
            #[cfg(windows)]
            {
                let attempt = platform::recycle(&files, &mut saved);
                if attempt.moved == files.len() {
                    Ok(())
                } else {
                    Err(attempt.error.unwrap_or_else(|| {
                        "Windows 未确认所有文件已进入回收站，请刷新图库核对".into()
                    }))
                }
            }
            #[cfg(not(windows))]
            {
                Err("仅 Windows 支持回收站操作".to_string())
            }
        } else {
            let mut current = session.plan.lock().map_err(err)?;
            let plan = current
                .as_ref()
                .filter(|p| p.token == req.token)
                .ok_or(STALE)?;
            let known = session.cards.lock().map_err(err)?;
            saved.extend(move_source(
                plan,
                req.group,
                selected.first().ok_or(STALE)?,
                &known,
                &recovery_root(&app)?,
                &job.1,
            )?);
            *current = None;
            Ok(())
        };
        if let Ok(mut cache) = session.index.lock() {
            cache.clear();
        }
        drop(job);
        let receipt = undo::remember(&session, saved);
        let _ = app.emit_to("main", "photo-removed", (library, result.is_ok(), receipt));
        result
    })
    .await
}

pub(in crate::app) struct Batch {
    id: String,
    token: String,
    created: std::time::Instant,
    files: Vec<(usize, CheckedFile)>,
}

#[derive(Serialize)]
pub(in crate::app) struct BatchPreview {
    confirmation: String,
    paths: Vec<PathBuf>,
    protected: usize,
}

#[derive(Serialize)]
pub(in crate::app) struct BatchResult {
    undo: Option<String>,
    moved: usize,
    error: Option<String>,
}

// Only the active scan can supply paths. One request always targets one card.
// Keep a protected RAW+JPG pair together and leave indexes and sidecars alone.
fn batch_files(
    plan: &Plan,
    groups: &[usize],
    card: &str,
) -> Result<(Vec<(usize, CheckedFile)>, usize), String> {
    let ids: HashSet<_> = groups.iter().copied().collect();
    if ids.is_empty() || ids.len() != groups.len() || !plan.cards.iter().any(|c| c.id == card) {
        return Err(STALE.into());
    }
    let mut found = HashSet::new();
    let mut locked = HashSet::new();
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for (index, item) in plan
        .items
        .iter()
        .enumerate()
        .filter(|(_, i)| ids.contains(&i.group))
    {
        if item.sources.len() != item.stamps.len() {
            return Err(STALE.into());
        }
        for (m, stamp) in item.sources.iter().zip(&item.stamps) {
            if m.card != card || !matches!(m.kind.as_str(), "jpg" | "raw" | "heif" | "video") {
                continue;
            }
            if !seen.insert(&m.path) || engine::photo_stamp(&m.path)? != *stamp {
                return Err(STALE.into());
            }
            found.insert(item.group);
            if m.readonly || regular_file(&m.path)?.permissions().readonly() {
                locked.insert(item.group);
            }
            files.push((
                index,
                CheckedFile {
                    path: m.path.clone(),
                    stamp: stamp.clone(),
                },
            ));
        }
    }
    if found != ids {
        return Err(STALE.into());
    }
    let total = files.len();
    files.retain(|(i, _)| !locked.contains(&plan.items[*i].group));
    let skipped = total - files.len();
    Ok((files, skipped))
}

#[tauri::command]
pub(in crate::app) async fn prepare_source_batch(
    app: AppHandle,
    window: WebviewWindow,
    token: String,
    card: String,
    groups: Vec<usize>,
) -> Result<BatchPreview, String> {
    if window.label() != "main" {
        return Err(STALE.into());
    }
    let plan = lookup(&app, &token)?;
    blocking(move || {
        let session = app.state::<Session>();
        let (files, protected) = batch_files(&plan, &groups, &card)?;
        let confirmation = format!(
            "source-batch-{}",
            session.seq.fetch_add(1, Ordering::Relaxed)
        );
        let paths = files.iter().map(|(_, f)| f.path.clone()).collect();
        *session.batch_removal.lock().map_err(err)? = Some(Batch {
            id: confirmation.clone(),
            token,
            created: std::time::Instant::now(),
            files,
        });
        Ok(BatchPreview {
            confirmation,
            paths,
            protected,
        })
    })
    .await
}

#[tauri::command]
pub(in crate::app) async fn remove_source_batch(
    app: AppHandle,
    window: WebviewWindow,
    confirmation: String,
) -> Result<BatchResult, String> {
    if window.label() != "main" {
        return Err(STALE.into());
    }
    let job = Job::start(&app)?;
    blocking(move || {
        let session = app.state::<Session>();
        let batch = {
            let mut pending = session.batch_removal.lock().map_err(err)?;
            if !pending.as_ref().is_some_and(|p| p.id == confirmation) {
                return Err(STALE.into());
            }
            pending.take().ok_or(STALE)?
        };
        if batch.files.is_empty() || batch.created.elapsed().as_secs() >= 300 {
            return Err(STALE.into());
        }
        let mut current = session.plan.lock().map_err(err)?;
        let plan = current
            .as_ref()
            .filter(|p| p.token == batch.token)
            .ok_or(STALE)?;
        let root = recovery_root(&app)?;
        let known = session.cards.lock().map_err(err)?.clone();
        let mut saved = Vec::new();
        let mut progress = undo::Progress::new(&app, &confirmation, batch.files.len());
        let mut result = BatchResult {
            undo: None,
            moved: 0,
            error: None,
        };
        for (index, checked) in batch.files {
            let item = &plan.items[index];
            match move_items(
                plan,
                std::slice::from_ref(item),
                item.group,
                &checked,
                &known,
                &root,
                &job.1,
            ) {
                Ok(entry) => saved.extend(entry),
                Err(e) => {
                    result.error = Some(e);
                    break;
                }
            }
            result.moved += 1;
            progress.update(result.moved, &checked.path);
        }
        result.undo = undo::remember(&session, saved);
        *current = None;
        drop(current);
        if let Ok(mut cache) = session.index.lock() {
            cache.clear();
        }
        drop(job);
        // The caller reports partial success and errors, without the single-file toast.
        let _ = app.emit_to("main", "photo-removed", (false, false));
        Ok(result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(dir: &Path) -> (Plan, HashMap<String, Card>, Vec<CheckedFile>) {
        let mut profile = Settings::default().profiles.remove(0);
        profile.root = dir.join("Library");
        profile.clear_index = true;
        let cancel = AtomicBool::new(false);
        let mut cards = vec![];
        let mut shots = vec![];
        for name in ["A", "B"] {
            let root = dir.join(name);
            fs::create_dir_all(root.join("DCIM")).unwrap();
            fs::write(root.join("DCIM/TEST.JPG"), b"image").unwrap();
            let c = device::local(root).unwrap();
            shots.extend(media::scan(&c, &profile, &cancel).unwrap());
            cards.push(c);
        }
        let items = engine::plan(&cards, shots, &profile, &cancel).unwrap();
        let known = cards.iter().map(|c| (c.id.clone(), c.clone())).collect();
        let plan = Plan {
            token: "trial".into(),
            cards,
            profile,
            items,
            thumbnails: HashMap::new(),
            last_written: HashSet::new(),
            retained: HashSet::new(),
        };
        let choices = source_choices(&plan, plan.items[0].group).unwrap();
        assert_eq!(choices.len(), 2);
        (plan, known, choices.into_iter().flatten().collect())
    }

    #[test]
    fn batch_requires_one_card_and_exact_groups_and_skips_locked_pairs() {
        let temp = tempfile::tempdir().unwrap();
        let (mut plan, known, _) = fixture(temp.path());
        let group = plan.items[0].group;
        let card = plan.cards[0].id.clone();
        let backup = plan.cards[1].root.join("DCIM/TEST.JPG");
        assert!(batch_files(&plan, &[group, group], &card).is_err());
        assert!(batch_files(&plan, &[group + 1], &card).is_err());
        assert!(batch_files(&plan, &[group], "unknown").is_err());
        let mut raw = plan.items[0].clone();
        let mut source = raw.sources.iter().find(|m| m.card == card).unwrap().clone();
        source.name = "TEST.ARW".into();
        source.path.set_file_name(&source.name);
        source.kind = "raw".into();
        fs::write(&source.path, b"raw").unwrap();
        source.size = fs::metadata(&source.path).unwrap().len();
        source.readonly = true;
        raw.stamps = vec![engine::photo_stamp(&source.path).unwrap()];
        raw.sources = vec![source];
        plan.items.push(raw);
        let (files, skipped) = batch_files(&plan, &[group], &card).unwrap();
        assert!(files.is_empty());
        assert_eq!(skipped, 2);
        plan.items.last_mut().unwrap().sources[0].readonly = false;
        let (files, skipped) = batch_files(&plan, &[group], &card).unwrap();
        assert_eq!((files.len(), skipped), (2, 0));
        for (i, checked) in files {
            move_items(
                &plan,
                &plan.items[i..=i],
                group,
                &checked,
                &known,
                &temp.path().join(RECOVERY),
                &AtomicBool::new(false),
            )
            .unwrap();
            assert!(!checked.path.exists());
        }
        assert_eq!(fs::read(backup).unwrap(), b"image");
    }

    #[test]
    fn remove_one_exact_copy_and_read_back_recovery() {
        let temp = tempfile::tempdir().unwrap();
        let (plan, known, files) = fixture(temp.path());
        let root = temp.path().join(RECOVERY);
        let group = plan.items[0].group;
        move_source(
            &plan,
            group,
            &files[1],
            &known,
            &root,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(fs::read(&files[0].path).unwrap(), b"image");
        assert!(!files[1].path.exists());
        assert!(!plan.items[0].target.exists());
        let dir = fs::read_dir(&root).unwrap().next().unwrap().unwrap().path();
        assert_eq!(fs::read(dir.join("TEST.JPG")).unwrap(), b"image");
        assert!(move_source(
            &plan,
            group,
            &files[1],
            &known,
            &root,
            &AtomicBool::new(false)
        )
        .is_err());
    }

    #[test]
    fn removal_rejects_cancel_offline_protected_replaced_and_wrong_group() {
        let temp = tempfile::tempdir().unwrap();
        let (plan, known, files) = fixture(temp.path());
        let root = temp.path().join(RECOVERY);
        let group = plan.items[0].group;
        let file = &files[0];
        let run = |g, known: &HashMap<String, Card>, cancel| {
            move_source(&plan, g, file, known, &root, &AtomicBool::new(cancel))
        };
        assert!(run(group, &known, true).is_err());
        assert!(run(group, &HashMap::new(), false).is_err());
        assert!(run(group + 1, &known, false).is_err());
        engine::set_file_lock(&file.path, &file.stamp, true).unwrap();
        assert!(run(group, &known, false).is_err());
        engine::set_file_lock(&file.path, &file.stamp, false).unwrap();
        fs::rename(&file.path, temp.path().join("old.jpg")).unwrap();
        fs::write(&file.path, b"other").unwrap();
        assert!(run(group, &known, false).is_err());
        assert_eq!(fs::read(&file.path).unwrap(), b"other");
        assert_eq!(fs::read(&files[1].path).unwrap(), b"image");
    }
}

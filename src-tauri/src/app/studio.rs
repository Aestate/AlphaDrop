use super::*;
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Photo {
    id: usize,
    name: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Selection {
    pub(super) token: String,
    photos: Vec<Photo>,
    index: usize,
    #[serde(default)]
    compare: Option<usize>,
}

#[tauri::command]
pub(super) async fn open_viewer(app: AppHandle, selection: Selection) -> Result<(), String> {
    let photo = selection.photos.get(selection.index).ok_or("未选择照片")?;
    photo_paths(&app, &selection.token, photo.id)?;
    *app.state::<Session>().viewer.lock().map_err(err)? = Some(selection);
    if let Some(viewer) = app.get_webview_window("viewer") {
        app.emit_to("viewer", "viewer-changed", ()).map_err(err)?;
        viewer.unminimize().map_err(err)?;
        viewer.set_focus().map_err(err)?;
    } else {
        WebviewWindowBuilder::new(&app, "viewer", WebviewUrl::App("index.html".into()))
            .title("AlphaDrop")
            // Set both surfaces before Windows shows the first frame.
            .theme(Some(tauri::Theme::Dark))
            .background_color(tauri::window::Color(11, 11, 13, 255))
            .inner_size(1160., 800.)
            .min_inner_size(740., 520.)
            .center()
            .focused(true)
            .build()
            .map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub(super) fn viewer_selection(app: AppHandle) -> Result<Selection, String> {
    app.state::<Session>()
        .viewer
        .lock()
        .map_err(err)?
        .clone()
        .ok_or_else(|| "未选择照片".into())
}

#[tauri::command]
pub(super) async fn close_viewer(app: AppHandle) -> Result<(), String> {
    if let Some(viewer) = app.get_webview_window("viewer") {
        viewer.close().map_err(err)?;
    }
    Ok(())
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
pub(super) struct Edits {
    rating: u8,
    tag: String,
    pub(super) rotation: u16,
    #[serde(default)]
    flag: Flag,
}
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Flag {
    #[default]
    None,
    Favorite,
    Reject,
}

impl Edits {
    pub(super) fn is_rejected(&self) -> bool {
        self.flag == Flag::Reject
    }
    pub(super) fn is_favorite(&self) -> bool {
        self.flag == Flag::Favorite
    }
}
impl Selection {
    pub(super) fn contains(&self, group: usize) -> bool {
        self.photos.iter().any(|photo| photo.id == group)
    }
}

#[derive(Deserialize)]
pub(super) struct Change {
    rating: Option<u8>,
    tag: Option<String>,
    flag: Option<Flag>,
}

pub(super) fn read_edits(app: &AppHandle) -> Result<HashMap<String, Edits>, String> {
    match fs::read(data(app)?.join("photo-edits.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(err),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(e) => Err(err(e)),
    }
}

pub(super) fn edit_key(path: &Path, md: &fs::Metadata) -> String {
    let time = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let id = format!(
        "{}:{}:{}",
        path.to_string_lossy().to_lowercase(),
        md.len(),
        time
    );
    blake3::hash(id.as_bytes()).to_hex().to_string()
}

fn photo_path(app: &AppHandle, token: &str, group: usize) -> Result<PathBuf, String> {
    let path = photo_paths(app, token, group)?
        .into_iter()
        .next()
        .ok_or("此文件没有可用预览")?;
    engine::no_links(&path)?;
    Ok(path)
}

#[derive(Serialize)]
pub(super) struct Details {
    hdr: bool,
    name: String,
    size: u64,
    stamp: String,
    readonly: bool,
    exif: Vec<(String, String)>,
    #[serde(flatten)]
    edits: Edits,
}
#[tauri::command]
pub(super) async fn photo_details(
    app: AppHandle,
    token: String,
    group: usize,
) -> Result<Details, String> {
    blocking(move || {
        let path = photo_path(&app, &token, group)?;
        let stamp = engine::photo_stamp(&path)?;
        let md = fs::symlink_metadata(&path).map_err(err)?;
        let edits = if token.starts_with("library-") {
            read_edits(&app)?
                .remove(&edit_key(&path, &md))
                .unwrap_or_default()
        } else {
            Edits::default()
        };
        Ok(Details {
            hdr: hdr::has_hdr(&app.state::<Session>(), &path),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            size: md.len(),
            stamp,
            readonly: md.permissions().readonly(),
            exif: media::photo_exif(&path),
            edits,
        })
    })
    .await
}

#[derive(Clone, Serialize)]
pub(super) struct Update {
    token: String,
    group: usize,
    readonly: bool,
    #[serde(flatten)]
    edits: Edits,
}
fn event_target(app: &AppHandle, path: &Path, token: String, group: usize) -> (String, usize) {
    let session = app.state::<Session>();
    if let Ok(library) = session.library.lock() {
        if let Some((current, files, _)) = library.as_ref() {
            if current != &token {
                if let Some(id) = files.iter().position(|p| p == path) {
                    return (current.clone(), id);
                }
            }
        }
    }
    (token, group)
}
fn checked_library_path(
    app: &AppHandle,
    token: &str,
    group: usize,
    stamp: &str,
) -> Result<PathBuf, String> {
    if !token.starts_with("library-") {
        return Err("仅支持编辑图库文件".into());
    }
    let path = photo_path(app, token, group)?;
    if engine::photo_stamp(&path)? != stamp {
        return Err("照片已更改，请刷新图库".into());
    }
    Ok(path)
}
#[tauri::command]
pub(super) async fn save_photo(
    app: AppHandle,
    token: String,
    group: usize,
    stamp: String,
    edits: Edits,
    changed: Option<Vec<String>>,
) -> Result<(), String> {
    blocking(move || {
        if !matches!(edits.rotation, 0 | 90 | 180 | 270)
            || edits.rating > 5
            || edits.tag.chars().count() > 64
            || edits.tag.chars().any(char::is_control)
        {
            return Err("无效的旋转角度、星级或标签".into());
        }
        let session = app.state::<Session>();
        let _guard = session.edits.lock().map_err(err)?;
        let path = checked_library_path(&app, &token, group, &stamp)?;
        let md = fs::symlink_metadata(&path).map_err(err)?;
        let mut all = read_edits(&app)?;
        let key = edit_key(&path, &md);
        let edits = if let Some(fields) = changed {
            let mut current = all.get(&key).cloned().unwrap_or_default();
            for field in fields {
                match field.as_str() {
                    "rating" => current.rating = edits.rating,
                    "tag" => current.tag = edits.tag.clone(),
                    "rotation" => current.rotation = edits.rotation,
                    "flag" => current.flag = edits.flag.clone(),
                    _ => return Err("无法保存未知属性".into()),
                }
            }
            current
        } else {
            edits
        };
        if edits == Edits::default() {
            all.remove(&key);
        } else {
            all.insert(key, edits.clone());
        }
        write_json(&data(&app)?.join("photo-edits.json"), &all)?;
        let (token, group) = event_target(&app, &path, token, group);
        app.emit_to(
            "main",
            "photo-updated",
            Update {
                token,
                group,
                readonly: md.permissions().readonly(),
                edits,
            },
        )
        .map_err(err)
    })
    .await
}

#[tauri::command]
pub(super) async fn batch_edit(
    app: AppHandle,
    token: String,
    groups: Vec<usize>,
    change: Change,
) -> Result<Vec<Update>, String> {
    if !token.starts_with("library-")
        || groups.is_empty()
        || change.rating.is_some_and(|v| v > 5)
        || change
            .tag
            .as_ref()
            .is_some_and(|v| v.chars().count() > 64 || v.chars().any(char::is_control))
    {
        return Err("请检查选择、星级和标签".into());
    }
    blocking(move || {
        let session = app.state::<Session>();
        let _guard = session.edits.lock().map_err(err)?;
        let mut all = read_edits(&app)?;
        let mut updates = Vec::with_capacity(groups.len());
        for group in groups {
            let path = photo_path(&app, &token, group)?;
            if media::is_video(&path) {
                return Err("仅支持照片".into());
            }
            let md = fs::symlink_metadata(&path).map_err(err)?;
            if !md.is_file() {
                return Err("文件已变更，请刷新图库".into());
            }
            let key = edit_key(&path, &md);
            let mut edits = all.remove(&key).unwrap_or_default();
            if let Some(r) = change.rating {
                edits.rating = r;
            }
            if let Some(t) = &change.tag {
                edits.tag = t.clone();
            }
            if let Some(f) = &change.flag {
                edits.flag = f.clone();
            }
            if edits != Edits::default() {
                all.insert(key, edits.clone());
            }
            updates.push(Update {
                token: token.clone(),
                group,
                readonly: md.permissions().readonly(),
                edits,
            });
        }
        write_json(&data(&app)?.join("photo-edits.json"), &all)?;
        let _ = app.emit_to("viewer", "batch-updated", &updates);
        Ok(updates)
    })
    .await
}

#[tauri::command]
pub(super) async fn set_library_lock(
    app: AppHandle,
    token: String,
    group: usize,
    stamp: String,
    readonly: bool,
) -> Result<(), String> {
    let job = Job::start(&app)?;
    blocking(move || {
        let _job = job;
        let session = app.state::<Session>();
        let _guard = session.edits.lock().map_err(err)?;
        let path = checked_library_path(&app, &token, group, &stamp)?;
        let edits = read_edits(&app)?
            .remove(&edit_key(&path, &fs::metadata(&path).map_err(err)?))
            .unwrap_or_default();
        engine::set_file_lock(&path, &stamp, readonly)?;
        let (token, group) = event_target(&app, &path, token, group);
        let update = Update {
            token,
            group,
            readonly,
            edits,
        };
        let _ = app.emit_to("viewer", "batch-updated", std::slice::from_ref(&update));
        app.emit_to("main", "photo-updated", update).map_err(err)
    })
    .await
}

#[tauri::command]
pub(super) async fn set_viewer_protection(
    app: AppHandle,
    token: String,
    group: usize,
    stamp: String,
    readonly: bool,
) -> Result<(), String> {
    let path = photo_path(&app, &token, group)?;
    if token.starts_with("library-") || engine::photo_stamp(&path)? != stamp {
        return Err("清单已变化，请刷新".into());
    }
    set_card_lock(app, token, path, readonly).await
}

#[tauri::command]
pub(super) async fn set_card_lock(
    app: AppHandle,
    token: String,
    path: PathBuf,
    readonly: bool,
) -> Result<(), String> {
    let job = Job::start(&app)?;
    blocking(move || {
        let _job = job;
        let session = app.state::<Session>();
        let mut current = session.plan.lock().map_err(err)?;
        let plan = current
            .as_mut()
            .filter(|p| p.token == token)
            .ok_or("清单已变化，请刷新")?;
        let (source, stamp) = Arc::make_mut(plan)
            .items
            .iter_mut()
            .flat_map(|item| item.sources.iter_mut().zip(&item.stamps))
            .find(|(m, _)| m.path == path)
            .ok_or("文件不在当前来源清单内")?;
        if !session
            .cards
            .lock()
            .map_err(err)?
            .contains_key(&source.card)
        {
            return Err("来源已离线".into());
        }
        engine::set_file_lock(&source.path, stamp, readonly)?;
        source.readonly = readonly;
        let _ = app.emit("card-protection", (&token, &path, readonly));
        Ok(())
    })
    .await
}

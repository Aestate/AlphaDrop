use super::*;

// A bounded, session-only directory index. No cached entry authorizes a write.
// Reuse unchanged directory listings, but re-read file metadata for each visit.
#[derive(Default)]
pub(super) struct Index {
    dirs: HashMap<PathBuf, (std::time::SystemTime, Vec<PathBuf>)>,
}
fn supported(path: &Path) -> bool {
    media::is_video(path)
        || path
            .extension()
            .and_then(|x| x.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "jpg" | "jpeg" | "arw" | "hif" | "heif" | "heic"
                )
            })
}
impl Index {
    pub(super) fn list(
        &mut self,
        root: &Path,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<(PathBuf, fs::Metadata)>, String> {
        let mut stack = vec![root.to_owned()];
        let mut result = Vec::new();
        let mut next = HashMap::new();
        while let Some(dir) = stack.pop() {
            if cancelled() {
                return Err("图库已切换".into());
            }
            let md = match fs::symlink_metadata(&dir) {
                Ok(md) => md,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(err(e)),
            };
            if !md.is_dir() || media::unsafe_link(&md) {
                continue;
            }
            let modified = md.modified().ok();
            let cached = self
                .dirs
                .remove(&dir)
                .filter(|(stamp, _)| Some(*stamp) == modified);
            let mut children = Vec::new();
            // Windows directory enumeration already returns metadata; avoid
            // a second file-system round trip for every item on a cold scan.
            type Entry = std::io::Result<(PathBuf, std::io::Result<fs::Metadata>)>;
            let entries: Box<dyn Iterator<Item = Entry>> = if let Some((_, paths)) = cached {
                Box::new(paths.into_iter().map(|p| {
                    let meta = fs::symlink_metadata(&p);
                    Ok((p, meta))
                }))
            } else {
                Box::new(
                    fs::read_dir(&dir)
                        .map_err(err)?
                        .map(|e| e.map(|entry| (entry.path(), entry.metadata()))),
                )
            };
            for entry in entries {
                let (path, metadata) = entry.map_err(err)?;
                let path = &path;
                if cancelled() {
                    return Err("图库已切换".into());
                }
                let metadata = match metadata {
                    Ok(md) => md,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(err(e)),
                };
                if media::unsafe_link(&metadata) {
                    continue;
                }
                children.push(path.clone());
                if metadata.is_dir() {
                    if !path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .starts_with(".alphadrop-index-")
                    {
                        stack.push(path.clone());
                    }
                } else if metadata.is_file() && supported(path) {
                    result.push((path.clone(), metadata));
                }
            }
            if let Some(stamp) = modified {
                next.insert(dir, (stamp, children));
            }
        }
        self.dirs = next;
        Ok(result)
    }
}

#[tauri::command]
pub(super) async fn original(
    app: AppHandle,
    token: String,
    group: usize,
    windows_raw: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    static LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _permit = LIMIT.acquire().await.map_err(err)?;
    let paths = photo_paths(&app, &token, group)?;
    blocking(move || {
        let mut reason = "没有可用原图".to_owned();
        for path in paths {
            engine::no_links(&path)?;
            if windows_raw.unwrap_or(false) {
                if !path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("arw"))
                {
                    continue;
                }
                #[cfg(windows)]
                return crate::wic::decode_raw(&path).map(tauri::ipc::Response::new);
                #[cfg(not(windows))]
                return Err("仅 Windows 支持系统 RAW 解码".into());
            }
            match media::original(&path) {
                Ok(bytes) => return Ok(tauri::ipc::Response::new(bytes)),
                Err(e) => reason = e,
            }
        }
        Err(reason)
    })
    .await
}

pub(super) fn video_path(app: &AppHandle, token: &str, group: usize) -> Result<PathBuf, String> {
    let path = if token.starts_with("library-") {
        photo_paths(app, token, group)?.into_iter().next()
    } else {
        lookup(app, token)?
            .items
            .iter()
            .filter(|i| i.group == group)
            .flat_map(|i| &i.sources)
            .find(|m| m.kind == "video")
            .map(|m| m.path.clone())
    }
    .filter(|p| media::is_video(p))
    .ok_or("未找到视频")?;
    engine::no_links(&path)?;
    if !path.is_file() {
        return Err("视频已移动，请刷新".into());
    }
    Ok(path)
}

#[tauri::command]
pub(super) async fn play_video(app: AppHandle, token: String, group: usize) -> Result<(), String> {
    let path = video_path(&app, &token, group)?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: usize,
                action: *const u16,
                file: *const u16,
                params: *const u16,
                dir: *const u16,
                show: i32,
            ) -> isize;
        }
        let path = path.to_string_lossy();
        let path = if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{rest}")
        } else {
            path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
        };
        let file: Vec<u16> = std::ffi::OsStr::new(&path)
            .encode_wide()
            .chain([0])
            .collect();
        let open: Vec<u16> = "open\0".encode_utf16().collect();
        let result = unsafe {
            ShellExecuteW(
                0,
                open.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result <= 32 {
            return Err("无法播放，请检查默认视频播放器".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    Err("仅支持 Windows".into())
}
#[tauri::command]
pub(super) async fn thumbnail_cache(app: AppHandle, clear: bool) -> Result<u64, String> {
    if clear {
        app.state::<Session>().previews.clear();
    }
    let base = data(&app)?.join("thumbnail-cache");
    blocking(move || crate::thumb_cache::manage(&base, clear)).await
}

#[test]
fn index_reuses_listing_but_refreshes_file_metadata() {
    let temp = tempfile::tempdir().unwrap();
    let video = temp.path().join("clip.MTS");
    fs::write(&video, b"clip").unwrap();
    fs::write(temp.path().join("other.XML"), b"ignore").unwrap();
    let mut index = Index::default();
    let list = index.list(temp.path(), || false).unwrap();
    assert_eq!(list.len(), 1);
    fs::write(video, b"longer").unwrap();
    assert_eq!(index.list(temp.path(), || false).unwrap()[0].1.len(), 6);
    assert!(index.list(temp.path(), || true).is_err());
}

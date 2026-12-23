//! A short-lived, single-use receipt for manual removals. No client paths,
//! no global Shell undo, and no dependency on a later directory scan.
use super::*;
use std::{
    fs::File,
    io::{Read, Seek},
    time::{Duration, Instant},
};

const EXPIRED: &str = "撤销已过期，请从恢复文件夹或回收站找回";
const CHANGED: &str = "原目录或恢复文件已变化";
const OCCUPIED: &str = "原位置已有同名文件，未覆盖";
const TTL: Duration = Duration::from_secs(60);

#[derive(PartialEq, Eq, Debug, Clone)]
pub(in crate::app) struct FolderId(u64, u64, u64);

#[cfg(windows)]
pub(super) fn folder_id(folder: &Path) -> Result<FolderId, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
        },
    };
    engine::no_links(folder)?;
    let dir = fs::OpenOptions::new()
        .access_mode(0x80)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(folder)
        .map_err(err)?;
    if !dir.metadata().map_err(err)?.is_dir() {
        return Err(CHANGED.into());
    }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(dir.as_raw_handle()), &mut info) }.map_err(err)?;
    Ok(FolderId(
        info.dwVolumeSerialNumber as u64,
        (info.nFileIndexHigh as u64) << 32 | info.nFileIndexLow as u64,
        (info.ftCreationTime.dwHighDateTime as u64) << 32
            | info.ftCreationTime.dwLowDateTime as u64,
    ))
}
#[cfg(not(windows))]
pub(super) fn folder_id(folder: &Path) -> Result<FolderId, String> {
    use std::os::unix::fs::MetadataExt;
    engine::no_links(folder)?;
    let md = fs::metadata(folder).map_err(err)?;
    Ok(FolderId(md.dev(), md.ino(), 0))
}

#[derive(Debug)]
pub(in crate::app) struct Entry {
    target: PathBuf,
    folder: FolderId,
    file: File,
    stamp: String,
    card: Option<Card>,
}

impl Entry {
    // Hold the exact object, including across a Windows recycle rename. Allow
    // deletion, deny writes. Never look for an item by its display name.
    fn open(path: &Path) -> Result<File, String> {
        regular_file(path)?;
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1 | 4);
        }
        options.open(path).map_err(err)
    }

    pub(super) fn library(checked: &CheckedFile) -> Result<Self, String> {
        let file = Self::open(&checked.path)?;
        if engine::stamp(&file)? != checked.stamp {
            return Err(CHANGED.into());
        }
        Ok(Self {
            folder: folder_id(checked.path.parent().ok_or(CHANGED)?)?,
            target: checked.path.clone(),
            file,
            stamp: checked.stamp.clone(),
            card: None,
        })
    }

    pub(super) fn source(
        target: &Path,
        folder: FolderId,
        saved: &Path,
        card: &Card,
    ) -> Result<Self, String> {
        let file = Self::open(saved)?;
        Ok(Self {
            target: target.into(),
            folder,
            stamp: engine::stamp(&file)?,
            file,
            card: Some(card.clone()),
        })
    }

    fn check(&self) -> Result<(), String> {
        if folder_id(self.target.parent().ok_or(CHANGED)?)? != self.folder
            || engine::stamp(&self.file)? != self.stamp
        {
            return Err(CHANGED.into());
        }
        if self.target.try_exists().map_err(err)? {
            return Err(OCCUPIED.into());
        }
        engine::no_links(&self.target)
    }

    fn restore(&mut self) -> Result<(), String> {
        self.check()?;
        let parent = self.target.parent().ok_or(CHANGED)?;
        let modified = self.file.metadata().map_err(err)?.modified().map_err(err)?;
        self.file.rewind().map_err(err)?;
        let mut out = tempfile::Builder::new()
            .prefix(".alphadrop-undo-")
            .tempfile_in(parent)
            .map_err(err)?;
        let mut hash = blake3::Hasher::new();
        let mut buf = vec![0; 512 * 1024];
        loop {
            let n = self.file.read(&mut buf).map_err(err)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            out.write_all(&buf[..n]).map_err(err)?;
        }
        out.as_file().sync_all().map_err(err)?;
        let mut verify = blake3::Hasher::new();
        verify
            .update_reader(out.reopen().map_err(err)?)
            .map_err(err)?;
        if hash.finalize() != verify.finalize() {
            return Err("恢复文件校验失败".into());
        }
        out.as_file().set_modified(modified).map_err(err)?;
        self.check()?;
        // Atomic no-replace even if another program creates the same name now.
        out.persist_noclobber(&self.target).map_err(err)?;
        Ok(())
    }
}

pub(in crate::app) struct Receipt {
    id: String,
    created: Instant,
    files: Vec<Entry>,
}
pub(super) fn remember(session: &Session, files: Vec<Entry>) -> Option<String> {
    if files.is_empty() {
        return None;
    }
    let id = format!("undo-{}", session.seq.fetch_add(1, Ordering::Relaxed));
    let slot = &session.undo;
    *slot.lock().ok()? = Some(Receipt {
        id: id.clone(),
        created: Instant::now(),
        files,
    });
    let weak = Arc::downgrade(slot);
    let key = id.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TTL).await;
        if let Some(slot) = weak.upgrade() {
            if let Ok(mut guard) = slot.lock() {
                if guard.as_ref().is_some_and(|r| r.id == key) {
                    guard.take();
                }
            }
        }
    });
    Some(id)
}

#[derive(Serialize)]
pub(in crate::app) struct Restored {
    restored: usize,
    skipped: usize,
    error: Option<String>,
}

fn take(slot: &mut Option<Receipt>, id: &str) -> Result<Receipt, String> {
    if !slot
        .as_ref()
        .is_some_and(|r| r.id == id && r.created.elapsed() < TTL)
    {
        return Err(EXPIRED.into());
    }
    slot.take().ok_or_else(|| EXPIRED.into())
}

#[tauri::command]
pub(in crate::app) async fn undo_removal(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Restored, String> {
    if window.label() != "main" {
        return Err(EXPIRED.into());
    }
    let job = Job::start(&app)?;
    blocking(move || {
        let session = app.state::<Session>();
        let mut receipt = take(&mut *session.undo.lock().map_err(err)?, &id)?;
        let card = receipt.files.first().and_then(|f| f.card.as_ref());
        let library = card.is_none();
        if let Some(card) = card {
            let present = if card.id.starts_with("volume:") {
                !session.local_only
                    && device::volumes()?
                        .iter()
                        .any(|c| c.id == card.id && c.root == card.root)
            } else {
                device::local(card.root.clone())
                    .is_ok_and(|c| c.id == card.id && c.root == card.root)
            };
            if !present
                || receipt
                    .files
                    .iter()
                    .any(|e| !engine::within(&e.target, &card.root))
            {
                return Err("原存储卡或目录不可用".into());
            }
        }
        let total = receipt.files.len();
        let mut result = Restored {
            restored: 0,
            skipped: 0,
            error: None,
        };
        let mut progress = Progress::new(&app, &id, total);
        for (index, entry) in receipt.files.iter_mut().enumerate() {
            if let Err(reason) = entry.restore() {
                result.skipped += 1;
                result.error.get_or_insert(reason);
            } else {
                result.restored += 1;
            }
            progress.update(index + 1, &entry.target);
        }
        if let Ok(mut cache) = session.index.lock() {
            cache.clear();
        }
        if !library {
            *session.plan.lock().map_err(err)? = None;
        }
        drop(job);
        let _ = app.emit_to("main", "photo-removed", (library, false, None::<String>));
        Ok(result)
    })
    .await
}

#[derive(Clone, Serialize)]
struct Step<'a> {
    id: &'a str,
    done: usize,
    total: usize,
    name: String,
}

pub(super) struct Progress<'a> {
    app: &'a AppHandle,
    id: &'a str,
    total: usize,
    last: Option<Instant>,
}
impl<'a> Progress<'a> {
    pub(super) fn new(app: &'a AppHandle, id: &'a str, total: usize) -> Self {
        Self {
            app,
            id,
            total,
            last: None,
        }
    }
    pub(super) fn update(&mut self, done: usize, path: &Path) {
        if done < self.total
            && self
                .last
                .is_some_and(|last| last.elapsed() < Duration::from_millis(100))
        {
            return;
        }
        self.last = Some(Instant::now());
        let (app, id, total) = (self.app, self.id, self.total);
        let _ = app.emit_to(
            "main",
            "removal-progress",
            Step {
                id,
                done,
                total,
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restores_exact_moved_file_without_overwrite_or_replay() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("same.JPG");
        fs::write(&path, b"original").unwrap();
        let file = CheckedFile {
            stamp: engine::photo_stamp(&path).unwrap(),
            path: path.clone(),
        };
        let entry = Entry::library(&file).unwrap();
        let bin = temp.path().join("moved");
        fs::rename(&path, &bin).unwrap();
        let mut slot = Some(Receipt {
            id: "one".into(),
            created: Instant::now(),
            files: vec![entry],
        });
        assert!(take(&mut slot, "two").is_err());
        let mut receipt = take(&mut slot, "one").unwrap();
        assert!(take(&mut slot, "one").is_err());
        fs::write(&path, b"new").unwrap();
        assert!(receipt.files[0].restore().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"new");
        fs::remove_file(&path).unwrap();
        receipt.files[0].restore().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read(bin).unwrap(), b"original");
        receipt.created = Instant::now() - TTL;
        assert!(take(&mut Some(receipt), "one").is_err());
    }

    #[test]
    fn refuses_replaced_parent_even_at_same_path() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("photos");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("one.JPG");
        fs::write(&path, b"synthetic").unwrap();
        let mut entry = Entry::library(&CheckedFile {
            stamp: engine::photo_stamp(&path).unwrap(),
            path: path.clone(),
        })
        .unwrap();
        // Move the open file to the simulated bin before replacing the now empty directory.
        fs::rename(&path, temp.path().join("bin.JPG")).unwrap();
        fs::rename(&dir, temp.path().join("elsewhere")).unwrap();
        fs::create_dir(&dir).unwrap();
        assert!(entry.restore().is_err());
        assert!(!path.exists());
    }
}

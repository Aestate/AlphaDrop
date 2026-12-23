//! Best-effort, versioned thumbnail cache. The caller must run engine::no_links
//! before calling this function, including on cache hits. `cache_dir` must be
//! the application's dedicated local data directory, never a media directory.
use std::{
    collections::HashMap,
    fs::{self, File, Metadata},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MAGIC: &[u8; 8] = b"ADTHMB01";
const HEADER: usize = 80;
const MAX_ENTRY: u64 = 8 * 1024 * 1024;
const BUDGET: u64 = 256 * 1024 * 1024;
const TARGET: u64 = 192 * 1024 * 1024;

/// Returns the same orientation-corrected JPEG produced by media::thumbnail.
/// Cache errors never prevent decoding the original file.
pub fn thumbnail(cache_dir: &Path, path: &Path) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    if crate::media::is_video(path) {
        return thumbnail_with(cache_dir, path, |path| {
            // Some unsupported XAVC profiles stall inside Media Foundation before
            // it can return an error. Only use it for builds without libmpv.
            if crate::app::mpv::available() {
                crate::app::mpv::thumbnail(path)
            } else {
                crate::video::thumbnail(path)
            }
        });
    }
    thumbnail_with(cache_dir, path, crate::media::thumbnail)
}

fn thumbnail_with(
    cache_dir: &Path,
    path: &Path,
    decode: impl FnOnce(&Path) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    let key = fingerprint(path);
    let dir = cache_dir.join("thumbnails-v1");
    if let Some(key) = key {
        if safe_directory(&dir) {
            if let Some(bytes) = read(&dir.join(filename(&key)), &key) {
                return Ok(bytes);
            }
        }
    }
    let bytes = decode(path)?;
    if let Some(key) = key {
        // Do not associate an image decoded during replacement/editing with
        // the metadata of the previous source file.
        if fingerprint(path) == Some(key) && bytes.len() as u64 <= MAX_ENTRY {
            let _ = save(&dir, &key, &bytes);
        }
    }
    Ok(bytes)
}

// The viewer can be closed and reopened without re-encoding recently seen
// images. Full previews stay in RAM only, separately from the thumbnail files.
#[derive(Default)]
pub(crate) struct PreviewCache {
    entries: Mutex<std::collections::VecDeque<([u8; 32], Vec<u8>)>>,
}

impl PreviewCache {
    const LIMIT: usize = 24 * 1024 * 1024;

    pub(crate) fn clear(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }

    // Caller first resolves the current token, source path and link checks.
    pub(crate) fn get(
        &self,
        path: &Path,
        decode: impl FnOnce(&Path) -> Result<Vec<u8>, String>,
    ) -> Result<Vec<u8>, String> {
        let Some(key) = fingerprint(path) else { return decode(path) };
        if let Ok(mut entries) = self.entries.lock() {
            if let Some(i) = entries.iter().position(|(k, _)| k == &key) {
                let entry = entries.remove(i).unwrap();
                let bytes = entry.1.clone();
                entries.push_front(entry);
                return Ok(bytes);
            }
        }
        // Do not serialize unrelated reads or trust results across a replacement.
        let bytes = decode(path)?;
        if bytes.len() <= Self::LIMIT && fingerprint(path) == Some(key) {
            if let Ok(mut entries) = self.entries.lock() {
                entries.retain(|(k, _)| k != &key);
                let mut total = entries.iter().map(|(_, b)| b.len()).sum::<usize>() + bytes.len();
                while total > Self::LIMIT || entries.len() >= 32 {
                    if let Some((_, old)) = entries.pop_back() {
                        total -= old.len();
                    } else {
                        break;
                    }
                }
                entries.push_front((key, bytes.clone()));
            }
        }
        Ok(bytes)
    }
}

fn fingerprint(path: &Path) -> Option<[u8; 32]> {
    let file = File::open(path).ok()?;
    let md = file.metadata().ok()?;
    if !md.is_file() {
        return None;
    }
    let mut h = blake3::Hasher::new();
    h.update(b"alphadrop-oriented-thumbnail-v1\0");
    // encoded_bytes preserves non-Unicode file names without lossy collisions.
    let path_bytes = path.as_os_str().as_encoded_bytes();
    h.update(&(path_bytes.len() as u64).to_le_bytes());
    h.update(path_bytes);
    // The same volume, file ID, byte count and nanosecond timestamp used by the import engine.
    h.update(crate::engine::stamp(&file).ok()?.as_bytes());
    if let Ok(created) = md.created() {
        hash_time(&mut h, created);
    }
    Some(*h.finalize().as_bytes())
}

fn hash_time(h: &mut blake3::Hasher, time: SystemTime) {
    let (sign, d) = match time.duration_since(UNIX_EPOCH) {
        Ok(d) => (0u8, d),
        Err(e) => (1, e.duration()),
    };
    h.update(&[sign]);
    h.update(&d.as_secs().to_le_bytes());
    h.update(&d.subsec_nanos().to_le_bytes());
}

fn filename(key: &[u8; 32]) -> String {
    format!("{}.bin", blake3::Hash::from(*key).to_hex())
}

fn plain(md: &Metadata) -> bool {
    if md.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

fn safe_directory(dir: &Path) -> bool {
    // Also reject linked ancestors of the supplied application directory.
    dir.ancestors().all(|p| {
        p.as_os_str().is_empty()
            || fs::symlink_metadata(p)
                .map(|m| plain(&m) && m.is_dir())
                .unwrap_or(false)
    })
}

fn read(path: &Path, key: &[u8; 32]) -> Option<Vec<u8>> {
    let md = fs::symlink_metadata(path).ok()?;
    if !plain(&md)
        || !md.is_file()
        || md.len() < HEADER as u64
        || md.len() > HEADER as u64 + MAX_ENTRY
    {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let mut header = [0u8; HEADER];
    file.read_exact(&mut header).ok()?;
    if &header[..8] != MAGIC || &header[8..40] != key {
        return None;
    }
    let len = u64::from_le_bytes(header[72..80].try_into().ok()?);
    if len > MAX_ENTRY || len + HEADER as u64 != md.len() {
        return None;
    }
    let mut bytes = vec![0; len as usize];
    file.read_exact(&mut bytes).ok()?;
    if blake3::hash(&bytes).as_bytes() != &header[40..72] {
        return None;
    }
    Some(bytes)
}

pub(crate) fn manage(root: &Path, clear: bool) -> Result<u64, String> {
    let dir = root.join("thumbnails-v1");
    let mut usages = USAGE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|e| e.to_string())?;
    if !dir.exists() {
        return Ok(0);
    }
    if !safe_directory(&dir) {
        return Err("缓存目录不可用".into());
    }
    let mut size = 0;
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(key) = name.to_str().and_then(|s| s.strip_suffix(".bin")) else {
            continue;
        };
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let path = entry.path();
        let Ok(md) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !md.is_file() || !plain(&md) {
            continue;
        }
        if clear {
            fs::remove_file(path).map_err(|e| e.to_string())?;
        } else {
            size += md.len();
        }
    }
    if clear {
        usages.remove(&dir);
    }
    Ok(size)
}

struct Usage {
    bytes: u64,
    writes: u32,
    scanned: Instant,
}
static USAGE: OnceLock<Mutex<HashMap<PathBuf, Usage>>> = OnceLock::new();

fn save(dir: &Path, key: &[u8; 32], bytes: &[u8]) -> Result<(), ()> {
    // Serialize writers/collection, but never hold this lock while decoding or
    // reading a cache hit. Poisoning simply disables cache writes.
    let mut usages = USAGE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| ())?;
    for ancestor in dir.ancestors().filter(|p| !p.as_os_str().is_empty()) {
        match fs::symlink_metadata(ancestor) {
            Ok(md) if plain(&md) && md.is_dir() => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(()),
        }
    }
    fs::create_dir_all(dir).map_err(|_| ())?;
    if !safe_directory(dir) {
        return Err(());
    }
    let usage = usages.entry(dir.to_owned()).or_insert_with(|| Usage {
        bytes: BUDGET + 1,
        writes: 0,
        scanned: Instant::now(),
    });
    if usage.bytes > BUDGET
        || usage.writes >= 2048
        || usage.scanned.elapsed() >= Duration::from_secs(300)
    {
        usage.bytes = collect(dir)?;
        usage.writes = 0;
        usage.scanned = Instant::now();
    }
    if usage.bytes > BUDGET {
        return Err(());
    }
    let dest = dir.join(filename(key));
    let previous = fs::symlink_metadata(&dest)
        .ok()
        .filter(|m| plain(m) && m.is_file())
        .map(|m| m.len())
        .unwrap_or(0);
    let mut tmp = tempfile::Builder::new()
        .prefix("thumb-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(|_| ())?;
    tmp.write_all(MAGIC).map_err(|_| ())?;
    tmp.write_all(key).map_err(|_| ())?;
    tmp.write_all(blake3::hash(bytes).as_bytes())
        .map_err(|_| ())?;
    tmp.write_all(&(bytes.len() as u64).to_le_bytes())
        .map_err(|_| ())?;
    tmp.write_all(bytes).map_err(|_| ())?;
    tmp.persist(&dest).map_err(|_| ())?;
    usage.bytes = usage
        .bytes
        .saturating_sub(previous)
        .saturating_add(HEADER as u64 + bytes.len() as u64);
    usage.writes += 1;
    if usage.bytes > BUDGET {
        usage.bytes = collect(dir)?;
        usage.writes = 0;
        usage.scanned = Instant::now();
    }
    Ok(())
}

// FIFO by write time avoids metadata writes on every hit. Collect in batches
// down to TARGET; do not scan the directory on ordinary preview requests.
fn collect(dir: &Path) -> Result<u64, ()> {
    let mut entries = Vec::new();
    let mut total = 0u64;
    for entry in fs::read_dir(dir).map_err(|_| ())? {
        let Ok(entry) = entry else { continue };
        // On Windows directory enumeration already returned size, attributes
        // and timestamps. DirEntry::metadata does not follow symlinks.
        let Ok(md) = entry.metadata() else {
            continue;
        };
        if !plain(&md) || !md.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let modified = md.modified().unwrap_or(UNIX_EPOCH);
        if name.starts_with("thumb-") && name.ends_with(".tmp") {
            if modified.elapsed().unwrap_or_default() > Duration::from_secs(3600) {
                let _ = fs::remove_file(entry.path());
            }
        } else if name.len() == 68
            && name.ends_with(".bin")
            && name.as_bytes()[..64].iter().all(|b| b.is_ascii_hexdigit())
        {
            total = total.saturating_add(md.len());
            entries.push((modified, entry.path(), md.len()));
        }
    }
    if total > BUDGET {
        entries.sort_unstable_by_key(|e| e.0);
        for (_, path, size) in entries {
            if total <= TARGET {
                break;
            }
            if fs::remove_file(path).is_ok() {
                total = total.saturating_sub(size);
            }
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("synthetic.jpg");
        fs::write(&source, b"synthetic source").unwrap();
        let cache = root.path().join("app-data");
        (root, source, cache)
    }
    #[cfg(windows)]
    #[test]
    fn video_uses_real_decoded_frame_and_persistent_cache() {
        let temp = tempfile::tempdir().unwrap();
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/sunset.mp4")
            .canonicalize()
            .unwrap();
        let jpeg = thumbnail(temp.path(), &path).unwrap();
        let image = image::load_from_memory(&jpeg).unwrap().to_rgb8();
        assert_eq!(image.dimensions(), (320, 180));
        let sky = image.get_pixel(10, 10).0;
        let water = image.get_pixel(10, 170).0;
        assert!(
            sky[0] > 170 && sky[2] < 90 && water[0] < 100,
            "frame orientation or channels incorrect: {sky:?} / {water:?}"
        );
        assert_eq!(
            thumbnail_with(temp.path(), &path, |_| panic!("second decode")).unwrap(),
            jpeg
        );
    }

    #[test]
    fn cache_clear_only_removes_cache_files() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("thumbnails-v1");
        fs::create_dir(&dir).unwrap();
        let other = dir.join("keep.bin");
        fs::write(&other, b"keep").unwrap();
        let ours = dir.join(filename(&[1; 32]));
        fs::write(&ours, b"cached").unwrap();
        assert_eq!(manage(temp.path(), false).unwrap(), 6);
        assert_eq!(manage(temp.path(), true).unwrap(), 0);
        assert_eq!(fs::read(other).unwrap(), b"keep");
        assert!(!ours.exists());
    }
    #[test]
    fn viewer_preview_reuses_only_unchanged_files() {
        let (_root, source, _) = setup();
        let cache = PreviewCache::default();
        cache.get(&source, |_| Ok(vec![7])).unwrap();
        assert_eq!(cache.get(&source, |_| panic!("unexpected decode")).unwrap(), vec![7]);
        fs::write(&source, b"different").unwrap();
        cache.get(&source, |p| {
            fs::write(p, b"replaced mid-decode").unwrap();
            Ok(vec![8])
        }).unwrap();
        assert_eq!(cache.get(&source, |_| Ok(vec![9])).unwrap(), vec![9]);
        cache.clear();
        assert!(cache.get(&source, |_| Err("decode error".into())).is_err());
        assert_eq!(cache.get(&source, |_| Ok(vec![10])).unwrap(), vec![10]);
    }

    #[test]
    fn viewer_cache_is_bounded_and_promotes_hits() {
        let (root, source, _) = setup();
        let cache = PreviewCache::default();
        cache.get(&source, |_| Ok(vec![1])).unwrap();
        for i in 0..32 {
            let p = root.path().join(i.to_string());
            fs::write(&p, b"photo").unwrap();
            cache.get(&p, |_| Ok(vec![2])).unwrap();
            cache.get(&source, |_| panic!("hot item evicted")).unwrap();
        }
        assert_eq!(cache.entries.lock().unwrap().len(), 32);
        let large = root.path().join("large");
        fs::write(&large, b"large").unwrap();
        cache.get(&large, |_| Ok(vec![0; PreviewCache::LIMIT])).unwrap();
        assert_eq!(cache.entries.lock().unwrap().len(), 1);
    }

    #[test]
    fn cache_inventory_counts_only_regular_entries() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(filename(&[1; 32])), [0; 57]).unwrap();
        fs::write(dir.path().join(filename(&[2; 32])), [0; 19]).unwrap();
        fs::create_dir(dir.path().join(filename(&[3; 32]))).unwrap();
        fs::write(dir.path().join("other.bin"), [0; 100]).unwrap();
        assert_eq!(collect(dir.path()), Ok(76));
    }
    #[test]
    fn hit_avoids_decoder() {
        let (_root, source, cache) = setup();
        let expected = vec![0xff, 0xd8, 1, 2, 0xff, 0xd9];
        assert_eq!(
            thumbnail_with(&cache, &source, |_| Ok(expected.clone())).unwrap(),
            expected
        );
        assert_eq!(
            thumbnail_with(&cache, &source, |_| panic!("cache miss")).unwrap(),
            expected
        );
    }
    #[test]
    fn changed_source_invalidates_entry() {
        let (_root, source, cache) = setup();
        thumbnail_with(&cache, &source, |_| Ok(vec![1])).unwrap();
        fs::write(&source, b"changed source with different length").unwrap();
        assert_eq!(
            thumbnail_with(&cache, &source, |_| Ok(vec![2])).unwrap(),
            vec![2]
        );
    }
    #[test]
    fn same_size_with_subsecond_mtime_change_invalidates_entry() {
        let (_root, source, cache) = setup();
        let original = File::open(&source)
            .unwrap()
            .metadata()
            .unwrap()
            .modified()
            .unwrap();
        thumbnail_with(&cache, &source, |_| Ok(vec![1])).unwrap();
        let before = fingerprint(&source).unwrap();
        File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_modified(original + Duration::from_millis(10))
            .unwrap();
        assert_ne!(fingerprint(&source).unwrap(), before);
        assert_eq!(
            thumbnail_with(&cache, &source, |_| Ok(vec![2])).unwrap(),
            vec![2]
        );
    }
    #[test]
    fn corrupted_entry_falls_back_and_is_repaired() {
        let (_root, source, cache) = setup();
        thumbnail_with(&cache, &source, |_| Ok(vec![1, 2, 3])).unwrap();
        let entry = cache
            .join("thumbnails-v1")
            .join(filename(&fingerprint(&source).unwrap()));
        let mut bytes = fs::read(&entry).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(&entry, bytes).unwrap();
        assert_eq!(
            thumbnail_with(&cache, &source, |_| Ok(vec![4])).unwrap(),
            vec![4]
        );
        assert_eq!(
            thumbnail_with(&cache, &source, |_| panic!("repair failed")).unwrap(),
            vec![4]
        );
    }
    #[test]
    fn unusable_cache_does_not_break_preview() {
        let (_root, source, cache) = setup();
        fs::write(&cache, b"not a directory").unwrap();
        assert_eq!(
            thumbnail_with(&cache, &source, |_| Ok(vec![7])).unwrap(),
            vec![7]
        );
    }
}

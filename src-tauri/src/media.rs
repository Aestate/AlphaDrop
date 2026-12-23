//! Read-only media discovery. No image pixel decoding occurs during scanning.
use crate::model::{Card, Media, Profile};
use chrono::{DateTime, FixedOffset, Local, NaiveDateTime, TimeZone, Utc};
use image::{GenericImageView, ImageEncoder};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Cursor, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

const META_LIMIT: usize = 8 * 1024 * 1024;
const PREVIEW_LIMIT: usize = 32 * 1024 * 1024;
const ORIGINAL_LIMIT: u64 = 64 * 1024 * 1024;
const RAW_SCAN_LIMIT: u64 = 512 * 1024 * 1024;

fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}
/// Sony XML M01 and proxy S03 suffixes refer to the unsuffixed main clip.
pub fn primary_stem(path: &Path) -> String {
    let s = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_uppercase();
    let b = s.as_bytes();
    if b.len() > 3
        && matches!(b[b.len() - 3], b'M' | b'S')
        && b[b.len() - 2..].iter().all(u8::is_ascii_digit)
    {
        s[..s.len() - 3].into()
    } else {
        s
    }
}
fn prefix(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|e| format!("{}: {e}", path.display()))?
        .take(limit as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}
pub(crate) fn walk(
    dir: &Path,
    cancel: &AtomicBool,
    mut visit: impl FnMut(PathBuf, fs::Metadata),
) -> Result<(), String> {
    // Refuse symlinks/reparse directories, including the scan root.
    let md = match fs::symlink_metadata(dir) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    if unsafe_link(&md) {
        return Err(format!("不扫描链接目录: {}", dir.display()));
    }
    let mut dirs = vec![dir.to_owned()];
    while let Some(dir) = dirs.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消扫描".into());
        }
        for entry in fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            if cancel.load(Ordering::Relaxed) {
                return Err("已取消扫描".into());
            }
            let entry = entry.map_err(|e| e.to_string())?;
            let p = entry.path();
            let md = entry.metadata().map_err(|e| e.to_string())?;
            if unsafe_link(&md) {
                continue;
            }
            if md.is_dir() {
                dirs.push(p);
            } else if md.is_file() {
                visit(p, md);
            }
        }
    }
    Ok(())
}
fn walk_card(
    root: &Path,
    relative: &str,
    cancel: &AtomicBool,
    output: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let mut p = root.to_path_buf();
    // Check intermediate PRIVATE/M4ROOT components too, not just CLIP/SUB.
    for part in std::iter::once(None).chain(Path::new(relative).components().map(Some)) {
        if let Some(part) = part {
            p.push(part.as_os_str());
        }
        match fs::symlink_metadata(&p) {
            Ok(md) if unsafe_link(&md) => return Err(format!("不扫描链接目录: {}", p.display())),
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.to_string()),
        }
    }
    walk(&p, cancel, |path, _| output.push(path))
}
pub(crate) fn unsafe_link(md: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        md.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        md.file_type().is_symlink()
    }
}
fn local_date(s: &str, offset: Option<&str>) -> Option<DateTime<FixedOffset>> {
    let naive = NaiveDateTime::parse_from_str(s.trim_matches('\0'), "%Y:%m:%d %H:%M:%S").ok()?;
    if let Some(offset) = offset {
        return DateTime::parse_from_str(
            &format!(
                "{} {}",
                naive.format("%Y-%m-%d %H:%M:%S"),
                offset.trim_matches('\0')
            ),
            "%Y-%m-%d %H:%M:%S %:z",
        )
        .ok();
    }
    // Offset-less camera EXIF is wall time in the computer's local zone.
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|d| d.fixed_offset())
}
fn exif_time(path: &Path) -> Option<DateTime<FixedOffset>> {
    let mut file = File::open(path).ok()?;
    let mut bytes = Vec::new();
    for limit in [64 * 1024, 512 * 1024, META_LIMIT] {
        let remaining = limit - bytes.len();
        let read = file
            .by_ref()
            .take(remaining as u64)
            .read_to_end(&mut bytes)
            .ok()?;
        if let Some(t) = exif_buffer_time(&bytes) {
            return Some(t);
        }
        if read < remaining {
            break;
        }
    }
    None
}
fn exif_buffer_time(bytes: &[u8]) -> Option<DateTime<FixedOffset>> {
    let exif = exif::Reader::new()
        .read_from_container(&mut Cursor::new(bytes))
        .ok()?;
    let text = |tag| {
        exif.get_field(tag, exif::In::PRIMARY)
            .and_then(|f| match &f.value {
                exif::Value::Ascii(v) => v.first().and_then(|v| std::str::from_utf8(v).ok()),
                _ => None,
            })
    };
    [
        (exif::Tag::DateTimeOriginal, exif::Tag::OffsetTimeOriginal),
        (exif::Tag::DateTimeDigitized, exif::Tag::OffsetTimeDigitized),
    ]
    .into_iter()
    .find_map(|(date, offset)| local_date(text(date)?, text(offset)))
}
fn xml_time(path: &Path) -> Option<DateTime<FixedOffset>> {
    if fs::metadata(path).ok()?.len() > 1024 * 1024 {
        return None;
    }
    let bytes = prefix(path, 1024 * 1024).ok()?;
    let mut reader = quick_xml::Reader::from_reader(bytes.as_slice());
    loop {
        match reader.read_event().ok()? {
            quick_xml::events::Event::Empty(e) | quick_xml::events::Event::Start(e)
                if e.local_name().as_ref() == b"CreationDate" =>
            {
                for a in e.attributes() {
                    let a = a.ok()?;
                    if a.key.as_ref() == b"value" {
                        return DateTime::parse_from_rfc3339(&a.unescape_value().ok()?).ok();
                    }
                }
            }
            quick_xml::events::Event::Eof => return None,
            _ => (),
        }
    }
}
fn mp4_time(path: &Path) -> Option<DateTime<FixedOffset>> {
    fn boxes(f: &mut File, start: u64, end: u64, depth: u8, budget: &mut usize) -> Option<u64> {
        if depth > 3 {
            return None;
        }
        let mut pos = start;
        while pos.checked_add(8)? <= end {
            if *budget == 0 {
                return None;
            }
            *budget -= 1;
            f.seek(SeekFrom::Start(pos)).ok()?;
            let mut h = [0u8; 8];
            f.read_exact(&mut h).ok()?;
            let size32 = u32::from_be_bytes(h[..4].try_into().ok()?);
            let (size, header) = if size32 == 1 {
                let mut b = [0; 8];
                f.read_exact(&mut b).ok()?;
                (u64::from_be_bytes(b), 16)
            } else if size32 == 0 {
                (end - pos, 8)
            } else {
                (size32 as u64, 8)
            };
            let next = pos.checked_add(size)?;
            if size < header || next > end {
                return None;
            }
            if &h[4..] == b"mvhd" {
                let mut v = [0; 4];
                f.read_exact(&mut v).ok()?;
                return match v[0] {
                    0 if size >= header + 8 => {
                        let mut b = [0; 4];
                        f.read_exact(&mut b).ok()?;
                        Some(u32::from_be_bytes(b) as u64)
                    }
                    1 if size >= header + 12 => {
                        let mut b = [0; 8];
                        f.read_exact(&mut b).ok()?;
                        Some(u64::from_be_bytes(b))
                    }
                    _ => None,
                };
            }
            if &h[4..] == b"moov" {
                if let Some(t) = boxes(f, pos + header, next, depth + 1, budget) {
                    return Some(t);
                }
            }
            pos = next;
        }
        None
    }
    let mut f = File::open(path).ok()?;
    let end = f.metadata().ok()?.len();
    let t = boxes(&mut f, 0, end, 0, &mut 100_000)?;
    if t == 0 {
        return None;
    }
    let unix = i64::try_from(t).ok()?.checked_sub(2_082_844_800)?;
    Utc.timestamp_opt(unix, 0)
        .single()
        .map(|t| t.with_timezone(&Local).fixed_offset())
}

pub fn is_video(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "mp4" | "mov" | "mts" | "m2ts" | "mxf" | "avi" | "mpg" | "mpeg" | "m4v"
    )
}

pub fn scan(card: &Card, profile: &Profile, cancel: &AtomicBool) -> Result<Vec<Media>, String> {
    scan_with_progress(card, profile, cancel, |_, _| {})
}
pub(crate) fn scan_with_progress(
    card: &Card,
    profile: &Profile,
    cancel: &AtomicBool,
    progress: impl Fn(u64, u64),
) -> Result<Vec<Media>, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消扫描".into());
    }
    let root_md = fs::symlink_metadata(&card.root).map_err(|e| format!("来源目录不可用: {e}"))?;
    if !root_md.is_dir() || unsafe_link(&root_md) {
        return Err("来源必须为普通目录".into());
    }
    let mut photos = Vec::new();
    let mut clips = Vec::new();
    let mut proxies = Vec::new();
    walk_card(&card.root, "DCIM", cancel, &mut photos)?;
    for dir in [
        "PRIVATE/M4ROOT/CLIP",
        "M4ROOT/CLIP",
        "PRIVATE/AVCHD/BDMV/STREAM",
        "AVCHD/BDMV/STREAM",
        "MP_ROOT",
        "XDROOT/Clip",
        "PRIVATE/XDROOT/Clip",
    ] {
        walk_card(&card.root, dir, cancel, &mut clips)?;
    }
    if profile.proxy {
        for dir in ["PRIVATE/M4ROOT/SUB", "M4ROOT/SUB"] {
            walk_card(&card.root, dir, cancel, &mut proxies)?;
        }
    }
    // Also accept an explicitly opened clip/DCIM directory, without recursively
    // searching unrelated local folders or treating proxies as primary clips.
    if card.id.starts_with("local:") {
        let leaf = card
            .root
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        match leaf.as_str() {
            "private" => {
                walk_card(&card.root, "AVCHD/BDMV/STREAM", cancel, &mut clips)?;
            }
            "m4root" | "xdroot" => walk_card(&card.root, "CLIP", cancel, &mut clips)?,
            "dcim" | "clip" | "stream" | "mp_root" => {
                walk_card(&card.root, "", cancel, &mut photos)?
            }
            "sub" => (),
            _ => {
                for entry in fs::read_dir(&card.root).map_err(|e| e.to_string())? {
                    let entry = entry.map_err(|e| e.to_string())?;
                    let md = entry.metadata().map_err(|e| e.to_string())?;
                    if md.is_file() && !unsafe_link(&md) && is_video(&entry.path()) {
                        clips.push(entry.path());
                    }
                }
            }
        }
    }
    let mut originals = Vec::new();
    for p in photos {
        if is_video(&p) || extension(&p) == "xml" {
            clips.push(p);
        } else {
            originals.push(p);
        }
    }
    let photos = originals;
    clips.sort();
    clips.dedup();
    let mut xmls: HashMap<String, Vec<PathBuf>> = HashMap::new();
    for p in &clips {
        if extension(p) == "xml" {
            xmls.entry(primary_stem(p)).or_default().push(p.clone());
        }
    }
    for candidates in xmls.values_mut() {
        candidates.sort();
    }
    let mut main_times = HashMap::new();
    let mut result = Vec::new();
    let mut pending = Vec::new();
    for p in photos {
        let kind = match extension(&p).as_str() {
            "arw" => "raw",
            "jpg" | "jpeg" => "jpg",
            "hif" | "heif" | "heic" => "heif",
            _ => continue,
        };
        pending.push((p, kind));
    }
    for p in &clips {
        if is_video(p) {
            pending.push((p.clone(), "video"));
        }
    }
    let total = pending.len() as u64;
    let mut last = std::time::Instant::now();
    progress(0, total);
    for (path, kind) in pending {
        if last.elapsed().as_millis() >= 160 {
            progress(result.len() as u64, total);
            last = std::time::Instant::now();
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消扫描".into());
        }
        let md = fs::metadata(&path).map_err(|e| e.to_string())?;
        let time = if kind == "video" {
            let xs = xmls.get(&primary_stem(&path));
            xs.into_iter()
                .flatten()
                .filter(|x| x.parent() == path.parent())
                .find_map(|x| xml_time(x))
                .map(|t| (t, "xml"))
                .or_else(|| mp4_time(&path).map(|t| (t, "mvhd")))
        } else {
            exif_time(&path).map(|t| (t, "exif"))
        };
        let (time, source) = match time {
            Some(t) => t,
            None => (
                DateTime::<Utc>::from(md.modified().map_err(|e| e.to_string())?)
                    .with_timezone(&Local)
                    .fixed_offset(),
                "mtime",
            ),
        };
        if kind == "video" {
            main_times
                .entry(primary_stem(&path))
                .or_insert_with(Vec::new)
                .push((path.parent().unwrap().to_owned(), time, source.to_string()));
        }
        result.push(Media {
            card: card.id.clone(),
            name: path.file_name().unwrap().to_string_lossy().into(),
            path,
            kind: kind.into(),
            size: md.len(),
            time,
            time_source: source.into(),
            readonly: md.permissions().readonly(),
        });
    }
    let companions = clips
        .into_iter()
        .filter(|p| profile.xml && extension(p) == "xml")
        .map(|p| (p, "xml"))
        .chain(
            proxies
                .into_iter()
                .filter(|p| extension(p) == "mp4")
                .map(|p| (p, "proxy")),
        );
    for (path, kind) in companions {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消扫描".into());
        }
        // Ambiguous or orphan companions are not imported as independent clips.
        if let Some(times) = main_times.get(&primary_stem(&path)) {
            let parent = path.parent().unwrap();
            let clip_parent = if kind == "proxy" {
                let base = if parent.starts_with(card.root.join("M4ROOT/SUB")) {
                    card.root.join("M4ROOT")
                } else {
                    card.root.join("PRIVATE/M4ROOT")
                };
                let rel = parent
                    .strip_prefix(base.join("SUB"))
                    .map_err(|e| e.to_string())?;
                base.join("CLIP").join(rel)
            } else {
                parent.to_owned()
            };
            let mut matching = times.iter().filter(|t| t.0 == clip_parent);
            if let Some((_, time, time_source)) = matching
                .next()
                .filter(|_| matching.next().is_none())
                .or_else(|| {
                    if kind == "proxy" && times.len() == 1 {
                        times.first()
                    } else {
                        None
                    }
                })
            {
                let md = fs::metadata(&path).map_err(|e| e.to_string())?;
                result.push(Media {
                    card: card.id.clone(),
                    name: path.file_name().unwrap().to_string_lossy().into(),
                    path,
                    kind: kind.into(),
                    size: md.len(),
                    time: *time,
                    time_source: time_source.clone(),
                    readonly: md.permissions().readonly(),
                });
            }
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消扫描".into());
    }
    result.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(result)
}

// EXIF container parsing requires Seek. Keep file IO bounded without reading an
// entire 8 MiB prefix for every small JPEG thumbnail.
struct MetadataFile {
    file: File,
    position: u64,
    length: u64,
}
impl Read for MetadataFile {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let available = self
            .length
            .saturating_sub(self.position)
            .min(buffer.len() as u64) as usize;
        let read = self.file.read(&mut buffer[..available])?;
        self.position += read as u64;
        Ok(read)
    }
}
impl Seek for MetadataFile {
    fn seek(&mut self, from: SeekFrom) -> std::io::Result<u64> {
        let target = match from {
            SeekFrom::Start(value) => i128::from(value),
            SeekFrom::Current(value) => i128::from(self.position) + i128::from(value),
            SeekFrom::End(value) => i128::from(self.length) + i128::from(value),
        };
        if target < 0 || target > i128::from(self.length) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "EXIF metadata boundary",
            ));
        }
        self.position = self.file.seek(SeekFrom::Start(target as u64))?;
        Ok(self.position)
    }
}
pub(crate) fn file_exif(path: &Path) -> Option<exif::Exif> {
    let file = File::open(path).ok()?;
    let length = file.metadata().ok()?.len().min(META_LIMIT as u64);
    let source = MetadataFile {
        file,
        position: 0,
        length,
    };
    exif::Reader::new()
        .read_from_container(&mut std::io::BufReader::new(source))
        .ok()
}
fn parsed_orientation(exif: &exif::Exif) -> Option<u32> {
    exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY)?
        .value
        .get_uint(0)
        .filter(|v| (1..=8).contains(v))
}

pub(crate) fn file_exif_orientation(path: &Path) -> Option<u32> {
    parsed_orientation(&file_exif(path)?)
}

fn read_exif(bytes: &[u8]) -> Option<exif::Exif> {
    exif::Reader::new()
        .read_from_container(&mut Cursor::new(bytes))
        .ok()
}

fn exif_orientation(bytes: &[u8]) -> Option<u32> {
    parsed_orientation(&read_exif(bytes)?)
}

fn orient_image(image: image::DynamicImage, orientation: u32) -> image::DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate90().flipv(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn orientation_label(value: u32) -> &'static str {
    match value {
        1 => "正常",
        2 => "水平镜像",
        3 => "旋转 180°",
        4 => "垂直镜像",
        5 => "转置（镜像）",
        6 => "顺时针 90°",
        7 => "反转置（镜像）",
        8 => "逆时针 90°",
        _ => "未知",
    }
}

fn exif_parameters(exif: &exif::Exif) -> Vec<(String, String)> {
    use exif::Tag;
    let tags = [
        (Tag::DateTimeOriginal, "拍摄时间"),
        (Tag::Model, "机型"),
        (Tag::LensModel, "镜头"),
        (Tag::FocalLength, "焦距"),
        (Tag::FocalLengthIn35mmFilm, "等效焦距"),
        (Tag::FNumber, "光圈"),
        (Tag::ExposureTime, "快门"),
        (Tag::PhotographicSensitivity, "ISO"),
        (Tag::ExposureBiasValue, "曝光补偿"),
        (Tag::Orientation, "方向"),
    ];
    tags.into_iter()
        .filter_map(|(tag, label)| {
            let field = exif.get_field(tag, exif::In::PRIMARY)?;
            let rational = match &field.value {
                exif::Value::Rational(v) => v.first().filter(|v| v.denom != 0).map(|v| v.to_f64()),
                exif::Value::SRational(v) => v.first().filter(|v| v.denom != 0).map(|v| v.to_f64()),
                _ => None,
            };
            let value = match tag {
                Tag::DateTimeOriginal | Tag::Model | Tag::LensModel => match &field.value {
                    exif::Value::Ascii(v) => String::from_utf8_lossy(v.first()?)
                        .trim_matches('\0')
                        .trim()
                        .chars()
                        .filter(|c| !c.is_control())
                        .take(160)
                        .collect(),
                    _ => return None,
                },
                Tag::Orientation => {
                    orientation_label(field.value.get_uint(0).filter(|v| (1..=8).contains(v))?)
                        .into()
                }
                Tag::FocalLength => format!("{} mm", rational?),
                Tag::FocalLengthIn35mmFilm => format!("{} mm", field.value.get_uint(0)?),
                Tag::FNumber => format!("f/{}", rational?),
                Tag::ExposureTime => {
                    let seconds = rational?;
                    if seconds <= 0.0 {
                        return None;
                    }
                    let denominator = (1.0 / seconds).round();
                    if seconds < 1.0 && ((1.0 / seconds) - denominator).abs() < 0.001 {
                        format!("1/{denominator:.0} 秒")
                    } else {
                        format!("{} 秒", seconds)
                    }
                }
                Tag::PhotographicSensitivity => field.value.get_uint(0)?.to_string(),
                Tag::ExposureBiasValue => format!("{:+.1} EV", rational?),
                _ => return None,
            };
            if value.is_empty() {
                None
            } else {
                Some((label.into(), value))
            }
        })
        .collect()
}

/// Bounded, read-only camera parameters. Never exposes GPS, serials or MakerNote.
pub fn photo_exif(path: &Path) -> Vec<(String, String)> {
    let ext = extension(path);
    if !matches!(ext.as_str(), "jpg" | "jpeg" | "arw") {
        return Vec::new();
    }
    let Ok(md) = fs::symlink_metadata(path) else {
        return Vec::new();
    };
    if unsafe_link(&md) || !md.is_file() {
        return Vec::new();
    }
    if ext != "arw" {
        return file_exif(path)
            .map(|e| exif_parameters(&e))
            .unwrap_or_default();
    }
    let main = file_exif(path)
        .map(|exif| exif_parameters(&exif))
        .unwrap_or_default();
    if main.len() >= 4 && main.iter().any(|(key, _)| key == "方向") {
        return main;
    }
    let Ok(bytes) = prefix(path, PREVIEW_LIMIT) else {
        return Vec::new();
    };
    let mut fields = main;
    if ext == "arw" {
        // Fill missing fields only: camera TIFF metadata wins over embedded JPEG.
        for (start, _) in bytes
            .windows(3)
            .enumerate()
            .filter(|(_, w)| *w == [0xff, 0xd8, 0xff])
            .take(64)
        {
            if let Some(exif) = read_exif(&bytes[start..]) {
                for (name, value) in exif_parameters(&exif) {
                    if !fields.iter().any(|(existing, _)| existing == &name) {
                        fields.push((name, value));
                    }
                }
                break;
            }
        }
    }
    fields
}

/// Invoke via spawn_blocking. RAW is never decoded: only embedded JPEG bytes are used.
pub fn thumbnail(path: &Path) -> Result<Vec<u8>, String> {
    media_jpeg(path, 320, false)
}

/// Larger read-only preview. Shares thumbnail decoding limits; never decodes RAW pixels.
pub fn preview(path: &Path) -> Result<Vec<u8>, String> {
    media_jpeg(path, 2560, true)
}

/// Returns compressed original pixels without decoding or resampling them in Rust.
pub fn original(path: &Path) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if unsafe_link(&metadata) || !metadata.is_file() {
        return Err("原片来源必须是普通文件".into());
    }
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut reader = std::io::BufReader::new(file);
    let length = metadata.len();
    let format = extension(path);
    if matches!(format.as_str(), "jpg" | "jpeg") {
        if length > ORIGINAL_LIMIT {
            return Err("JPEG 文件超过 64 MiB 原片读取上限".into());
        }
        original_jpeg_area(&mut reader)?;
        reader.rewind().map_err(|e| e.to_string())?;
        let mut bytes = Vec::with_capacity(length as usize);
        reader
            .take(ORIGINAL_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 != length {
            return Err("JPEG 文件大小在读取期间发生变化".into());
        }
        return Ok(bytes);
    }
    if matches!(format.as_str(), "hif" | "heif" | "heic") {
        return heif_jpeg(path, 0);
    }
    if format != "arw" {
        return Err("该格式没有原尺寸预览".into());
    }
    let mut bytes = embedded_original(reader, length)?;
    if let Some(outer) = file_exif_orientation(path) {
        if Some(outer) != exif_orientation(&bytes) {
            override_jpeg_orientation(&mut bytes, outer as u8);
        }
    }
    Ok(bytes)
}

fn embedded_original(mut reader: impl Read + Seek, length: u64) -> Result<Vec<u8>, String> {
    if length > RAW_SCAN_LIMIT {
        return Err("ARW 文件超过 512 MiB 内嵌预览搜索上限".into());
    }

    let offsets = embedded_jpeg_offsets(reader.by_ref().take(length))?;
    let mut largest = None;
    for start in offsets {
        reader
            .seek(SeekFrom::Start(start))
            .map_err(|e| e.to_string())?;
        let limit = length.saturating_sub(start).min(ORIGINAL_LIMIT);
        let Ok(area) = original_jpeg_area(reader.by_ref().take(limit)) else {
            continue;
        };
        if largest.is_some_and(|(best, _, _)| area <= best) {
            continue;
        }
        reader
            .seek(SeekFrom::Start(start))
            .map_err(|e| e.to_string())?;
        let mut candidate = reader.by_ref().take(limit);
        if inspect_jpeg_end(&mut candidate).is_ok() {
            largest = Some((area, start, limit - candidate.limit()));
        }
    }
    let (_, start, length) = largest.ok_or("ARW 中没有可用的内嵌 JPEG")?;
    reader
        .seek(SeekFrom::Start(start))
        .map_err(|e| e.to_string())?;
    let mut bytes = vec![0; length as usize];
    reader.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

pub(crate) struct ExportImage {
    pixels: image::DynamicImage,
    exif: Option<Vec<u8>>,
    icc: Option<Vec<u8>>,
}

mod estimate;

impl ExportImage {
    pub(crate) fn write_jpg(&self, writer: impl std::io::Write, quality: u8) -> Result<(), String> {
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(writer, quality);
        if let Some(exif) = self.exif.clone() {
            encoder.set_exif_metadata(exif).map_err(|e| e.to_string())?;
        }
        if let Some(icc) = self.icc.clone() {
            encoder.set_icc_profile(icc).map_err(|e| e.to_string())?;
        }
        encoder
            .encode(
                self.pixels.as_bytes(),
                self.pixels.width(),
                self.pixels.height(),
                self.pixels.color().into(),
            )
            .map_err(|e| e.to_string())
    }
}

pub(crate) fn export_dimensions(width: u32, height: u32, long_edge: u32) -> (u32, u32) {
    let longest = width.max(height);
    if long_edge == 0 || longest <= long_edge {
        return (width, height);
    }
    let scale = |edge: u32| ((edge * long_edge + longest / 2) / longest).max(1);
    (scale(width), scale(height))
}

pub(crate) fn decode_for_export(
    path: &Path,
    long_edge: u32,
    strip_exif: bool,
    rotation: u16,
) -> Result<ExportImage, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if unsafe_link(&metadata) || !metadata.is_file() {
        return Err("照片来源必须是普通文件".into());
    }
    let extension = extension(path);
    let (mut photo, outer_exif) = match extension.as_str() {
        "jpg" | "jpeg" => {
            if metadata.len() > ORIGINAL_LIMIT {
                return Err("JPEG 文件超过 64 MiB 导出上限".into());
            }
            let file = File::open(path).map_err(|e| e.to_string())?;
            (
                decode_export_jpeg(
                    std::io::BufReader::new(file.take(ORIGINAL_LIMIT)),
                    long_edge,
                )?,
                None,
            )
        }
        "arw" => {
            let outer_exif = file_exif(path);
            let bitmap = decode_export_raw(
                path,
                metadata.len(),
                long_edge,
                outer_exif.as_ref().and_then(parsed_orientation).is_none(),
            )?;
            (bitmap, outer_exif)
        }
        _ => return Err("该格式不支持 JPG 导出".into()),
    };

    let jpeg_exif = photo
        .exif
        .as_ref()
        .and_then(|metadata| exif::Reader::new().read_raw(metadata.clone()).ok());
    let orientation = outer_exif
        .as_ref()
        .and_then(parsed_orientation)
        .or_else(|| jpeg_exif.as_ref().and_then(parsed_orientation))
        .unwrap_or(1);
    let pixels = orient_image(photo.pixels, orientation);
    photo.pixels = orient_image(
        pixels,
        match rotation {
            90 => 6,
            180 => 3,
            270 => 8,
            _ => 1,
        },
    );

    if strip_exif {
        photo.exif = None;
    } else if let Some(metadata) = outer_exif {
        photo.exif = Some(encode_raw_exif(&metadata, photo.pixels.dimensions())?);
    } else if let Some(metadata) = photo.exif.as_mut() {
        normalize_jpeg_exif(metadata, photo.pixels.dimensions());
    }
    Ok(photo)
}

fn decode_export_raw(
    path: &Path,
    length: u64,
    long_edge: u32,
    #[cfg_attr(not(windows), allow(unused_variables))] needs_embedded_exif: bool,
) -> Result<ExportImage, String> {
    if length > RAW_SCAN_LIMIT {
        return Err("ARW 文件超过 512 MiB 导出上限".into());
    }
    let embedded = || {
        let file = File::open(path).map_err(|e| e.to_string())?;
        embedded_original(std::io::BufReader::new(file), length)
    };
    #[cfg(windows)]
    let wic_error = match crate::wic::decode_raw_for_export(path, long_edge) {
        Ok(pixels) => {
            let exif = if needs_embedded_exif {
                embedded()
                    .ok()
                    .and_then(|bytes| read_exif(&bytes))
                    .map(|exif| exif.buf().to_vec())
            } else {
                None
            };
            return Ok(ExportImage {
                pixels: image::DynamicImage::ImageRgb8(pixels),
                exif,
                icc: None,
            });
        }
        Err(error) => error,
    };
    let bytes = embedded();
    #[cfg(windows)]
    let bytes = bytes.map_err(|error| format!("{wic_error}；{error}"));
    decode_export_jpeg(Cursor::new(bytes?), long_edge)
}

fn decode_export_jpeg(reader: impl Read, long_edge: u32) -> Result<ExportImage, String> {
    use jpeg_decoder::{CodingProcess, PixelFormat};
    let mut decoder = jpeg_decoder::Decoder::new(reader);
    decoder.set_max_decoding_buffer_size(288 * 1024 * 1024);
    decoder.read_info().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("JPEG 缺少尺寸信息")?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let area = u64::from(width) * u64::from(height);
    if area == 0 || width > 16_384 || height > 16_384 || area > 96_000_000 {
        return Err("JPEG 尺寸超过导出上限".into());
    }
    if !matches!(info.pixel_format, PixelFormat::L8 | PixelFormat::RGB24) {
        return Err("暂不支持该 JPEG 颜色格式".into());
    }
    if info.coding_process != CodingProcess::DctSequential && area > 24_000_000 {
        return Err("大型渐进式或无损 JPEG 暂不支持导出".into());
    }
    let target = export_dimensions(width, height, long_edge);
    if target != (width, height) {
        decoder
            .scale(target.0 as u16, target.1 as u16)
            .map_err(|e| e.to_string())?;
    }
    let bytes = decoder.decode().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("JPEG 缺少尺寸信息")?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    let pixels = match info.pixel_format {
        PixelFormat::L8 => {
            image::GrayImage::from_raw(width, height, bytes).map(image::DynamicImage::ImageLuma8)
        }
        PixelFormat::RGB24 => {
            image::RgbImage::from_raw(width, height, bytes).map(image::DynamicImage::ImageRgb8)
        }
        _ => None,
    }
    .ok_or("JPEG 像素数据无效")?;
    let pixels = if (width, height) == target {
        pixels
    } else {
        pixels.resize_exact(target.0, target.1, image::imageops::FilterType::Lanczos3)
    };
    Ok(ExportImage {
        pixels,
        exif: decoder.exif_data().map(<[u8]>::to_vec),
        icc: decoder.icc_profile(),
    })
}

// Keep the JPEG's offsets and opaque maker notes intact while replacing
// orientation and dimensions describing the re-encoded image.
fn normalize_jpeg_exif(bytes: &mut [u8], (width, height): (u32, u32)) {
    let little = match bytes.get(..4) {
        Some(b"II\x2a\0") => true,
        Some(b"MM\0\x2a") => false,
        _ => return,
    };
    let u16_at = |bytes: &[u8]| {
        let bytes = [bytes[0], bytes[1]];
        if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        }
    };
    let u32_at = |bytes: &[u8]| {
        let bytes = [bytes[0], bytes[1], bytes[2], bytes[3]];
        if little {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        }
    };
    let Some(offset) = bytes.get(4..8).map(u32_at) else {
        return;
    };
    let mut next = Some(offset as usize);
    for exif_ifd in [false, true] {
        let Some(offset) = next.take() else { return };
        let Some(entries) = bytes.get_mut(offset..) else {
            return;
        };
        let Some(count) = entries.get(..2).map(u16_at) else {
            return;
        };
        let limit = 2 + usize::from(count) * 12;
        let Some(fields) = entries.get_mut(2..limit) else {
            return;
        };
        for field in fields.chunks_exact_mut(12) {
            if u32_at(&field[4..8]) != 1 {
                continue;
            }
            let value = match (exif_ifd, u16_at(field)) {
                (false, 0x0112) => 1, // Orientation
                (false, 0x0100) | (true, 0xa002) => width,
                (false, 0x0101) | (true, 0xa003) => height,
                (false, 0x8769) => {
                    // EXIF IFD pointer
                    next = Some(u32_at(&field[8..12]) as usize);
                    continue;
                }
                _ => continue,
            };
            match u16_at(&field[2..4]) {
                1 if value <= u32::from(u8::MAX) => field[8] = value as u8,
                3 if little => field[8..10].copy_from_slice(&(value as u16).to_le_bytes()),
                3 => field[8..10].copy_from_slice(&(value as u16).to_be_bytes()),
                4 if little => field[8..12].copy_from_slice(&value.to_le_bytes()),
                4 => field[8..12].copy_from_slice(&value.to_be_bytes()),
                _ => {}
            }
        }
        // IFD1's original preview has stale pixels and a separate orientation.
        if !exif_ifd {
            if let Some(pointer) = entries.get_mut(limit..limit + 4) {
                pointer.fill(0);
            }
        }
    }
}

fn encode_raw_exif(exif: &exif::Exif, (width, height): (u32, u32)) -> Result<Vec<u8>, String> {
    use exif::{Context, Field, In, Tag, Value};
    // ARW-specific TIFF layout and maker-note offsets reference the source file.
    let dimensions = [
        (Tag::Orientation, Value::Short(vec![1])),
        (Tag::ImageWidth, Value::Long(vec![width])),
        (Tag::ImageLength, Value::Long(vec![height])),
        (Tag::PixelXDimension, Value::Long(vec![width])),
        (Tag::PixelYDimension, Value::Long(vec![height])),
    ]
    .map(|(tag, value)| Field {
        tag,
        ifd_num: In::PRIMARY,
        value,
    });
    let mut writer = exif::experimental::Writer::new();
    for field in &dimensions {
        writer.push_field(field);
    }
    let mut seen = std::collections::HashSet::new();
    for field in exif.fields() {
        if field.ifd_num != In::PRIMARY
            || field.tag.description().is_none()
            || field.tag == Tag::MakerNote
            || dimensions.iter().any(|updated| updated.tag == field.tag)
            || !seen.insert(field.tag)
        {
            continue;
        }
        if field.tag.context() != Context::Tiff
            || matches!(
                field.tag,
                Tag::ImageDescription
                    | Tag::Make
                    | Tag::Model
                    | Tag::Software
                    | Tag::DateTime
                    | Tag::Artist
                    | Tag::Copyright
                    | Tag::XResolution
                    | Tag::YResolution
                    | Tag::ResolutionUnit
            )
        {
            writer.push_field(field);
        }
    }
    let mut metadata = Cursor::new(Vec::new());
    writer
        .write(&mut metadata, exif.little_endian())
        .map_err(|e| e.to_string())?;
    Ok(metadata.into_inner())
}

fn original_jpeg_area(reader: impl Read) -> Result<u64, String> {
    let mut decoder = jpeg_decoder::Decoder::new(reader);
    decoder.read_info().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("JPEG 缺少尺寸信息")?;
    let area = u64::from(info.width) * u64::from(info.height);
    if area == 0 || area > 96_000_000 || info.width > 16_384 || info.height > 16_384 {
        return Err("JPEG 尺寸超过原片查看上限".into());
    }
    Ok(area)
}

fn embedded_jpeg_offsets(mut reader: impl Read) -> Result<Vec<u64>, String> {
    let mut buffer = vec![0; 64 * 1024 + 2];
    let mut pending = 0;
    let mut offset = 0;
    let mut candidates = Vec::new();
    loop {
        let read = reader
            .read(&mut buffer[pending..])
            .map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        let total = pending + read;
        for (index, marker) in buffer[..total].windows(3).enumerate() {
            if marker == [0xff, 0xd8, 0xff] {
                candidates.push(offset + index as u64);
                if candidates.len() > 256 {
                    return Err("ARW 中的内嵌 JPEG 候选数量异常".into());
                }
            }
        }
        pending = total.min(2);
        buffer.copy_within(total - pending..total, 0);
        offset += (total - pending) as u64;
    }
    Ok(candidates)
}

fn inspect_jpeg_end(reader: &mut impl Read) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};

    fn byte(reader: &mut impl Read) -> std::io::Result<u8> {
        let mut value = [0];
        reader.read_exact(&mut value)?;
        Ok(value[0])
    }

    // The caller has already validated the SOI and dimensions. Skip metadata
    // by its marker length, including thumbnails that may contain their own EOI.
    let mut soi = [0; 2];
    reader.read_exact(&mut soi)?;
    let mut in_scan = false;
    let mut saw_scan = false;
    let mut segment = [0; u16::MAX as usize];
    loop {
        let mut prefix = byte(reader)?;
        if in_scan {
            while prefix != 0xff {
                prefix = byte(reader)?;
            }
        } else if prefix != 0xff {
            return Err(Error::from(ErrorKind::InvalidData));
        }
        let mut marker = byte(reader)?;
        while marker == 0xff {
            marker = byte(reader)?;
        }
        match marker {
            0x00 | 0xd0..=0xd7 if in_scan => continue,
            0x01 => continue,
            0xd9 if saw_scan => return Ok(()),
            0x00 | 0xd0..=0xd9 => return Err(Error::from(ErrorKind::InvalidData)),
            _ => {
                let mut size = [0; 2];
                reader.read_exact(&mut size)?;
                let size = u16::from_be_bytes(size)
                    .checked_sub(2)
                    .ok_or(ErrorKind::InvalidData)?;
                reader.read_exact(&mut segment[..usize::from(size)])?;
                in_scan = marker == 0xda;
                saw_scan |= in_scan;
            }
        }
    }
}

fn override_jpeg_orientation(bytes: &mut Vec<u8>, orientation: u8) {
    // Keep JPEG coefficients and ICC data intact. Replace existing EXIF APP1
    // segments so the browser sees one authoritative orientation.
    let mut start = 2;
    while bytes.get(start) == Some(&0xff) {
        let mut at = start + 1;
        while bytes.get(at) == Some(&0xff) {
            at += 1;
        }
        let Some(&marker) = bytes.get(at) else { break };
        if matches!(marker, 0xda | 0xd9) {
            break;
        }
        if marker == 0x01 {
            start = at + 1;
            continue;
        }
        let Some(size) = bytes.get(at + 1..at + 3) else {
            break;
        };
        let end = at + 1 + usize::from(u16::from_be_bytes([size[0], size[1]]));
        if end < at + 3 || end > bytes.len() {
            break;
        }
        if marker == 0xe1 && bytes[at + 3..end].starts_with(b"Exif\0\0") {
            bytes.drain(start..end);
        } else {
            start = end;
        }
    }
    let mut exif = *b"\xff\xe1\x00\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x01\0\0\0\0\0\0\0";
    exif[28] = orientation;
    bytes.splice(2..2, exif);
}

fn heif_jpeg(path: &Path, max_edge: u32) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    return crate::wic::decode_heif(path, max_edge);
    #[cfg(not(windows))]
    {
        let _ = (path, max_edge);
        Err("HEIF_EXTENSION_REQUIRED".into())
    }
}

fn media_jpeg(path: &Path, max_edge: u16, prefer_larger: bool) -> Result<Vec<u8>, String> {
    let ext = extension(path);
    if matches!(ext.as_str(), "hif" | "heif" | "heic") {
        return heif_jpeg(path, u32::from(max_edge));
    }
    if !matches!(ext.as_str(), "jpg" | "jpeg" | "arw") {
        return Err("该格式暂不支持安全缩略图".into());
    }
    let md = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if unsafe_link(&md) || !md.is_file() {
        return Err("缩略图来源必须是普通文件".into());
    }
    if matches!(ext.as_str(), "jpg" | "jpeg") {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let orientation = file_exif(path)
            .and_then(|e| parsed_orientation(&e))
            .unwrap_or(1);
        #[cfg(windows)]
        if md.len() <= ORIGINAL_LIMIT && md.len() > 64 * 1024 {
            let mut bytes = Vec::with_capacity(md.len() as usize);
            file.take(ORIGINAL_LIMIT + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            if bytes.len() as u64 != md.len() {
                return Err("读取预览期间文件大小发生变化".into());
            }
            return decode_preview_bytes(&bytes, max_edge, orientation);
        }
        return decode_jpeg_oriented(std::io::BufReader::new(file), max_edge, orientation);
    }
    // A camera thumbnail often ends well before the full embedded preview.
    // Keep the full metadata window for orientation and continue on the same
    // handle if the small prefix is insufficient.
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    if !prefer_larger && md.len() > META_LIMIT as u64 {
        file.by_ref().take(META_LIMIT as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if let Ok(jpeg) = raw_preview(&bytes, max_edge, false) {
            return Ok(jpeg);
        }
    }
    file.take((PREVIEW_LIMIT - bytes.len()) as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    raw_preview(&bytes, max_edge, prefer_larger)
}

fn raw_preview(bytes: &[u8], max_edge: u16, prefer_larger: bool) -> Result<Vec<u8>, String> {
    let outer_orientation = exif_orientation(&bytes[..bytes.len().min(META_LIMIT)]);
    // Search a bounded prefix; a valid JPEG decoder must validate each candidate.
    let mut starts = 0;
    let mut candidates = Vec::new();
    for (start, w) in bytes.windows(3).enumerate() {
        if w == [0xff, 0xd8, 0xff] {
            starts += 1;
            if starts > 64 {
                break;
            }
            if let Some(end) = bytes[start + 3..]
                .windows(2)
                .position(|w| w == [0xff, 0xd9])
            {
                let candidate = &bytes[start..start + 3 + end + 2];
                if prefer_larger {
                    let mut decoder = jpeg_decoder::Decoder::new(Cursor::new(candidate));
                    decoder.set_max_decoding_buffer_size(96 * 1024 * 1024);
                    if decoder.read_info().is_ok() {
                        if let Some(info) = decoder.info() {
                            candidates
                                .push((u64::from(info.width) * u64::from(info.height), candidate));
                        }
                    }
                } else if let Ok(thumb) = decode_preview_bytes(
                    candidate,
                    max_edge,
                    outer_orientation
                        .or_else(|| exif_orientation(candidate))
                        .unwrap_or(1),
                ) {
                    return Ok(thumb);
                }
            }
        }
    }
    // Rank by source dimensions, not compressed byte count. An unusable large
    // candidate falls back to the next embedded JPEG within the same bounds.
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, candidate) in candidates {
        if let Ok(preview) = decode_preview_bytes(
            candidate,
            max_edge,
            outer_orientation
                .or_else(|| exif_orientation(candidate))
                .unwrap_or(1),
        ) {
            return Ok(preview);
        }
    }
    Err("RAW 有界前缀中未找到可用 JPEG 预览".into())
}
fn checked_decoder<R: Read>(reader: R) -> Result<jpeg_decoder::Decoder<R>, String> {
    let mut decoder = jpeg_decoder::Decoder::new(reader);
    decoder.set_max_decoding_buffer_size(96 * 1024 * 1024);
    decoder.read_info().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("JPEG 缺少尺寸信息")?;
    if info.width == 0 || info.height == 0 || info.width > 16384 || info.height > 16384 {
        return Err("JPEG 尺寸超过安全上限".into());
    }
    if !matches!(
        info.pixel_format,
        jpeg_decoder::PixelFormat::RGB24 | jpeg_decoder::PixelFormat::L8
    ) {
        return Err("暂不支持该 JPEG 颜色格式的缩略图".into());
    }
    // Progressive/lossless JPEG may retain full-image coefficients/samples.
    // Keep a tighter input ceiling for those modes before decoding any pixels.
    if info.coding_process != jpeg_decoder::CodingProcess::DctSequential
        && u64::from(info.width) * u64::from(info.height) > 16_000_000
    {
        return Err("大型渐进式或无损 JPEG 暂不生成缩略图".into());
    }
    Ok(decoder)
}

fn decode_preview_bytes(bytes: &[u8], edge: u16, orientation: u32) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        let decoder = checked_decoder(Cursor::new(bytes))?;
        let info = decoder.info().ok_or("JPEG 缺少尺寸信息")?;
        if info.coding_process == jpeg_decoder::CodingProcess::DctSequential
            && info.width.max(info.height) > edge
        {
            let size = (u32::from(info.width), u32::from(info.height));
            if let Ok(result) = crate::wic::jpeg_preview(bytes, size, u32::from(edge), orientation) {
                return Ok(result);
            }
        }
    }
    decode_jpeg_oriented(Cursor::new(bytes), edge, orientation)
}

fn decode_jpeg_oriented(
    reader: impl Read,
    max_edge: u16,
    orientation: u32,
) -> Result<Vec<u8>, String> {
    let mut decoder = checked_decoder(reader)?;
    decoder
        .scale(max_edge, max_edge)
        .map_err(|e| e.to_string())?;
    let pixels = decoder.decode().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("JPEG 解码后缺少尺寸")?;
    let (w, h) = (u32::from(info.width), u32::from(info.height));
    let image = match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => image::DynamicImage::ImageRgb8(
            image::RgbImage::from_raw(w, h, pixels).ok_or("JPEG RGB 缓冲区尺寸无效")?,
        ),
        jpeg_decoder::PixelFormat::L8 => image::DynamicImage::ImageLuma8(
            image::GrayImage::from_raw(w, h, pixels).ok_or("JPEG 灰度缓冲区尺寸无效")?,
        ),
        _ => return Err("暂不支持该 JPEG 颜色格式的缩略图".into()),
    }
    .thumbnail(w.min(u32::from(max_edge)), h.min(u32::from(max_edge)));
    let image = orient_image(image, orientation);
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80)
        .encode_image(&image)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn profile() -> Profile {
        Profile {
            id: "p".into(),
            name: "test".into(),
            root: PathBuf::new(),
            template: String::new(),
            split: false,
            xml: true,
            proxy: true,
            mtime: true,
            clear_index: false,
        }
    }
    // Synthetic TIFF metadata only; no camera files or identifiers are used.
    fn orientation_tiff(value: u16) -> Vec<u8> {
        let mut tiff = b"II\x2a\0\x08\0\0\0".to_vec();
        let model = b"Synthetic Camera\0";
        let private = b"DO_NOT_EXPOSE\0";
        tiff.extend(3u16.to_le_bytes());
        for (tag, kind, count, data) in [
            (
                0x010eu16,
                2u16,
                private.len() as u32,
                50 + model.len() as u32,
            ),
            (0x0110, 2, model.len() as u32, 50),
            (0x0112, 3, 1, u32::from(value)),
        ] {
            tiff.extend(tag.to_le_bytes());
            tiff.extend(kind.to_le_bytes());
            tiff.extend(count.to_le_bytes());
            tiff.extend(data.to_le_bytes());
        }
        tiff.extend(0u32.to_le_bytes());
        tiff.extend(model);
        tiff.extend(private);
        tiff
    }
    fn jpeg_with_orientation(value: u16, width: u32, height: u32) -> Vec<u8> {
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .encode_image(&image::DynamicImage::new_rgb8(width, height))
            .unwrap();
        let tiff = orientation_tiff(value);
        let mut result = vec![0xff, 0xd8, 0xff, 0xe1];
        result.extend(((tiff.len() + 8) as u16).to_be_bytes());
        result.extend(b"Exif\0\0");
        result.extend(tiff);
        result.extend(&jpeg[2..]);
        result
    }
    #[test]
    fn all_eight_orientations_include_mirrors() {
        // A B C / D E F; each output is asserted in row-major order.
        let pixels = image::GrayImage::from_raw(3, 2, vec![1, 2, 3, 4, 5, 6]).unwrap();
        for (orientation, dimensions, expected) in [
            (1, (3, 2), vec![1, 2, 3, 4, 5, 6]),
            (2, (3, 2), vec![3, 2, 1, 6, 5, 4]),
            (3, (3, 2), vec![6, 5, 4, 3, 2, 1]),
            (4, (3, 2), vec![4, 5, 6, 1, 2, 3]),
            (5, (2, 3), vec![1, 4, 2, 5, 3, 6]),
            (6, (2, 3), vec![4, 1, 5, 2, 6, 3]),
            (7, (2, 3), vec![6, 3, 5, 2, 4, 1]),
            (8, (2, 3), vec![3, 6, 2, 5, 1, 4]),
        ] {
            let result = orient_image(image::DynamicImage::ImageLuma8(pixels.clone()), orientation)
                .to_luma8();
            assert_eq!(result.dimensions(), dimensions, "orientation {orientation}");
            assert_eq!(result.into_raw(), expected, "orientation {orientation}");
        }
    }
    #[test]
    fn metadata_file_limits_reads_and_seeks() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("bounded.bin");
        fs::write(&p, [1, 2, 3, 4, 5, 6]).unwrap();
        let mut source = MetadataFile {
            file: File::open(&p).unwrap(),
            position: 0,
            length: 3,
        };
        let mut bytes = Vec::new();
        source.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, [1, 2, 3]);
        assert!(source.seek(SeekFrom::Start(4)).is_err());
        assert!(source.seek(SeekFrom::Current(-4)).is_err());
        assert_eq!(source.seek(SeekFrom::End(-1)).unwrap(), 2);
        let mut byte = [0];
        source.read_exact(&mut byte).unwrap();
        assert_eq!(byte, [3]);
    }
    #[test]
    fn jpeg_orientation_applies_to_thumbnail_and_preview() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("orientation.jpg");
        fs::write(&p, jpeg_with_orientation(6, 640, 480)).unwrap();
        let thumb = image::load_from_memory(&thumbnail(&p).unwrap()).unwrap();
        let large = image::load_from_memory(&preview(&p).unwrap()).unwrap();
        assert_eq!((thumb.width(), thumb.height()), (240, 320));
        assert_eq!((large.width(), large.height()), (480, 640));
        assert_eq!(exif_orientation(&orientation_tiff(0)), None);
        assert_eq!(exif_orientation(&orientation_tiff(9)), None);
    }
    #[test]
    fn raw_outer_orientation_wins_and_embedded_is_fallback() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("orientation.arw");
        let inner = jpeg_with_orientation(1, 640, 480);
        let mut raw = orientation_tiff(6);
        raw.extend(&inner);
        fs::write(&p, raw).unwrap();
        for bytes in [thumbnail(&p).unwrap(), preview(&p).unwrap()] {
            let decoded = image::load_from_memory(&bytes).unwrap();
            assert!(decoded.height() > decoded.width());
        }
        let mut fallback = b"synthetic RAW prefix".to_vec();
        fallback.extend(jpeg_with_orientation(8, 640, 480));
        fs::write(&p, fallback).unwrap();
        for bytes in [thumbnail(&p).unwrap(), preview(&p).unwrap()] {
            let decoded = image::load_from_memory(&bytes).unwrap();
            assert!(decoded.height() > decoded.width());
        }
    }
    #[test]
    fn photo_parameters_are_allowlisted_and_tolerate_missing_exif() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("metadata.arw");
        let mut raw = orientation_tiff(6);
        raw.extend(jpeg_with_orientation(1, 80, 40));
        fs::write(&p, raw).unwrap();
        let fields = photo_exif(&p);
        assert_eq!(fields.len(), 2);
        assert!(fields.contains(&("机型".into(), "Synthetic Camera".into())));
        assert!(fields.contains(&("方向".into(), "顺时针 90°".into())));
        assert!(!format!("{fields:?}").contains("DO_NOT_EXPOSE"));
        fs::write(&p, b"no exif").unwrap();
        assert!(photo_exif(&p).is_empty());
        assert!(photo_exif(&d.path().join("missing.jpg")).is_empty());
        assert!(photo_exif(d.path()).is_empty());
        let mut raw = b"synthetic RAW prefix".to_vec();
        raw.extend(jpeg_with_orientation(8, 80, 40));
        fs::write(&p, raw).unwrap();
        assert!(photo_exif(&p).contains(&("方向".into(), "逆时针 90°".into())));
    }
    #[test]
    fn video_roots_export_with_proxy_off() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("source");
        let paths = [
            "DCIM/100MSDCF/DSC1234.MOV",
            "PRIVATE/M4ROOT/CLIP/C0001.MP4",
            "M4ROOT/CLIP/C0002.mp4",
            "PRIVATE/AVCHD/BDMV/STREAM/00001.MTS",
            "AVCHD/BDMV/STREAM/00002.m2ts",
            "MP_ROOT/100ANV01/MAH00003.MP4",
            "XDROOT/Clip/C0004.MXF",
            "DCIM/100MSDCF/DSC1235.MP4",
        ];
        for p in paths
            .iter()
            .chain(["PRIVATE/M4ROOT/SUB/C0001S03.MP4", "IGNORE/other.MP4"].iter())
        {
            let file = root.join(p);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, p.as_bytes()).unwrap();
        }
        let c = crate::device::local(root.clone()).unwrap();
        let cancel = AtomicBool::new(false);
        let mut profile = profile();
        profile.root = temp.path().join("library");
        profile.proxy = false;
        profile.xml = false;
        profile.split = true;
        profile.template = "{YYYY}/{YYYY}-{MM}-{DD}".into();
        let media = scan(&c, &profile, &cancel).unwrap();
        assert_eq!(media.len(), paths.len());
        assert!(media.iter().all(|m| m.kind == "video"));
        let cards = [c];
        let items = crate::engine::plan(&cards, media, &profile, &cancel).unwrap();
        let mut outcome = crate::model::Outcome::default();
        crate::engine::execute(
            &cards,
            &items,
            &profile,
            &[],
            false,
            &cancel,
            |_| {},
            &mut outcome,
        )
        .unwrap();
        assert_eq!(outcome.written.len(), paths.len());
        for item in items {
            assert!(item.target.parent().unwrap().ends_with("Video"));
            assert_eq!(
                fs::read(item.target).unwrap(),
                fs::read(&item.sources[0].path).unwrap()
            );
        }
        let clip = crate::device::local(root.join("PRIVATE/M4ROOT/CLIP")).unwrap();
        assert_eq!(scan(&clip, &profile, &cancel).unwrap().len(), 1);
    }
    #[test]
    fn sony_stems() {
        assert_eq!(primary_stem(Path::new("C0001M01.XML")), "C0001");
        assert_eq!(primary_stem(Path::new("C0001S03.MP4")), "C0001");
        assert_eq!(primary_stem(Path::new("DSC00001.ARW")), "DSC00001");
    }
    #[test]
    fn explicit_offset_keeps_wall_date() {
        let t = local_date("2025:04:05 00:01:00", Some("+08:00")).unwrap();
        assert_eq!(
            t.format("%Y-%m-%d %H:%M %:z").to_string(),
            "2025-04-05 00:01 +08:00"
        );
    }
    #[test]
    fn scan_companions_and_cancel() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::create_dir_all(root.join("DCIM/100MSDCF")).unwrap();
        fs::create_dir_all(root.join("PRIVATE/M4ROOT/CLIP")).unwrap();
        fs::create_dir_all(root.join("PRIVATE/M4ROOT/SUB")).unwrap();
        fs::write(root.join("DCIM/100MSDCF/DSC1.ARW"), b"fake raw").unwrap();
        fs::write(root.join("PRIVATE/M4ROOT/CLIP/C0001.MP4"), b"fake video").unwrap();
        fs::write(root.join("PRIVATE/M4ROOT/CLIP/C0001M01.XML"),b"<NonRealTimeMeta><CreationDate value=\"2025-04-05T00:01:02+08:00\"/></NonRealTimeMeta>").unwrap();
        fs::write(root.join("PRIVATE/M4ROOT/SUB/C0001S03.MP4"), b"proxy").unwrap();
        fs::write(root.join("PRIVATE/M4ROOT/SUB/C0002S03.MP4"), b"orphan").unwrap();
        let c = Card {
            id: "fixture".into(),
            root: root.into(),
            label: "fixture".into(),
            total: 0,
            free: 0,
        };
        let cancel = AtomicBool::new(false);
        let v = scan(&c, &profile(), &cancel).unwrap();
        assert_eq!(v.len(), 4);
        assert!(v.iter().filter(|m| m.kind != "raw").all(
            |m| m.time_source == "xml" && m.time.format("%Y-%m-%d").to_string() == "2025-04-05"
        ));
        assert_eq!(
            v.iter().find(|m| m.kind == "raw").unwrap().time_source,
            "mtime"
        );
        cancel.store(true, Ordering::Relaxed);
        assert!(scan(&c, &profile(), &cancel).is_err());
    }
    #[test]
    fn thumbnail_fixture_and_bad_input() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.arw");
        let mut jpg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpg)
            .encode_image(&image::DynamicImage::new_rgb8(640, 480))
            .unwrap();
        let mut raw = b"fake TIFF prefix".to_vec();
        raw.extend(jpg);
        fs::write(&p, raw).unwrap();
        let b = thumbnail(&p).unwrap();
        let im = image::load_from_memory(&b).unwrap();
        assert_eq!((im.width(), im.height()), (320, 240));
        fs::write(&p, b"bad").unwrap();
        assert!(thumbnail(&p).is_err());
    }
    #[test]
    fn preview_bounds_and_does_not_upscale() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("preview.jpg");
        for ((width, height), expected) in [((3000, 1500), (2560, 1280)), ((80, 120), (80, 120))] {
            let mut jpeg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
                .encode_image(&image::DynamicImage::new_rgb8(width, height))
                .unwrap();
            fs::write(&p, jpeg).unwrap();
            let decoded = image::load_from_memory(&preview(&p).unwrap()).unwrap();
            assert_eq!((decoded.width(), decoded.height()), expected);
        }
        fs::write(&p, b"bad").unwrap();
        assert!(preview(&p).is_err());
        assert!(preview(&d.path().join("unsupported.mp4")).is_err());
        assert!(preview(d.path()).is_err());
    }
    #[test]
    fn raw_preview_selects_larger_embedded_jpeg() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("preview.arw");
        let mut raw = b"fake TIFF prefix".to_vec();
        for (width, height) in [(640, 480), (1200, 800)] {
            image::codecs::jpeg::JpegEncoder::new(&mut raw)
                .encode_image(&image::DynamicImage::new_rgb8(width, height))
                .unwrap();
        }
        fs::write(&p, raw).unwrap();
        let small = image::load_from_memory(&thumbnail(&p).unwrap()).unwrap();
        let large = image::load_from_memory(&preview(&p).unwrap()).unwrap();
        assert_eq!((small.width(), small.height()), (320, 240));
        assert_eq!((large.width(), large.height()), (1200, 800));
    }
    #[test]
    fn raw_thumbnail_handles_early_and_split_candidates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.arw");
        let jpeg = jpeg_with_orientation(1, 640, 480);
        for start in [4096, META_LIMIT - 8, META_LIMIT + 8] {
            let mut raw = orientation_tiff(6).to_vec();
            raw.resize(start, 0);
            raw.extend_from_slice(&jpeg);
            raw.resize(META_LIMIT + jpeg.len() + 16, 0);
            fs::write(&path, raw).unwrap();
            let small = image::load_from_memory(&thumbnail(&path).unwrap()).unwrap();
            assert_eq!((small.width(), small.height()), (240, 320));
        }
    }
    #[test]
    fn original_jpeg_retains_bytes_dimensions_and_orientation() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("original.jpg");
        let jpeg = jpeg_with_orientation(6, 3000, 180);
        fs::write(&p, &jpeg).unwrap();
        let bytes = original(&p).unwrap();
        assert_eq!(bytes, jpeg);
        assert_eq!(original_jpeg_area(Cursor::new(&bytes)).unwrap(), 540_000);
        assert_eq!(exif_orientation(&bytes), Some(6));
    }
    #[test]
    fn original_raw_finds_later_large_jpeg_with_nested_thumbnail() {
        use std::io::Write;

        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("original.arw");
        let mut raw = File::create(&p).unwrap();
        raw.write_all(&orientation_tiff(6)).unwrap();
        raw.write_all(&jpeg_with_orientation(1, 80, 40)).unwrap();
        let mut large = jpeg_with_orientation(8, 2700, 180);
        let thumbnail = jpeg_with_orientation(1, 32, 16);
        let mut app = vec![0xff, 0xe3];
        app.extend(((thumbnail.len() + 2) as u16).to_be_bytes());
        app.extend(thumbnail);
        large.splice(2..2, app);
        // Cross a scanner block boundary beyond the normal preview's prefix.
        raw.seek(SeekFrom::Start(PREVIEW_LIMIT as u64 + 64 * 1024 - 1))
            .unwrap();
        raw.write_all(&large).unwrap();
        drop(raw);
        let bytes = original(&p).unwrap();
        assert_eq!(exif_orientation(&bytes), Some(6));
        assert_eq!(original_jpeg_area(Cursor::new(&bytes)).unwrap(), 486_000);
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (2700, 180));
    }
    #[test]
    fn malformed_mp4_does_not_loop() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.mp4");
        fs::write(
            &p,
            [0, 0, 0, 1, b'm', b'o', b'o', b'v', 0, 0, 0, 0, 0, 0, 0, 0],
        )
        .unwrap();
        assert!(mp4_time(&p).is_none());
    }
    #[test]
    fn exif_original_with_offset_fixture() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("fixture.jpg");
        let mut t = b"II\x2a\0\x08\0\0\0".to_vec();
        t.extend(1u16.to_le_bytes());
        t.extend(0x8769u16.to_le_bytes());
        t.extend(4u16.to_le_bytes());
        t.extend(1u32.to_le_bytes());
        t.extend(26u32.to_le_bytes());
        t.extend(0u32.to_le_bytes());
        t.extend(2u16.to_le_bytes());
        for (tag, count, offset) in [(0x9003u16, 20u32, 56u32), (0x9011u16, 7u32, 76u32)] {
            t.extend(tag.to_le_bytes());
            t.extend(2u16.to_le_bytes());
            t.extend(count.to_le_bytes());
            t.extend(offset.to_le_bytes());
        }
        t.extend(0u32.to_le_bytes());
        t.extend(b"2025:04:05 00:01:02\0");
        t.extend(b"+08:00\0");
        let mut jpeg = vec![0xff, 0xd8, 0xff, 0xe1];
        jpeg.extend(((t.len() + 8) as u16).to_be_bytes());
        jpeg.extend(b"Exif\0\0");
        jpeg.extend(t);
        jpeg.extend([0xff, 0xd9]);
        fs::write(&p, jpeg).unwrap();
        let time = exif_time(&p).unwrap();
        assert_eq!(time.to_rfc3339(), "2025-04-05T00:01:02+08:00");
    }
    #[test]
    fn mp4_creation_epoch_versions() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("fixture.mp4");
        let seconds = 2_082_844_800u64 + 1_700_000_000;
        for version in [0, 1] {
            let mut payload = vec![version, 0, 0, 0];
            if version == 0 {
                payload.extend((seconds as u32).to_be_bytes());
            } else {
                payload.extend(seconds.to_be_bytes());
            }
            let mut atom = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
            atom.extend(b"mvhd");
            atom.extend(payload);
            let mut moov = ((atom.len() + 8) as u32).to_be_bytes().to_vec();
            moov.extend(b"moov");
            moov.extend(atom);
            fs::write(&p, moov).unwrap();
            assert_eq!(mp4_time(&p).unwrap().timestamp(), 1_700_000_000);
        }
    }
    #[test]
    fn oversized_progressive_is_rejected_before_pixels() {
        let mut jpeg = vec![0xff, 0xd8, 0xff, 0xc2, 0, 17, 8];
        jpeg.extend(6000u16.to_be_bytes());
        jpeg.extend(9000u16.to_be_bytes());
        jpeg.extend([3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
        assert!(decode_jpeg_oriented(Cursor::new(&jpeg), 320, 1)
            .unwrap_err()
            .contains("大型渐进式"));
        assert!(decode_jpeg_oriented(Cursor::new(&jpeg), 2560, 1)
            .unwrap_err()
            .contains("大型渐进式"));
    }
}

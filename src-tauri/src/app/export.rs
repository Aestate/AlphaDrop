use super::*;
use std::io::{BufWriter, ErrorKind};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportOptions {
    directory: Option<PathBuf>,
    long_edge: u32,
    quality: u8,
    #[serde(default)]
    strip_exif: bool,
}

impl ExportOptions {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.long_edge, 0 | 1920 | 2048 | 3840) || !(50..=100).contains(&self.quality)
        {
            return Err("无效的 JPG 导出尺寸或质量".into());
        }
        if self
            .directory
            .as_ref()
            .is_some_and(|path| !path.is_absolute())
        {
            return Err("请选择绝对路径作为导出目录".into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub(super) struct ExportResult {
    directory: PathBuf,
    exported: Vec<ExportFile>,
    skipped: Vec<ExportSkip>,
    cancelled: bool,
}

#[derive(Serialize)]
struct ExportFile {
    group: usize,
    path: PathBuf,
}

#[derive(Serialize)]
struct ExportSkip {
    group: usize,
    name: String,
    error: String,
}

#[derive(Clone, Serialize)]
struct ExportProgress<'a> {
    token: &'a str,
    done: usize,
    total: usize,
    exported: usize,
    skipped: usize,
    name: &'a str,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Jpg,
    Raw,
}

fn format(path: &Path) -> Option<Format> {
    let ext = path.extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg") {
        Some(Format::Jpg)
    } else if ext.eq_ignore_ascii_case("arw") {
        Some(Format::Raw)
    } else {
        None
    }
}

fn date_folder(path: &Path, split: bool) -> (&Path, bool) {
    let folder = path.parent().unwrap_or(path);
    let split_folder = split
        && folder.file_name().is_some_and(|name| match format(path) {
            Some(Format::Jpg) => name.eq_ignore_ascii_case("jpg"),
            Some(Format::Raw) => name.eq_ignore_ascii_case("raw"),
            None => false,
        });
    if split_folder {
        (folder.parent().unwrap_or(folder), true)
    } else {
        (folder, false)
    }
}

#[derive(PartialEq, Eq, Hash)]
struct PairKey {
    folder: String,
    stem: String,
    split: bool,
}

fn pair_key(path: &Path, split: bool) -> Option<PairKey> {
    format(path)?;
    let (folder, split) = date_folder(path, split);
    let folder = folder.to_string_lossy();
    let stem = path.file_stem()?.to_string_lossy();
    Some(PairKey {
        folder: if cfg!(windows) {
            folder.to_lowercase()
        } else {
            folder.into_owned()
        },
        stem: if cfg!(windows) {
            stem.to_lowercase()
        } else {
            stem.into_owned()
        },
        split,
    })
}

#[derive(Default)]
struct Pair<'a> {
    jpg: Vec<&'a Path>,
    raw: Vec<&'a Path>,
}

struct Source {
    group: usize,
    representative: PathBuf,
    candidates: Vec<PathBuf>,
}

fn select_sources(files: &[PathBuf], groups: &[usize], split: bool) -> Result<Vec<Source>, String> {
    if groups.is_empty() {
        return Err("请先选择要导出的照片".into());
    }
    if groups.iter().any(|&group| group >= files.len()) {
        return Err("图库已更新，请刷新".into());
    }
    let selected_keys: HashSet<_> = groups
        .iter()
        .filter_map(|&group| pair_key(&files[group], split))
        .collect();
    let mut pairs = HashMap::<PairKey, Pair>::new();
    for file in files {
        if let Some(key) = pair_key(file, split).filter(|key| selected_keys.contains(key)) {
            let pair = pairs.entry(key).or_default();
            match format(file) {
                Some(Format::Jpg) => pair.jpg.push(file),
                Some(Format::Raw) => pair.raw.push(file),
                None => {}
            }
        }
    }

    let mut selected = Vec::with_capacity(groups.len());
    let mut seen_groups = HashSet::new();
    let mut seen_pairs = HashSet::new();
    for &group in groups {
        if !seen_groups.insert(group) {
            continue;
        }
        let path = &files[group];
        let pair = pair_key(path, split).and_then(|key| {
            let pair = pairs.get(&key)?;
            (!pair.jpg.is_empty() && !pair.raw.is_empty()).then_some((key, pair))
        });
        let mut candidates = Vec::new();
        if let Some((key, pair)) = pair {
            if !seen_pairs.insert(key) {
                continue;
            }
            for members in [&pair.jpg, &pair.raw] {
                if members.contains(&path.as_path()) {
                    candidates.push(path.clone());
                }
                candidates.extend(
                    members
                        .iter()
                        .copied()
                        .filter(|&member| member != path.as_path())
                        .map(Path::to_path_buf),
                );
            }
        } else if format(path).is_some() {
            candidates.push(path.clone());
        }
        selected.push(Source {
            group,
            representative: path.clone(),
            candidates,
        });
    }
    Ok(selected)
}

fn default_directory(sources: &[Source], split: bool) -> Result<PathBuf, String> {
    let source = sources
        .iter()
        .find(|source| !source.candidates.is_empty())
        .or_else(|| sources.first())
        .ok_or("请先选择要导出的照片")?;
    let (folder, _) = date_folder(&source.representative, split);
    if folder
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("Export"))
    {
        Ok(folder.to_owned())
    } else {
        Ok(folder.join("Export"))
    }
}

fn export_directory(path: &Path) -> Result<(), String> {
    engine::no_links(path)?;
    fs::create_dir_all(path).map_err(err)?;
    engine::no_links(path)
}

fn write_output(
    directory: &Path,
    stem: &std::ffi::OsStr,
    cancel: &AtomicBool,
    write: impl FnOnce(&mut BufWriter<&mut fs::File>) -> Result<(), String>,
) -> Result<PathBuf, String> {
    let mut output = tempfile::NamedTempFile::new_in(directory).map_err(err)?;
    {
        let mut buffered = BufWriter::new(output.as_file_mut());
        write(&mut buffered)?;
        buffered.flush().map_err(err)?;
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("JPG 导出已取消".into());
    }
    output.as_file().sync_all().map_err(err)?;
    for count in 0..10_000 {
        if cancel.load(Ordering::Relaxed) {
            return Err("JPG 导出已取消".into());
        }
        engine::no_links(directory)?;
        let mut name = stem.to_os_string();
        if count > 0 {
            name.push(format!(" ({})", count + 1));
        }
        name.push(".jpg");
        let destination = directory.join(name);
        match output.persist_noclobber(&destination) {
            Ok(_) => return Ok(destination),
            Err(error)
                if error.error.kind() == ErrorKind::AlreadyExists
                    || fs::symlink_metadata(&destination).is_ok() =>
            {
                output = error.file;
            }
            Err(error) => return Err(err(error.error)),
        }
    }
    Err("导出目录中存在过多同名文件".into())
}

fn selected_photos(
    session: &Session,
    token: &str,
    groups: &[usize],
) -> Result<(Vec<Source>, bool), String> {
    let library = session.library.lock().map_err(err)?;
    let (_, files, split) = library
        .as_ref()
        .filter(|(current, _, _)| current == token)
        .ok_or("图库已更新，请刷新")?;
    Ok((select_sources(files, groups, *split)?, *split))
}

fn export_edits(
    app: &AppHandle,
    session: &Session,
) -> Result<HashMap<String, studio::Edits>, String> {
    let _guard = session.edits.lock().map_err(err)?;
    studio::read_edits(app)
}

fn rotation_for(source: &Source, edits: &HashMap<String, studio::Edits>) -> u16 {
    fs::symlink_metadata(&source.representative)
        .ok()
        .and_then(|md| edits.get(&studio::edit_key(&source.representative, &md)))
        .map_or(0, |edit| edit.rotation)
}

fn decode_source(
    source: &Source,
    options: &ExportOptions,
    rotation: u16,
    cancel: &AtomicBool,
) -> Result<media::ExportImage, String> {
    let mut reason = "该格式不支持 JPG 导出".to_owned();
    for candidate in &source.candidates {
        if cancel.load(Ordering::Relaxed) {
            return Err("JPG 导出已取消".into());
        }
        let photo = engine::no_links(candidate).and_then(|()| {
            media::decode_for_export(candidate, options.long_edge, options.strip_exif, rotation)
        });
        match photo {
            Ok(photo) => return Ok(photo),
            Err(error) => reason = error,
        }
    }
    Err(reason)
}

fn export_one(
    source: &Source,
    directory: &Path,
    options: &ExportOptions,
    rotation: u16,
    cancel: &AtomicBool,
) -> Result<PathBuf, String> {
    let photo = decode_source(source, options, rotation, cancel)?;
    let stem = source.representative.file_stem().ok_or("无效照片名")?;
    write_output(directory, stem, cancel, |writer| {
        photo.write_jpg(writer, options.quality)
    })
}

pub(super) mod estimate;

#[tauri::command]
pub(super) async fn export_jpg(
    app: AppHandle,
    token: String,
    groups: Vec<usize>,
    options: ExportOptions,
) -> Result<ExportResult, String> {
    options.validate()?;
    let job = Job::start(&app)?;
    blocking(move || {
        let session = app.state::<Session>();
        let (sources, split) = selected_photos(&session, &token, &groups)?;
        let directory = match &options.directory {
            Some(path) => path.clone(),
            None => default_directory(&sources, split)?,
        };
        let edits = export_edits(&app, &session)?;
        if sources.iter().any(|source| !source.candidates.is_empty()) {
            export_directory(&directory)?;
        }

        let mut result = ExportResult {
            directory,
            exported: Vec::new(),
            skipped: Vec::new(),
            cancelled: false,
        };
        let progress = |result: &ExportResult, name: &str| {
            let _ = app.emit(
                "export-progress",
                ExportProgress {
                    token: &token,
                    done: result.exported.len() + result.skipped.len(),
                    total: sources.len(),
                    exported: result.exported.len(),
                    skipped: result.skipped.len(),
                    name,
                },
            );
        };
        progress(&result, "");
        convert_batch(&sources, &options, &edits, &job.1, &mut result, progress);
        Ok(result)
    })
    .await
}

// Keep only two decoders in flight. The receiver serializes UI progress and
// updates the result without locking counters or sharing decoded pixels.
fn convert_batch(
    sources: &[Source],
    options: &ExportOptions,
    edits: &HashMap<String, studio::Edits>,
    cancel: &AtomicBool,
    result: &mut ExportResult,
    progress: impl Fn(&ExportResult, &str),
) {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let directory = result.directory.clone();
    std::thread::scope(|scope| {
        let (send, recv) = std::sync::mpsc::sync_channel(2);
        for _ in 0..sources.len().min(2) {
            let send = send.clone();
            let next = &next;
            let directory = &directory;
            scope.spawn(move || {
                while !cancel.load(Ordering::Relaxed) {
                    let Some(source) = sources.get(next.fetch_add(1, Ordering::Relaxed)) else {
                        break;
                    };
                    let rotation = rotation_for(source, edits);
                    let output = export_one(source, directory, options, rotation, cancel);
                    if send.send((source, output)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(send);
        for (source, output) in recv {
            let name = source
                .representative
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            match output {
                Ok(path) => result.exported.push(ExportFile {
                    group: source.group,
                    path,
                }),
                Err(_) if cancel.load(Ordering::Relaxed) => continue,
                Err(error) => result.skipped.push(ExportSkip {
                    group: source.group,
                    name: name.to_string(),
                    error,
                }),
            }
            progress(result, &name);
        }
    });
    result.cancelled = cancel.load(Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{codecs::jpeg::JpegEncoder, ImageEncoder, Rgb, RgbImage};
    use std::io::Cursor;

    fn fixture_exif() -> Vec<u8> {
        use exif::{experimental::Writer, Field, In, Tag, Value};
        let fields = [
            (Tag::Orientation, Value::Short(vec![6])),
            (Tag::Artist, Value::Ascii(vec![b"AlphaDrop".to_vec()])),
            (Tag::ImageWidth, Value::Long(vec![4100])),
            (Tag::ImageLength, Value::Long(vec![260])),
            (Tag::PixelXDimension, Value::Long(vec![4100])),
            (Tag::PixelYDimension, Value::Long(vec![260])),
            (Tag::MakerNote, Value::Undefined(vec![1, 2, 3, 4, 5], 0)),
        ]
        .map(|(tag, value)| Field {
            tag,
            ifd_num: In::PRIMARY,
            value,
        });
        let mut writer = Writer::new();
        for field in &fields {
            writer.push_field(field);
        }
        let mut metadata = Cursor::new(Vec::new());
        writer.write(&mut metadata, false).unwrap();
        metadata.into_inner()
    }

    fn fixture_jpg(width: u32, height: u32, noisy: bool, colored: bool) -> Vec<u8> {
        let pixels = RgbImage::from_fn(width, height, |x, y| {
            if noisy {
                let value = (x.wrapping_mul(y + 137) ^ (x << 5) ^ y) as u8;
                return Rgb([value, value.wrapping_mul(3), value ^ 175]);
            }
            let colors = [[240, 16, 16], [16, 240, 16], [16, 16, 240], [240; 3]];
            Rgb(if colored {
                colors[usize::from(x >= width / 2) + 2 * usize::from(y >= height / 2)]
            } else {
                [128; 3]
            })
        });
        let mut jpg = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut jpg, 99);
        encoder.set_exif_metadata(fixture_exif()).unwrap();
        encoder.encode_image(&pixels).unwrap();
        jpg
    }

    #[test]
    fn estimate_matches_small_export_and_exif_defaults_to_retained() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("photo.jpg");
        fs::write(&file, fixture_jpg(160, 96, true, true)).unwrap();
        let files = vec![
            file.clone(),
            tmp.path().join("photo.ARW"),
            tmp.path().join("clip.mp4"),
        ];
        let sources = select_sources(&files, &[1, 0, 2], false).unwrap();
        let mut options: ExportOptions =
            serde_json::from_str(r#"{"longEdge":2048,"quality":85}"#).unwrap();
        assert!(!options.strip_exif);
        let mut sizes = Vec::new();
        for strip in [false, true] {
            options.strip_exif = strip;
            let estimate =
                estimate::estimate(&sources, &options, &HashMap::new(), || false).unwrap();
            assert_eq!((estimate.count, estimate.sampled), (1, 1));
            let photo = media::decode_for_export(&file, 2048, strip, 0).unwrap();
            for (q, size) in estimate.points {
                let mut jpg = vec![];
                photo.write_jpg(&mut jpg, q).unwrap();
                assert_eq!(size, jpg.len() as u64);
                if q == 85 {
                    sizes.push(size);
                }
            }
        }
        assert!(sizes[0] > sizes[1]);
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
    }

    #[test]
    fn estimate_samples_batch_and_ignores_obsolete_requests() {
        let tmp = tempfile::tempdir().unwrap();
        let data = fixture_jpg(1200, 768, true, true);
        let files: Vec<_> = (0..7)
            .map(|n| {
                let file = tmp.path().join(format!("{n}.jpg"));
                fs::write(&file, &data).unwrap();
                file
            })
            .collect();
        let sources = select_sources(&files, &[0, 1, 2, 3, 4, 5, 6], false).unwrap();
        let opts = ExportOptions {
            directory: None,
            quality: 85,
            long_edge: 1920,
            strip_exif: false,
        };
        assert!(estimate::estimate(&sources, &opts, &HashMap::new(), || true).is_none());
        let est = estimate::estimate(&sources, &opts, &HashMap::new(), || false).unwrap();
        assert_eq!((est.count, est.sampled), (7, 3));
        let at = |q| est.points.iter().find(|p| p.0 == q).unwrap().1;
        assert!(at(70) < at(85) && at(85) < at(100));
        let mut actual = vec![];
        media::decode_for_export(&files[0], 1920, false, 0)
            .unwrap()
            .write_jpg(&mut actual, 85)
            .unwrap();
        let expected = actual.len() as u64 * 7;
        assert!(at(85).abs_diff(expected) < expected / 10);
    }

    #[test]
    fn export_selection_checks_groups_and_prefers_only_authorized_jpg_pair() {
        let temp = tempfile::tempdir().unwrap();
        let date = temp.path().join("2026/2026-12-13");
        let files = [
            date.join("RAW/shot.ARW"),
            date.join("JPG/shot.JPG"),
            temp.path().join("2026/2026-12-12/JPG/shot.JPG"),
            date.join("JPG/shot2.jpg"),
            date.join("RAW/other.ARW"),
            date.join("movie.mp4"),
        ];
        assert!(select_sources(&files, &[], true).is_err());
        assert!(select_sources(&files, &[files.len()], true).is_err());
        let selections = select_sources(&files, &[0, 1, 0, 4, 5], true).unwrap();
        assert_eq!(selections.len(), 3);
        assert_eq!(
            selections[0].candidates,
            [files[1].clone(), files[0].clone()]
        );
        assert_eq!(selections[1].candidates, [files[4].clone()]);
        assert!(selections[2].candidates.is_empty());
        assert_eq!(
            default_directory(&selections, true).unwrap(),
            date.join("Export")
        );
        assert_eq!(
            select_sources(&files, &[0], false).unwrap()[0].candidates,
            [files[0].clone()]
        );
    }

    #[test]
    fn jpeg_quality_range_and_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let mut options = ExportOptions {
            directory: None,
            long_edge: 2048,
            quality: 85,
            strip_exif: true,
        };
        for q in 0..=u8::MAX {
            options.quality = q;
            assert_eq!(options.validate().is_ok(), (50..=100).contains(&q));
        }
        // Two synthetic patterns separate smooth gradients from fine detail.
        for detail in [false, true] {
            let pixels = RgbImage::from_fn(1536, 1024, |x, y| {
                let grain = if detail {
                    (((x.wrapping_mul(15731) ^ y.wrapping_mul(789221)).wrapping_mul(1376312589)
                        >> 27) as i32)
                        - 16
                } else {
                    0
                };
                let value = |base: u32| (base as i32 + grain).clamp(0, 255) as u8;
                Rgb([
                    value(30 + x / 9),
                    value(36 + y / 6),
                    value(216 - (x + y) / 15),
                ])
            });
            let jpg = dir.path().join("sample.jpg");
            JpegEncoder::new_with_quality(fs::File::create(&jpg).unwrap(), 99)
                .encode_image(&pixels)
                .unwrap();
            let reference = image::open(&jpg).unwrap().to_rgb8();
            let source = Source {
                group: 0,
                representative: jpg.clone(),
                candidates: vec![jpg.clone()],
            };
            let mut previous_size = 0;
            for quality in [50, 70, 80, 85, 87, 92, 95, 100] {
                options.quality = quality;
                let out =
                    export_one(&source, dir.path(), &options, 0, &AtomicBool::new(false)).unwrap();
                let sample = image::open(&out).unwrap().to_rgb8();
                assert_eq!(sample.dimensions(), reference.dimensions());
                let mse = reference
                    .as_raw()
                    .iter()
                    .zip(sample.as_raw())
                    .map(|(&a, &b)| (f64::from(a) - f64::from(b)).powi(2))
                    .sum::<f64>()
                    / reference.as_raw().len() as f64;
                let bytes = fs::metadata(out).unwrap().len();
                if detail && quality == 100 {
                    assert!(bytes > previous_size);
                }
                previous_size = bytes;
                println!(
                    "quality-sample detail={detail} q={quality} bytes={bytes} psnr_rgb_db={:.2}",
                    10.0 * (255.0 * 255.0 / mse).log10()
                );
            }
        }
    }

    #[test]
    fn parallel_batch_publishes_distinct_files_and_monotonic_progress() {
        let temp = tempfile::tempdir().unwrap();
        let input = fixture_jpg(300, 200, false, false);
        let sources: Vec<_> = (0..4)
            .map(|group| {
                let folder = temp.path().join(group.to_string());
                fs::create_dir(&folder).unwrap();
                let file = folder.join("proof.JPG");
                fs::write(&file, &input).unwrap();
                Source {
                    group,
                    representative: file.clone(),
                    candidates: vec![file],
                }
            })
            .collect();
        let options = ExportOptions {
            directory: None,
            long_edge: 1920,
            quality: 85,
            strip_exif: true,
        };
        let mut result = ExportResult {
            directory: temp.path().into(),
            exported: vec![],
            skipped: vec![],
            cancelled: false,
        };
        let seen = std::cell::RefCell::new(Vec::new());
        convert_batch(
            &sources,
            &options,
            &HashMap::new(),
            &AtomicBool::new(false),
            &mut result,
            |r, _| seen.borrow_mut().push(r.exported.len()),
        );
        assert_eq!(seen.into_inner(), [1, 2, 3, 4]);
        assert_eq!(
            result
                .exported
                .iter()
                .map(|x| &x.path)
                .collect::<HashSet<_>>()
                .len(),
            4
        );
        for file in result.exported {
            assert!(image::open(file.path).is_ok());
        }
    }

    #[test]
    fn jpg_export_honors_long_edge_quality_exif_and_noclobber() {
        let temp = tempfile::tempdir().unwrap();
        let jpg = temp.path().join("photo.jpg");
        let input = fixture_jpg(4100, 260, true, false);
        fs::write(&jpg, &input).unwrap();
        fs::create_dir(temp.path().join("photo (2).jpg")).unwrap();
        let source = Source {
            group: 0,
            representative: jpg.clone(),
            candidates: vec![jpg.clone()],
        };
        let mut options = ExportOptions {
            directory: None,
            long_edge: 1920,
            quality: 80,
            strip_exif: true,
        };
        let mut lengths = Vec::new();
        let mut first_output = None;
        for (count, (edge, quality, strip)) in [
            (1920, 80, true),
            (1920, 85, true),
            (1920, 92, true),
            (2048, 85, true),
            (3840, 92, true),
            (0, 92, false),
        ]
        .into_iter()
        .enumerate()
        {
            options.long_edge = edge;
            options.quality = quality;
            options.strip_exif = strip;
            options.validate().unwrap();
            let file =
                export_one(&source, temp.path(), &options, 0, &AtomicBool::new(false)).unwrap();
            assert_eq!(file, temp.path().join(format!("photo ({}).jpg", count + 3)));
            let bytes = fs::read(&file).unwrap();
            let output = image::load_from_memory(&bytes).unwrap();
            let (width, height) = media::export_dimensions(4100, 260, edge);
            assert_eq!((output.width(), output.height()), (height, width));
            let exif = exif::Reader::new().read_from_container(&mut Cursor::new(&bytes));
            if strip {
                assert!(matches!(exif, Err(exif::Error::NotFound(_))));
            } else {
                let exif = exif.unwrap();
                let primary = |tag| exif.get_field(tag, exif::In::PRIMARY).unwrap();
                assert_eq!(primary(exif::Tag::Orientation).value.get_uint(0), Some(1));
                assert_eq!(
                    primary(exif::Tag::ImageWidth).value.get_uint(0),
                    Some(height)
                );
                assert_eq!(
                    primary(exif::Tag::PixelYDimension).value.get_uint(0),
                    Some(width)
                );
                assert!(
                    matches!(&primary(exif::Tag::Artist).value, exif::Value::Ascii(values) if values[0] == b"AlphaDrop")
                );
                assert!(
                    matches!(&primary(exif::Tag::MakerNote).value, exif::Value::Undefined(bytes, _) if *bytes == [1, 2, 3, 4, 5])
                );
            }
            if count == 0 {
                first_output = Some((file, bytes.clone()));
            }
            lengths.push(bytes.len());
        }
        let (path, bytes) = first_output.unwrap();
        assert_eq!(fs::read(path).unwrap(), bytes);
        assert_eq!(fs::read(&jpg).unwrap(), input);
        assert!(lengths[0] < lengths[1] && lengths[1] < lengths[2]);
    }

    #[test]
    fn pure_raw_uses_largest_embedded_jpg_and_honors_saved_rotation() {
        let temp = tempfile::tempdir().unwrap();
        let raw = temp.path().join("photo.ARW");
        let output = temp.path().join("Export");
        export_directory(&output).unwrap();
        let mut input = fixture_exif();
        input.extend(fixture_jpg(24, 16, false, false));
        input.extend(fixture_jpg(120, 80, false, true));
        fs::write(&raw, &input).unwrap();
        let source = Source {
            group: 0,
            representative: raw.clone(),
            candidates: vec![raw],
        };
        let options = ExportOptions {
            directory: None,
            long_edge: 3840,
            quality: 92,
            strip_exif: false,
        };
        let file = export_one(&source, &output, &options, 90, &AtomicBool::new(false)).unwrap();
        let bytes = fs::read(file).unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap().into_rgb8();
        assert_eq!(decoded.dimensions(), (120, 80));
        assert!(decoded
            .get_pixel(10, 10)
            .0
            .into_iter()
            .all(|value| value > 200));
        let exif = exif::Reader::new()
            .read_from_container(&mut Cursor::new(&bytes))
            .unwrap();
        let orientation = exif
            .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
            .unwrap();
        assert_eq!(orientation.value.get_uint(0), Some(1));
        assert!(exif
            .get_field(exif::Tag::Artist, exif::In::PRIMARY)
            .is_some());
        assert!(exif
            .get_field(exif::Tag::MakerNote, exif::In::PRIMARY)
            .is_none());
    }

    #[test]
    fn export_drops_temporary_file_when_write_fails_or_is_cancelled() {
        let temp = tempfile::tempdir().unwrap();
        let stem = std::ffi::OsStr::new("photo");
        for (cancelled, succeeds) in [(false, false), (true, true)] {
            let cancel = AtomicBool::new(cancelled);
            let result = write_output(temp.path(), stem, &cancel, |file| {
                file.write_all(b"image bytes").unwrap();
                if succeeds {
                    Ok(())
                } else {
                    Err("写入失败".into())
                }
            });
            assert!(result.is_err());
            assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0);
        }
    }
}

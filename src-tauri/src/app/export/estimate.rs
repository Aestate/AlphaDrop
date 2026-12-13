use super::*;

const QUALITIES: [u8; 12] = [50, 60, 70, 75, 80, 85, 88, 92, 95, 97, 99, 100];
const MAX_SAMPLES: usize = 3;

#[derive(Serialize)]
pub(in crate::app) struct Estimate {
    pub(super) count: usize,
    pub(super) sampled: usize,
    pub(super) points: Vec<(u8, u64)>,
}

pub(super) fn estimate(
    sources: &[Source],
    options: &ExportOptions,
    edits: &HashMap<String, studio::Edits>,
    stale: impl Fn() -> bool,
) -> Option<Estimate> {
    let photos: Vec<_> = sources
        .iter()
        .filter(|s| !s.candidates.is_empty())
        .collect();
    let count = photos.len();
    let take = count.min(MAX_SAMPLES);
    let mut sums = [0u64; QUALITIES.len()];
    let mut sampled = 0;
    for i in 0..take {
        if stale() {
            return None;
        }
        let source = photos[(2 * i + 1) * count / (2 * take)];
        let Ok(photo) = decode_source(
            source,
            options,
            rotation_for(source, edits),
            &AtomicBool::new(false),
        ) else {
            continue;
        };
        if stale() {
            return None;
        }
        let Ok(sizes) = photo.estimate_sizes(QUALITIES) else {
            continue;
        };
        for (sum, n) in sums.iter_mut().zip(sizes) {
            *sum += n;
        }
        sampled += 1;
    }
    if sampled == 0 {
        return None;
    }
    let points = QUALITIES
        .into_iter()
        .zip(sums.map(|n| n * count as u64 / sampled as u64))
        .collect();
    Some(Estimate {
        count,
        sampled,
        points,
    })
}

// Only the latest dialog needs a curve. Avoid parallel full-resolution
// decodes on rapid preset changes and never acquire the import/export job.
static LATEST: AtomicU64 = AtomicU64::new(0);
static DECODER: Mutex<()> = Mutex::new(());

#[tauri::command]
pub(in crate::app) async fn estimate_jpg(
    app: AppHandle,
    token: String,
    groups: Vec<usize>,
    long_edge: u32,
    strip_exif: bool,
) -> Result<Option<Estimate>, String> {
    let options = ExportOptions {
        directory: None,
        long_edge,
        quality: 85,
        strip_exif,
    };
    options.validate()?;
    let id = LATEST.fetch_add(1, Ordering::Relaxed) + 1;
    blocking(move || {
        let _guard = DECODER.lock().map_err(err)?;
        let stale = || LATEST.load(Ordering::Relaxed) != id;
        if stale() {
            return Ok(None);
        }
        let session = app.state::<Session>();
        let (sources, _) = selected_photos(&session, &token, &groups)?;
        let edits = export_edits(&app, &session)?;
        Ok(estimate(&sources, &options, &edits, stale))
    })
    .await
}

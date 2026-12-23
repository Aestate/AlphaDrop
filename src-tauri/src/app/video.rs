use super::*;
use std::io::{Read, Seek, SeekFrom};
use tauri::http::{self, header, Method, StatusCode};

// Bound each response and restrict each session to one currently open video.
const CHUNK: u64 = 4 * 1024 * 1024;

#[derive(Clone, serde::Serialize)]
pub(crate) struct Info {
    pub duration: f64,
    pub audio: bool,
    pub compatibility: bool,
}

pub(crate) fn demuxer(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mov" | "mp4" | "m4v" => Some("mov"),
        "m2ts" | "mts" => Some("mpegts"),
        "mxf" => Some("mxf"),
        "mpg" | "mpeg" => Some("mpeg"),
        "avi" => Some("avi"),
        _ => None,
    }
}

impl Info {
    pub(super) fn new(
        duration: f64,
        codec: &str,
        pixel: &str,
        audio: Option<&str>,
    ) -> Option<Self> {
        if !duration.is_finite() || duration <= 0.0 || duration > u32::MAX as f64 {
            return None;
        }
        let compatibility = codec != "h264"
            || !matches!(pixel, "yuv420p" | "yuvj420p")
            || audio.is_some_and(|a| !matches!(a, "aac" | "mp3"));
        Some(Self {
            duration,
            audio: audio.is_some(),
            compatibility,
        })
    }
}

pub(super) struct Ticket {
    id: String,
    token: String,
    group: usize,
    path: PathBuf,
    stamp: String,
    info: Option<Info>,
    #[cfg(windows)]
    original: Option<super::mpv::Session>,
    cancel: Arc<AtomicBool>,
    file: fs::File,
    len: u64,
    mime: &'static str,
}

impl Drop for Ticket {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}

fn with_ticket<T>(
    app: &AppHandle,
    id: &str,
    read: impl FnOnce(&mut Ticket) -> T,
) -> Result<T, String> {
    let session = app.state::<Session>();
    let mut active = session.video.lock().map_err(err)?;
    let current = active.as_mut().filter(|v| v.id == id).ok_or("未找到视频")?;
    if catalog::video_path(app, &current.token, current.group)? != current.path
        || engine::photo_stamp(&current.path)? != current.stamp
    {
        return Err("视频已移动，请刷新".into());
    }
    Ok(read(current))
}

#[tauri::command]
pub(super) async fn video_info(
    app: AppHandle,
    window: tauri::WebviewWindow,
    ticket: String,
) -> Result<Option<Info>, String> {
    if window.label() != "main" {
        return Err("未找到视频".into());
    }
    blocking(move || {
        let (path, cancel) = with_ticket(&app, &ticket, |v| (v.path.clone(), v.cancel.clone()))?;
        #[cfg(windows)]
        let info = super::mpv::probe(&path, &cancel);
        #[cfg(not(windows))]
        let info: Option<Info> = None;
        with_ticket(&app, &ticket, |v| {
            v.info = info.clone();
            info
        })
    })
    .await
}

#[cfg(windows)]
#[tauri::command]
pub(super) fn original_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    ticket: String,
    rect: [i32; 4],
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("未找到视频".into());
    }
    with_ticket(&app, &ticket, |v| {
        if v.original.is_some() || v.info.is_none() {
            return Err("未找到视频".into());
        }
        v.original = Some(super::mpv::Session::start(window, rect, v.path.clone())?);
        Ok(())
    })?
}

#[cfg(windows)]
#[tauri::command]
pub(super) fn original_control(
    app: AppHandle,
    window: tauri::WebviewWindow,
    ticket: String,
    action: Option<super::mpv::Control>,
) -> Result<Option<super::mpv::Status>, String> {
    if window.label() != "main" {
        return Err("未找到视频".into());
    }
    let session = app.state::<Session>();
    let mut active = session.video.lock().map_err(err)?;
    let current = active
        .as_mut()
        .filter(|v| v.id == ticket)
        .ok_or("未找到视频")?;
    if matches!(action, Some(super::mpv::Control::Stop)) {
        current.original = None;
        return Ok(None);
    }
    current
        .original
        .as_ref()
        .ok_or("未找到视频")?
        .update(&window, action)
        .map(Some)
}

fn random_ticket() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(algorithm: usize, buffer: *mut u8, size: u32, flags: u32) -> i32;
        }
        if unsafe { BCryptGenRandom(0, bytes.as_mut_ptr(), bytes.len() as u32, 2) } != 0 {
            return Err("无法创建视频播放会话".into());
        }
    }
    #[cfg(not(windows))]
    fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(err)?;

    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn mime(path: &Path) -> &'static str {
    match path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "mts" | "m2ts" => "video/mp2t",
        "avi" => "video/x-msvideo",
        "mpg" | "mpeg" => "video/mpeg",
        "mxf" => "application/mxf",
        _ => "application/octet-stream",
    }
}

#[tauri::command]
pub(super) async fn open_video(
    app: AppHandle,
    window: tauri::WebviewWindow,
    token: String,
    group: usize,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("无法创建视频播放会话".into());
    }
    blocking(move || {
        let path = catalog::video_path(&app, &token, group)?;
        let file = fs::File::open(&path).map_err(err)?;
        let md = file.metadata().map_err(err)?;
        if !md.is_file() || md.len() == 0 {
            return Err("视频文件为空或不可用".into());
        }
        let id = random_ticket()?;
        let ticket = Ticket {
            id: id.clone(),
            token,
            group,
            mime: mime(&path),
            path,
            stamp: engine::stamp(&file)?,
            info: None,
            #[cfg(windows)]
            original: None,
            cancel: Arc::new(AtomicBool::new(false)),
            file,
            len: md.len(),
        };
        *app.state::<Session>().video.lock().map_err(err)? = Some(ticket);
        Ok(id)
    })
    .await
}

#[tauri::command]
pub(super) fn close_video(app: AppHandle, ticket: String) -> Result<(), String> {
    let session = app.state::<Session>();
    let mut active = session.video.lock().map_err(err)?;
    if active.as_ref().is_some_and(|current| current.id == ticket) {
        *active = None;
    }
    Ok(())
}

fn range(value: &str, len: u64) -> Option<(u64, u64)> {
    if len == 0 {
        return None;
    }
    let (first, last) = value.strip_prefix("bytes=")?.split_once('-')?;
    let parse = |s: &str| {
        if !s.is_empty() && s.bytes().all(|n| n.is_ascii_digit()) {
            s.parse::<u64>().ok()
        } else {
            None
        }
    };
    let (start, end) = if first.is_empty() {
        let suffix = parse(last)?;
        if suffix == 0 {
            return None;
        }
        (len.saturating_sub(suffix), len - 1)
    } else {
        let start = parse(first)?;
        let end = if last.is_empty() {
            len - 1
        } else {
            parse(last)?.min(len - 1)
        };
        (start, end)
    };
    if start >= len || end < start {
        return None;
    }
    Some((start, end.min(start.saturating_add(CHUNK - 1))))
}

fn response() -> http::response::Builder {
    http::Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCEPT_RANGES, "bytes")
}

fn failure(status: StatusCode) -> http::Response<Vec<u8>> {
    response().status(status).body(Vec::new()).unwrap()
}

fn serve(app: &AppHandle, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return failure(StatusCode::METHOD_NOT_ALLOWED);
    }
    let session = app.state::<Session>();
    let Ok(mut active) = session.video.lock() else {
        return failure(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let Some(ticket) = active.as_mut().filter(|ticket| {
        request.uri().path().strip_prefix('/') == Some(ticket.id.as_str())
            && request.uri().query().is_none()
    }) else {
        return failure(StatusCode::FORBIDDEN);
    };
    // A stale plan or switched library cannot grant any new reads.
    if !catalog::video_path(app, &ticket.token, ticket.group).is_ok_and(|p| p == ticket.path)
        || !ticket.file.metadata().is_ok_and(|m| m.len() == ticket.len)
    {
        return failure(StatusCode::GONE);
    }
    let len = ticket.len;
    let builder = response().header(header::CONTENT_TYPE, ticket.mime);
    if request.method() == Method::HEAD {
        return builder
            .header(header::CONTENT_LENGTH, len)
            .body(Vec::new())
            .unwrap();
    }
    let (start, end, partial) = match request.headers().get(header::RANGE) {
        Some(value) => match value.to_str().ok().and_then(|v| range(v, len)) {
            Some((start, end)) => (start, end, true),
            None => {
                return builder
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                    .body(Vec::new())
                    .unwrap()
            }
        },
        // WebView2 media requests normally supply Range. Keep even an unbounded
        // initial GET small and advertise the exact returned interval.
        None => (0, (len - 1).min(CHUNK - 1), len > CHUNK),
    };
    let size = end + 1 - start;
    let mut bytes = vec![0; size as usize];
    if ticket
        .file
        .seek(SeekFrom::Start(start))
        .and_then(|_| ticket.file.read_exact(&mut bytes))
        .is_err()
    {
        return failure(StatusCode::GONE);
    }
    let builder = if partial {
        builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
    } else {
        builder
    };
    builder
        .header(header::CONTENT_LENGTH, size)
        .body(bytes)
        .unwrap()
}

pub(super) fn protocol(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    if context.webview_label() != "main" {
        responder.respond(failure(StatusCode::FORBIDDEN));
        return;
    }
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        // Bound concurrent work and move synchronous disk I/O off the UI thread.
        static LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let Ok(_permit) = LIMIT.acquire().await else {
            responder.respond(failure(StatusCode::SERVICE_UNAVAILABLE));
            return;
        };
        let output = blocking(move || Ok(serve(&app, request))).await;
        responder.respond(output.unwrap_or_else(|_| failure(StatusCode::INTERNAL_SERVER_ERROR)));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_ranges_for_playback_and_seeking() {
        let len = CHUNK * 3;
        assert_eq!(range("bytes=0-", len), Some((0, CHUNK - 1)));
        assert_eq!(range("bytes=20-40", len), Some((20, 40)));
        assert_eq!(range("bytes=-32", len), Some((len - 32, len - 1)));
        assert_eq!(range("bytes=3-999", 5), Some((3, 4)));
        assert_eq!(
            range("bytes=4294967297-", u64::MAX),
            Some((4294967297, 4294967297 + CHUNK - 1))
        );
        for value in [
            "bytes=5-",
            "bytes=4-3",
            "bytes=-0",
            "bytes=0-1,4-5",
            "items=0-1",
            "bytes=+1-2",
        ] {
            assert_eq!(range(value, 5), None);
        }
        assert_eq!(range("bytes=0-", 0), None);
    }

    #[test]
    fn tickets_are_opaque_and_distinct() {
        let first = random_ticket().unwrap();
        let second = random_ticket().unwrap();
        assert_ne!(first, second);
        assert_eq!(first.len(), 32);
        assert!(first.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}

#[test]
fn route_avc_and_sony_formats() {
    for (codec, pixel, audio, expected) in [
        ("h264", "yuv420p", Some("aac"), false),
        ("h264", "yuv420p", None, false),
        ("h264", "yuv420p", Some("pcm_s16be"), true),
        ("h264", "yuv422p10le", Some("aac"), true),
        ("hevc", "yuv422p10le", Some("pcm_s24le"), true),
        ("hevc", "yuv420p10le", None, true),
    ] {
        let info = Info::new(12.0, codec, pixel, audio).unwrap();
        assert_eq!(info.compatibility, expected);
        assert_eq!(info.audio, audio.is_some());
    }
}

#[test]
fn reject_playlists_and_invalid_duration() {
    assert!(demuxer(Path::new("movie.m3u8")).is_none());
    for t in [f64::NAN, 0.0, -1.0, f64::INFINITY] {
        assert!(Info::new(t, "hevc", "", None).is_none());
    }
}

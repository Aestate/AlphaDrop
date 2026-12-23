//! Minimal dynamically loaded libmpv API. A single worker owns the player and
//! all C pointers. The webview can only control the currently authorized ticket.
use std::{
    ffi::{c_char, c_void, CStr, CString},
    os::windows::ffi::OsStrExt,
    path::Path,
    sync::{mpsc, Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::*,
};

mod headless;
pub(crate) use headless::{available, probe, thumbnail};

type Handle = *mut c_void;
type Text = *const c_char;

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryExW(name: *const u16, file: Handle, flags: u32) -> Handle;
    fn GetProcAddress(module: Handle, name: Text) -> *const c_void;
}

struct Api {
    create: unsafe extern "C" fn() -> Handle,
    init: unsafe extern "C" fn(Handle) -> i32,
    destroy: unsafe extern "C" fn(Handle),
    option: unsafe extern "C" fn(Handle, Text, Text) -> i32,
    command: unsafe extern "C" fn(Handle, *const Text) -> i32,
    get: unsafe extern "C" fn(Handle, Text) -> *mut c_char,
    wait: unsafe extern "C" fn(Handle, f64) -> *const i32,
    command_ret: unsafe extern "C" fn(Handle, *const Text, *mut headless::Node) -> i32,
    release: unsafe extern "C" fn(*mut headless::Node),
    free: unsafe extern "C" fn(Handle),
}

fn load() -> Option<Api> {
    let path = std::env::current_exe().ok()?.with_file_name("libmpv-2.dll");
    crate::engine::no_links(&path).ok()?;
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // Load from the application directory, with only its directory and
    // System32 eligible for dependencies. Keep the module loaded for process life.
    unsafe {
        let module = LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), 0x900);
        if module.is_null() {
            return None;
        }
        macro_rules! function {
            ($name:literal) => {{
                let p = GetProcAddress(module, concat!($name, "\0").as_ptr().cast());
                if p.is_null() {
                    return None;
                }
                std::mem::transmute(p)
            }};
        }
        let version: unsafe extern "C" fn() -> u32 = function!("mpv_client_api_version");
        if version() >> 16 != 2 {
            return None;
        }
        Some(Api {
            create: function!("mpv_create"),
            init: function!("mpv_initialize"),
            destroy: function!("mpv_terminate_destroy"),
            option: function!("mpv_set_option_string"),
            command: function!("mpv_command"),
            get: function!("mpv_get_property_string"),
            wait: function!("mpv_wait_event"),
            command_ret: function!("mpv_command_ret"),
            release: function!("mpv_free_node_contents"),
            free: function!("mpv_free"),
        })
    }
}

struct Player(&'static Api, Handle);
impl Drop for Player {
    fn drop(&mut self) {
        unsafe { (self.0.destroy)(self.1) }
    }
}

fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(load).as_ref()
}
impl Player {
    fn open(path: &Path, parent: Option<isize>) -> Result<Self, String> {
        crate::engine::no_links(path)?;
        crate::video::local_path(path)?;
        let api = api().ok_or("libmpv")?;
        let handle = unsafe { (api.create)() };
        if handle.is_null() {
            return Err("mpv_create".into());
        }
        let p = Self(api, handle);
        let wid = (parent.unwrap_or_default() as u32).to_string();
        let format = super::video::demuxer(path).ok_or("format")?;
        let options: &[(&str, &str)] = if parent.is_some() {
            &[
                ("wid", &wid),
                ("keep-open", "yes"),
                ("vo", "gpu-next"),
                ("gpu-api", "d3d11"),
                ("hwdec", "auto"),
            ]
        } else {
            &[("vo","null"),("pause","yes"),("aid","no"),("sid","no"),("hwdec","no"),("vd-lavc-threads","2"),
              ("vf","lavfi=[scale=320:320:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear]")]
        };
        for (key, value) in [
            ("config", "no"),
            ("load-scripts", "no"),
            ("ytdl", "no"),
            ("osc", "no"),
            ("input-default-bindings", "no"),
            ("input-vo-keyboard", "no"),
            ("access-references", "no"),
            ("sub-auto", "no"),
            ("audio-file-auto", "no"),
            ("demuxer", "lavf"),
            ("demuxer-lavf-format", format),
            ("demuxer-lavf-o", "protocol_whitelist=file"),
            ("cache", "no"),
            ("demuxer-max-bytes", "64MiB"),
            ("osd-level", "0"),
        ]
        .into_iter()
        .chain(options.iter().copied())
        {
            let k = CString::new(key).unwrap();
            let v = CString::new(value).unwrap();
            if unsafe { (api.option)(handle, k.as_ptr(), v.as_ptr()) } < 0 {
                return Err(key.into());
            }
        }
        if unsafe { (api.init)(handle) } < 0 {
            return Err("mpv_initialize".into());
        }
        p.command(&["loadfile", path.to_str().ok_or("path")?, "replace"])?;
        Ok(p)
    }

    fn command(&self, args: &[&str]) -> Result<(), String> {
        let values: Vec<_> = args
            .iter()
            .map(|s| CString::new(*s))
            .collect::<Result<_, _>>()
            .map_err(|_| "argument")?;
        let mut raw: Vec<Text> = values.iter().map(|s| s.as_ptr()).collect();
        raw.push(std::ptr::null());
        if unsafe { (self.0.command)(self.1, raw.as_ptr()) } < 0 {
            return Err(args[0].into());
        }
        Ok(())
    }

    fn property(&self, name: &str) -> String {
        let k = CString::new(name).unwrap();
        unsafe {
            let raw = (self.0.get)(self.1, k.as_ptr());
            if raw.is_null() {
                return String::new();
            }
            let s = CStr::from_ptr(raw).to_string_lossy().into_owned();
            (self.0.free)(raw.cast());
            s
        }
    }
    fn number(&self, key: &str) -> f64 {
        self.property(key)
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .unwrap_or_default()
    }
}

#[derive(Clone, Default, serde::Serialize)]
pub(super) struct Status {
    ready: bool,
    failed: Option<String>,
    paused: bool,
    eof: bool,
    width: u32,
    height: u32,
    fps: f64,
    time: f64,
    audio: f64,
    hw: String,
    dropped: u32,
}

#[derive(serde::Deserialize)]
pub(super) enum Control {
    Play,
    Pause,
    Seek(f64),
    Volume(f64),
    Move([i32; 4]),
    Stop,
}

struct Surface {
    window: tauri::WebviewWindow,
    hwnd: isize,
}
impl Drop for Surface {
    fn drop(&mut self) {
        let handle = self.hwnd;
        let _ = self.window.run_on_main_thread(move || unsafe {
            let _ = DestroyWindow(HWND(handle as Handle));
        });
    }
}

pub(super) struct Session {
    surface: Arc<Surface>,
    sender: mpsc::SyncSender<Control>,
    status: Arc<Mutex<Status>>,
}

fn bounds(window: &tauri::WebviewWindow, [x, y, w, h]: [i32; 4]) -> Result<[i32; 4], String> {
    let mut rect = RECT::default();
    unsafe { GetClientRect(window.hwnd().map_err(super::err)?, &mut rect) }.map_err(super::err)?;
    if x < 0 || y < 0 || w < 1 || h < 1 || x >= rect.right || y >= rect.bottom {
        return Err("bounds".into());
    }
    Ok([x, y, w.min(rect.right - x), h.min(rect.bottom - y)])
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.sender.try_send(Control::Stop);
        unsafe {
            let _ = ShowWindowAsync(HWND(self.surface.hwnd as Handle), SW_HIDE);
        }
    }
}

impl Session {
    // Called from the main WebView2 window thread, the owner of the native child.
    pub(super) fn start(
        window: tauri::WebviewWindow,
        rect: [i32; 4],
        path: std::path::PathBuf,
    ) -> Result<Self, String> {
        crate::video::local_path(&path)?;
        let [x, y, w, h] = bounds(&window, rect)?;
        let parent = window.hwnd().map_err(super::err)?;
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE,
                windows::core::w!("STATIC"),
                windows::core::w!("AlphaDrop Playback"),
                WS_CHILD | WS_DISABLED | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                x,
                y,
                w,
                h,
                Some(parent),
                None,
                None,
                None,
            )
        }
        .map_err(super::err)?;
        let hwnd = hwnd.0 as isize;
        let surface = Arc::new(Surface { window, hwnd });
        let worker = surface.clone();
        let (sender, receiver) = mpsc::sync_channel(16);
        let status = Arc::new(Mutex::new(Status::default()));
        let shared = status.clone();
        std::thread::Builder::new()
            .name("original-video".into())
            .spawn(move || {
                if let Err(reason) = play(&path, &worker, receiver, &shared) {
                    if let Ok(mut s) = shared.lock() {
                        s.failed = Some(reason);
                    }
                }
            })
            .map_err(super::err)?;
        Ok(Self {
            surface,
            sender,
            status,
        })
    }
    pub(super) fn update(
        &self,
        window: &tauri::WebviewWindow,
        action: Option<Control>,
    ) -> Result<Status, String> {
        let state = self.status.lock().map_err(super::err)?.clone();
        if let Some(Control::Move(rect)) = action {
            let [x, y, w, h] = bounds(window, rect)?;
            unsafe {
                SetWindowPos(
                    HWND(self.surface.hwnd as Handle),
                    Some(HWND_TOP),
                    x,
                    y,
                    w,
                    h,
                    SWP_NOACTIVATE,
                )
            }
            .map_err(super::err)?;
        } else if let Some(action) = action {
            self.sender.try_send(action).map_err(super::err)?;
        }
        Ok(state)
    }
}

fn play(
    path: &Path,
    surface: &Surface,
    receiver: mpsc::Receiver<Control>,
    shared: &Mutex<Status>,
) -> Result<(), String> {
    let player = Player::open(path, Some(surface.hwnd))?;
    let start = Instant::now();
    let mut state = Status::default();
    loop {
        match receiver.recv_timeout(Duration::from_millis(90)) {
            Err(mpsc::RecvTimeoutError::Disconnected) | Ok(Control::Stop) => return Ok(()),
            Ok(Control::Play) => {
                if player.property("eof-reached") == "yes" {
                    player.command(&["seek", "0", "absolute+exact"])?;
                }
                player.command(&["set", "pause", "no"])?;
            }
            Ok(Control::Pause) => player.command(&["set", "pause", "yes"])?,
            Ok(Control::Seek(t)) => {
                player.command(&["seek", &t.max(0.0).to_string(), "absolute+exact"])?
            }
            Ok(Control::Volume(v)) => {
                player.command(&["set", "volume", &v.clamp(0.0, 100.0).to_string()])?
            }
            _ => {}
        }
        if !state.ready {
            if player.property("vo-configured") != "yes" || player.number("width") <= 0.0 {
                if start.elapsed() > Duration::from_secs(10)
                    || (start.elapsed() > Duration::from_millis(600)
                        && player.property("idle-active") == "yes")
                {
                    return Err("video-output".into());
                }
                continue;
            }
            state.width = player.number("width") as u32;
            state.height = player.number("height") as u32;
            state.fps = player.number("container-fps");
            state.hw = player.property("hwdec-current");
            state.ready = true;
            unsafe {
                let _ = ShowWindowAsync(HWND(surface.hwnd as Handle), SW_SHOWNOACTIVATE);
            }
        }
        state.time = player.number("time-pos");
        state.paused = player.property("pause") == "yes";
        state.eof = player.property("eof-reached") == "yes";
        state.audio = player.number("audio-pts");
        state.dropped = player.number("frame-drop-count") as u32;
        *shared.lock().map_err(super::err)? = state.clone();
    }
}

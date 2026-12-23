//! A paused, silent libmpv decoder. No HWND, sidecar process or temporary file.
use super::*;
use crate::app::video::Info;
use std::sync::atomic::{AtomicBool, Ordering};

const INVALID: &str = "无可用视频帧";
const EDGE: usize = 320;

impl Player {
    fn first_frame(path: &Path, cancel: &AtomicBool) -> Result<Self, String> {
        if cancel.load(Ordering::Acquire) {
            return Err(INVALID.into());
        }
        let p = Self::open(path, None)?;
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline && !cancel.load(Ordering::Acquire) {
            // mpv_event starts with event_id. Read it before the next wait.
            let event = unsafe { (p.0.wait)(p.1, 0.04) };
            if event.is_null() {
                break;
            }
            match unsafe { *event } {
                21 => return Ok(p), // MPV_EVENT_PLAYBACK_RESTART
                1 | 7 => break,     // SHUTDOWN or END_FILE
                _ => {}
            }
        }
        Err(INVALID.into())
    }
}

pub(crate) fn available() -> bool {
    api().is_some()
}

pub(crate) fn probe(path: &Path, cancel: &AtomicBool) -> Option<Info> {
    let p = Player::first_frame(path, cancel).ok()?;
    // aid=no avoids opening an audio device. Track metadata is still available.
    let audio = (0..(p.number("track-list/count") as usize).min(256))
        .find(|i| p.property(&format!("track-list/{i}/type")) == "audio")
        .map(|i| p.property(&format!("track-list/{i}/codec")));
    Info::new(
        p.number("duration"),
        &p.property("video-format"),
        &p.property("video-dec-params/pixelformat"),
        audio.as_deref(),
    )
}

// libmpv v2 client.h: mpv_node, mpv_node_list and mpv_byte_array.
// Only the returned map and its typed children are accessed. The root owns them.
#[repr(C)]
#[derive(Clone, Copy)]
union Value {
    number: i64,
    ptr: *const c_void,
}
#[repr(C)]
pub(super) struct Node {
    value: Value,
    kind: i32,
}
#[repr(C)]
struct List {
    count: i32,
    values: *const Node,
    keys: *const Text,
}
#[repr(C)]
struct Bytes {
    data: *const u8,
    size: usize,
}
struct Shot<'a>(&'a Api, Node);
impl Drop for Shot<'_> {
    fn drop(&mut self) {
        unsafe { (self.0.release)(&mut self.1) }
    }
}
impl Shot<'_> {
    fn field(&self, key: &[u8], kind: i32) -> Result<&Node, String> {
        if self.1.kind != 8 {
            return Err(INVALID.into());
        } // MPV_FORMAT_NODE_MAP
        unsafe {
            let map = self.1.value.ptr.cast::<List>().as_ref().ok_or(INVALID)?;
            if map.keys.is_null() || map.values.is_null() || !(1..=64).contains(&map.count) {
                return Err(INVALID.into());
            }
            for i in 0..map.count as usize {
                let k = *map.keys.add(i);
                let v = &*map.values.add(i);
                if v.kind == kind && !k.is_null() && CStr::from_ptr(k).to_bytes() == key {
                    return Ok(v);
                }
            }
        }
        Err(INVALID.into())
    }
    fn dimension(&self, key: &[u8]) -> Result<usize, String> {
        let n = unsafe { self.field(key, 4)?.value.number }; // MPV_FORMAT_INT64
        usize::try_from(n).map_err(|_| INVALID.into())
    }
    fn jpeg(&self) -> Result<Vec<u8>, String> {
        let w = self.dimension(b"w")?;
        let h = self.dimension(b"h")?;
        let stride = self.dimension(b"stride")?;
        let rgba = unsafe {
            let format = self.field(b"format", 1)?.value.ptr.cast::<c_char>();
            if format.is_null() || CStr::from_ptr(format).to_bytes() != b"rgba" {
                return Err(INVALID.into());
            }
            let data = self
                .field(b"data", 9)?
                .value
                .ptr
                .cast::<Bytes>()
                .as_ref()
                .ok_or(INVALID)?;
            if data.data.is_null() || data.size > 2 * 1024 * 1024 {
                return Err(INVALID.into());
            }
            std::slice::from_raw_parts(data.data, data.size)
        };
        encode(rgba, w, h, stride)
    }
}

fn encode(rgba: &[u8], w: usize, h: usize, stride: usize) -> Result<Vec<u8>, String> {
    if !(1..=EDGE).contains(&w)
        || !(1..=EDGE).contains(&h)
        || stride < w * 4
        || stride.checked_mul(h).is_none_or(|len| len > rgba.len())
    {
        return Err(INVALID.into());
    }
    let mut rgb = Vec::with_capacity(w * h * 3);
    for row in rgba.chunks_exact(stride).take(h) {
        for pixel in row[..w * 4].chunks_exact(4) {
            rgb.extend_from_slice(&pixel[..3]);
        }
    }
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 82)
        .encode(&rgb, w as u32, h as u32, image::ExtendedColorType::Rgb8)
        .map_err(crate::app::err)?;
    Ok(jpeg)
}

pub(crate) fn thumbnail(path: &Path) -> Result<Vec<u8>, String> {
    let p = Player::first_frame(path, &AtomicBool::new(false))?;
    let args = [
        c"screenshot-raw".as_ptr(),
        c"video".as_ptr(),
        c"rgba".as_ptr(),
        std::ptr::null(),
    ];
    let mut node = Node {
        value: Value { number: 0 },
        kind: 0,
    };
    if unsafe { (p.0.command_ret)(p.1, args.as_ptr(), &mut node) } < 0 {
        return Err(INVALID.into());
    }
    Shot(p.0, node).jpeg()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frame_bounds_and_padding() {
        for (w, h, s) in [
            (0, 1, 8),
            (1, 321, 8),
            (2, 1, 4),
            (1, 2, usize::MAX),
            (1, 3, 8),
        ] {
            assert!(encode(&[0; 16], w, h, s).is_err());
        }
        let jpeg = encode(
            &[240, 0, 0, 255, 0, 0, 0, 0, 240, 0, 0, 255, 0, 0, 0, 0],
            1,
            2,
            8,
        )
        .unwrap();
        let frame = image::load_from_memory(&jpeg).unwrap().to_rgb8();
        assert_eq!(frame.dimensions(), (1, 2));
        assert!(frame.get_pixel(0, 1)[0] > 220);
    }
}

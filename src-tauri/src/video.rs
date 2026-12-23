//! Read-only video thumbnails on a blocking worker. The caller validates the source path.

#[cfg(not(windows))]
use std::path::Path;

#[cfg(not(windows))]
pub(crate) fn thumbnail(_path: &Path) -> Result<Vec<u8>, String> {
    Err("此系统无法生成视频缩略图".into())
}

#[cfg(windows)]
pub(crate) use windows_thumbnail::{local_path, thumbnail};

#[cfg(windows)]
mod windows_thumbnail {
    use std::{
        os::windows::ffi::OsStrExt,
        path::{self, Component, Path, Prefix},
        ptr,
        time::{Duration, Instant},
    };

    use image::{codecs::jpeg::JpegEncoder, imageops, Rgb, RgbImage};
    use windows::{
        core::{Interface, GUID, PCWSTR},
        Win32::{
            Foundation::RPC_E_CHANGED_MODE,
            Media::MediaFoundation::*,
            Storage::FileSystem::GetDriveTypeW,
            System::Com::{
                CoInitializeEx, CoUninitialize, StructuredStorage::PROPVARIANT,
                COINIT_MULTITHREADED,
            },
        },
    };

    const EDGE: u32 = 320;
    const MAX_VIDEO_EDGE: u32 = 8192;
    const MAX_VIDEO_PIXELS: u64 = 8192 * 4608;
    const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
    const ALL_STREAMS: u32 = MF_SOURCE_READER_ALL_STREAMS.0 as u32;
    const SOURCE: u32 = MF_SOURCE_READER_MEDIASOURCE.0 as u32;

    pub(crate) fn thumbnail(path: &Path) -> Result<Vec<u8>, String> {
        let path = local_path(path)?;
        let _com = ComApartment::enter()?;
        let _mf = MediaFoundation::start()?;

        // Let the video processor scale frames close to the decoder when it can.
        // Some older codecs only accept RGB32 at the native frame size.
        let deadline = Instant::now() + Duration::from_secs(3);
        let image = decode(&path, true, deadline).or_else(|error| {
            if Instant::now() >= deadline {
                Err(error)
            } else {
                decode(&path, false, deadline)
            }
        })?;
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, 80)
            .encode_image(&image)
            .map_err(|error| error.to_string())?;
        Ok(jpeg)
    }

    pub(crate) fn local_path(path: &Path) -> Result<Vec<u16>, String> {
        let absolute = path::absolute(path).map_err(|error| error.to_string())?;
        let Some(Component::Prefix(prefix)) = absolute.components().next() else {
            return Err("视频缩略图需要本地文件路径".into());
        };
        let drive = match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => drive,
            _ => return Err("视频缩略图需要本地文件路径".into()),
        };
        let root = [u16::from(drive), b':' as u16, b'\\' as u16, 0];
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) };
        // GetDriveTypeW values for removable, fixed, optical and RAM drives.
        if !matches!(drive_type, 2 | 3 | 5 | 6) {
            return Err("视频缩略图需要本地文件路径".into());
        }
        let mut wide: Vec<_> = absolute.as_os_str().encode_wide().collect();
        if wide.contains(&0) {
            return Err("视频文件路径无效".into());
        }
        wide.push(0);
        Ok(wide)
    }

    struct ComApartment(bool);

    impl ComApartment {
        fn enter() -> Result<Self, String> {
            let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if result == RPC_E_CHANGED_MODE {
                // COM is already initialized with a different apartment on this thread.
                return Ok(Self(false));
            }
            result.ok().map_err(windows_error)?;
            Ok(Self(true))
        }
    }

    impl Drop for ComApartment {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct MediaFoundation;

    impl MediaFoundation {
        fn start() -> Result<Self, String> {
            unsafe { MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) }.map_err(windows_error)?;
            Ok(Self)
        }
    }

    impl Drop for MediaFoundation {
        fn drop(&mut self) {
            let _ = unsafe { MFShutdown() };
        }
    }

    fn windows_error(error: windows::core::Error) -> String {
        format!("无法生成视频缩略图，{error}")
    }

    fn decode(path: &[u16], advanced: bool, deadline: Instant) -> Result<RgbImage, String> {
        let reader = open_reader(path, advanced).map_err(windows_error)?;
        let native = unsafe { reader.GetNativeMediaType(VIDEO, 0) }.map_err(windows_error)?;
        let (width, height) = frame_size(&native)?;
        let rotation = unsafe { native.GetUINT32(&MF_MT_VIDEO_ROTATION) }.unwrap_or(0);
        let ratio = unsafe { native.GetUINT64(&MF_MT_PIXEL_ASPECT_RATIO) }.unwrap_or(0);
        let target = thumbnail_size(width, height, ratio);

        set_output(&reader, advanced.then_some(target)).map_err(windows_error)?;

        let near_start = seek_near_start(&reader);
        let mut sample = read_frame(&reader, deadline);
        if !matches!(&sample, Ok(Some(_)))
            && near_start
            && Instant::now() < deadline
            && seek(&reader, 0)
        {
            sample = read_frame(&reader, deadline);
        }
        let sample = sample?.ok_or("视频流中没有可用画面")?;
        let actual = unsafe { reader.GetCurrentMediaType(VIDEO) }.map_err(windows_error)?;
        let (width, height) = frame_size(&actual)?;
        if unsafe { actual.GetGUID(&MF_MT_SUBTYPE) }.map_err(windows_error)? != MFVideoFormat_RGB32
        {
            return Err("视频解码器输出了不支持的像素格式".into());
        }
        let buffer = unsafe { sample.ConvertToContiguousBuffer() }.map_err(windows_error)?;
        let image = read_pixels(&buffer, &actual, width, height, target)?;
        Ok(match rotation {
            90 => imageops::rotate90(&image),
            180 => imageops::rotate180(&image),
            270 => imageops::rotate270(&image),
            _ => image,
        })
    }

    fn open_reader(path: &[u16], advanced: bool) -> windows::core::Result<IMFSourceReader> {
        unsafe {
            let file = MFCreateFile(
                MF_ACCESSMODE_READ,
                MF_OPENMODE_FAIL_IF_NOT_EXIST,
                MF_FILEFLAGS_NONE,
                PCWSTR(path.as_ptr()),
            )?;
            if let Ok(attributes) = file.cast::<IMFAttributes>() {
                let _ = attributes.SetString(&MF_BYTESTREAM_ORIGIN_NAME, PCWSTR(path.as_ptr()));
            }
            let mut attributes = None;
            MFCreateAttributes(&mut attributes, 1)?;
            let attributes = attributes.ok_or_else(windows::core::Error::empty)?;
            let processing = if advanced {
                MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING
            } else {
                MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING
            };
            attributes.SetUINT32(&processing, 1)?;
            let reader = MFCreateSourceReaderFromByteStream(&file, &attributes)?;
            reader.SetStreamSelection(ALL_STREAMS, false)?;
            reader.SetStreamSelection(VIDEO, true)?;
            Ok(reader)
        }
    }

    fn set_output(reader: &IMFSourceReader, size: Option<(u32, u32)>) -> windows::core::Result<()> {
        unsafe {
            let media_type = MFCreateMediaType()?;
            media_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            media_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)?;
            if let Some((width, height)) = size {
                media_type.SetUINT64(&MF_MT_FRAME_SIZE, pair_value(width, height))?;
                media_type.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair_value(1, 1))?;
            }
            reader.SetCurrentMediaType(VIDEO, None, &media_type)
        }
    }

    fn seek_near_start(reader: &IMFSourceReader) -> bool {
        let duration = unsafe { reader.GetPresentationAttribute(SOURCE, &MF_PD_DURATION) }
            .ok()
            .and_then(|value| u64::try_from(&value).ok())
            .unwrap_or(0);
        // MF uses 100 ns units. Avoid scanning a long clip to find its thumbnail.
        let offset = (duration / 8).min(7_500_000) as i64;
        offset >= 1_000_000 && seek(reader, offset)
    }

    fn seek(reader: &IMFSourceReader, ticks: i64) -> bool {
        let position = PROPVARIANT::from(ticks);
        unsafe { reader.SetCurrentPosition(&GUID::zeroed(), &position) }.is_ok()
    }

    fn read_frame(
        reader: &IMFSourceReader,
        deadline: Instant,
    ) -> Result<Option<IMFSample>, String> {
        for _ in 0..16 {
            if Instant::now() >= deadline {
                break;
            }
            let mut flags = 0;
            let mut sample = None;
            unsafe { reader.ReadSample(VIDEO, 0, None, Some(&mut flags), None, Some(&mut sample)) }
                .map_err(windows_error)?;
            if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
                return Err("视频解码器未能读取画面".into());
            }
            if sample.is_some() || flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                return Ok(sample);
            }
        }
        Ok(None)
    }

    fn pair_value(high: u32, low: u32) -> u64 {
        (u64::from(high) << 32) | u64::from(low)
    }

    fn frame_size(media_type: &IMFMediaType) -> Result<(u32, u32), String> {
        let pair = unsafe { media_type.GetUINT64(&MF_MT_FRAME_SIZE) }.map_err(windows_error)?;
        let (width, height) = ((pair >> 32) as u32, pair as u32);
        if !(1..=MAX_VIDEO_EDGE).contains(&width)
            || !(1..=MAX_VIDEO_EDGE).contains(&height)
            || u64::from(width) * u64::from(height) > MAX_VIDEO_PIXELS
        {
            return Err("视频画面尺寸超出缩略图解码范围".into());
        }
        Ok((width, height))
    }

    fn thumbnail_size(width: u32, height: u32, ratio: u64) -> (u32, u32) {
        let (x, y) = ((ratio >> 32) as u32, ratio as u32);
        let (x, y) = if x == 0 || y == 0 { (1, 1) } else { (x, y) };
        let aspect = f64::from(width) * f64::from(x) / (f64::from(height) * f64::from(y));
        let max = f64::from(width.max(height).min(EDGE));
        let (w, h) = if aspect >= 1.0 {
            (max, max / aspect)
        } else {
            (max * aspect, max)
        };
        (w.round().max(1.0) as u32, h.round().max(1.0) as u32)
    }

    fn read_pixels(
        buffer: &IMFMediaBuffer,
        media_type: &IMFMediaType,
        width: u32,
        height: u32,
        target: (u32, u32),
    ) -> Result<RgbImage, String> {
        if let Ok(buffer2d) = buffer.cast::<IMF2DBuffer2>() {
            let mut first = ptr::null_mut();
            let mut start = ptr::null_mut();
            let mut pitch = 0;
            let mut length = 0;
            unsafe {
                buffer2d.Lock2DSize(
                    MF2DBuffer_LockFlags_Read,
                    &mut first,
                    &mut pitch,
                    &mut start,
                    &mut length,
                )
            }
            .map_err(windows_error)?;
            let first_offset = first.addr().checked_sub(start.addr());
            // The COM lock keeps the allocation readable while we sample pixels.
            let result =
                unsafe { sample_rgb(start, length, first_offset, pitch, (width, height), target) };
            let _ = unsafe { buffer2d.Unlock2D() };
            return result;
        }

        // A plain IMFMediaBuffer exposes the contiguous representation described by the media type.
        let stride = match unsafe { media_type.GetUINT32(&MF_MT_DEFAULT_STRIDE) } {
            Ok(stride) => stride as i32,
            Err(_) => unsafe { MFGetStrideForBitmapInfoHeader(MFVideoFormat_RGB32.data1, width) }
                .map_err(windows_error)?,
        };
        let offset = if stride < 0 {
            (stride.unsigned_abs() as usize).checked_mul(height as usize - 1)
        } else {
            Some(0)
        };
        let mut start = ptr::null_mut();
        let mut length = 0;
        unsafe { buffer.Lock(&mut start, None, Some(&mut length)) }.map_err(windows_error)?;
        let result = unsafe { sample_rgb(start, length, offset, stride, (width, height), target) };
        let _ = unsafe { buffer.Unlock() };
        result
    }

    // `start..start + length` must refer to one readable allocation for the call.
    unsafe fn sample_rgb(
        start: *const u8,
        length: u32,
        first: Option<usize>,
        stride: i32,
        (width, height): (u32, u32),
        (out_w, out_h): (u32, u32),
    ) -> Result<RgbImage, String> {
        let invalid = "视频画面缓冲区无效";
        let first = first.ok_or(invalid)?;
        let length = length as usize;
        let row = width as usize * 4;
        let step = stride.unsigned_abs() as usize;
        let span = step.checked_mul(height as usize - 1).ok_or(invalid)?;
        let last = if stride < 0 {
            first.checked_sub(span)
        } else {
            first.checked_add(span)
        }
        .ok_or(invalid)?;
        let end = first.max(last).checked_add(row).ok_or(invalid)?;
        if start.is_null() || row > step || end > length || length > isize::MAX as usize {
            return Err(invalid.into());
        }
        // Sample only the thumbnail-sized grid. Even fallback decoding avoids copying
        // the full-size BGRA buffer into a second 4K/8K image in Rust.
        Ok(RgbImage::from_fn(out_w, out_h, |x, y| {
            let x = ((2 * u64::from(x) + 1) * u64::from(width) / (2 * u64::from(out_w))) as usize;
            let y = ((2 * u64::from(y) + 1) * u64::from(height) / (2 * u64::from(out_h))) as usize;
            let offset = if stride < 0 {
                first - y * step
            } else {
                first + y * step
            } + x * 4;
            // Only read actual color channels. Row padding and the fourth byte of
            // RGB32 pixels need not be initialized by the decoder.
            let pixel = unsafe { start.add(offset) };
            Rgb(unsafe { [*pixel.add(2), *pixel.add(1), *pixel] })
        }))
    }
}

//! Windows RAW development for original-size viewing and JPG export.
use std::{fs, os::windows::ffi::OsStrExt, path::Path};
use windows::{
    core::{Interface, GUID, PCWSTR},
    Win32::{
        Foundation::{GENERIC_READ, HGLOBAL, RPC_E_CHANGED_MODE},
        Graphics::Imaging::{
            CLSID_WICImagingFactory, CLSID_WICRAWDecoder, CLSID_WICHeifDecoder, GUID_ContainerFormatJpeg, GUID_ContainerFormatHeif,
            GUID_ContainerFormatRaw, GUID_VendorMicrosoft, GUID_WICPixelFormat24bppBGR,
            GUID_WICPixelFormat24bppRGB, IWICBitmapDecoder, IWICBitmapSource, IWICImagingFactory,
            WICBitmapCacheOnLoad, WICBitmapDitherTypeNone, WICBitmapEncoderNoCache,
            WICBitmapInterpolationModeFant, WICBitmapPaletteTypeCustom,
            WICBitmapTransformFlipHorizontal, WICBitmapTransformFlipVertical,
            WICBitmapTransformOptions, WICBitmapTransformRotate0, WICBitmapTransformRotate180,
            WICBitmapTransformRotate270, WICBitmapTransformRotate90,
            WICDecodeMetadataCacheOnDemand, WICRect,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, IStream,
            StructuredStorage::CreateStreamOnHGlobal, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
            STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
        },
    },
};

const MAX_RAW_BYTES: u64 = 512 * 1024 * 1024;
const MAX_JPEG_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PIXELS: u64 = 96_000_000;
const MAX_DIMENSION: u32 = 16_384;
const STRIP_ROWS: u32 = 32;

// A successful CoInitializeEx (including S_FALSE) must be balanced on this thread.
struct Apartment(bool);

impl Apartment {
    fn enter() -> windows::core::Result<Self> {
        let status = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if status == RPC_E_CHANGED_MODE {
            return Ok(Self(false));
        }
        status.ok()?;
        Ok(Self(true))
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

pub(crate) fn decode_raw(path: &Path) -> Result<Vec<u8>, String> {
    check_raw_file(path)?;
    let orientation = crate::media::file_exif_orientation(path).unwrap_or(1);
    decode_frame(
        path,
        &CLSID_WICRAWDecoder,
        &GUID_ContainerFormatRaw,
        orientation,
    )
}

/// Decode the primary HEIF frame using the installed Windows image codec.
pub(crate) fn decode_heif(path: &Path, long_edge: u32) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if crate::media::unsafe_link(&metadata) || !metadata.is_file() {
        return Err("原片来源必须是普通文件".into());
    }
    if metadata.len() > MAX_RAW_BYTES {
        return Err("HEIF 文件超过 512 MiB 解码上限".into());
    }
    decode_frame_with(
        path,
        &CLSID_WICHeifDecoder,
        &GUID_ContainerFormatHeif,
        |factory, source, width, height| {
            let target = crate::media::export_dimensions(width, height, long_edge);
            unsafe {
                let bgr = factory.CreateFormatConverter()?;
                bgr.Initialize(source, &GUID_WICPixelFormat24bppBGR, WICBitmapDitherTypeNone,
                    None, 0.0, WICBitmapPaletteTypeCustom)?;
                let source: IWICBitmapSource = if target == (width, height) {
                    bgr.cast()?
                } else {
                    let scaler = factory.CreateBitmapScaler()?;
                    scaler.Initialize(&bgr, target.0, target.1, WICBitmapInterpolationModeFant)?;
                    scaler.cast()?
                };
                write_jpeg(factory, &source)
            }
        },
    ).map_err(|e| format!("HEIF_EXTENSION_REQUIRED: {e}"))
}

// A decoder-specific scaler can downsample JPEG blocks before materializing
// RGB. Only the bounded scaled frame is cached for non-sequential rotation.
pub(crate) fn jpeg_preview(
    bytes: &[u8],
    dimensions: (u32, u32),
    edge: u32,
    orientation: u32,
) -> Result<Vec<u8>, String> {
    use windows::Win32::Graphics::Imaging::CLSID_WICJpegDecoder;
    let (width, height) = dimensions;
    if bytes.is_empty() || bytes.len() as u64 > MAX_JPEG_BYTES || edge == 0 || edge > 2560
        || width == 0 || height == 0 || width > MAX_DIMENSION || height > MAX_DIMENSION
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("JPEG 预览超出尺寸限制".into());
    }
    let _apartment = Apartment::enter().map_err(|e| e.to_string())?;
    // The stream borrows the immutable input only within this scope. We do not
    // expose metadata writers or return a COM object backed by the slice.
    let result: Result<Vec<u8>, DecodeError> = unsafe {
        (|| {
            let factory: IWICImagingFactory =
                CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let stream = factory.CreateStream()?;
            stream.InitializeFromMemory(bytes)?;
            let decoder: IWICBitmapDecoder =
                CoCreateInstance(&CLSID_WICJpegDecoder, None, CLSCTX_INPROC_SERVER)?;
            decoder.Initialize(&stream, WICDecodeMetadataCacheOnDemand)?;
            let frame = decoder.GetFrame(0)?;
            let (mut w, mut h) = (0, 0);
            frame.GetSize(&mut w, &mut h)?;
            if (w, h) != dimensions {
                return Err("JPEG 帧尺寸不一致".into());
            }
            let (out_w, out_h) = crate::media::export_dimensions(w, h, edge);
            let scaler = factory.CreateBitmapScaler()?;
            scaler.Initialize(&frame, out_w, out_h, WICBitmapInterpolationModeFant)?;
            let bgr = factory.CreateFormatConverter()?;
            bgr.Initialize(&scaler, &GUID_WICPixelFormat24bppBGR,
                WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;
            let bitmap = factory.CreateBitmapFromSource(&bgr, WICBitmapCacheOnLoad)?;
            let transform = exif_transform(orientation);
            let source: IWICBitmapSource = if transform == WICBitmapTransformRotate0 {
                bitmap.cast()?
            } else {
                let rotator = factory.CreateBitmapFlipRotator()?;
                rotator.Initialize(&bitmap, transform)?;
                rotator.cast()?
            };
            write_jpeg(&factory, &source)
        })()
    };
    result.map_err(|e| e.to_string())
}

fn check_raw_file(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if crate::media::unsafe_link(&metadata) || !metadata.is_file() {
        return Err("原片来源必须是普通文件".into());
    }
    if metadata.len() > MAX_RAW_BYTES {
        return Err("ARW 文件超过 512 MiB RAW 解码上限".into());
    }
    Ok(())
}

pub(crate) fn decode_raw_for_export(
    path: &Path,
    long_edge: u32,
) -> Result<image::RgbImage, String> {
    check_raw_file(path)?;
    decode_frame_with(
        path,
        &CLSID_WICRAWDecoder,
        &GUID_ContainerFormatRaw,
        |factory, source, width, height| {
            read_export_pixels(factory, source, width, height, long_edge)
        },
    )
}

fn read_export_pixels(
    factory: &IWICImagingFactory,
    source: &IWICBitmapSource,
    width: u32,
    height: u32,
    long_edge: u32,
) -> Result<image::RgbImage, DecodeError> {
    let target = crate::media::export_dimensions(width, height, long_edge);
    unsafe {
        let rgb = factory.CreateFormatConverter()?;
        rgb.Initialize(
            source,
            &GUID_WICPixelFormat24bppRGB,
            WICBitmapDitherTypeNone,
            None,
            0.0,
            WICBitmapPaletteTypeCustom,
        )?;
        let source: IWICBitmapSource = if target == (width, height) {
            rgb.cast()?
        } else {
            let scaler = factory.CreateBitmapScaler()?;
            scaler.Initialize(&rgb, target.0, target.1, WICBitmapInterpolationModeFant)?;
            scaler.cast()?
        };
        let stride = target.0 * 3;
        let mut pixels = vec![0; (stride * target.1) as usize];
        source.CopyPixels(std::ptr::null(), stride, &mut pixels)?;
        image::RgbImage::from_raw(target.0, target.1, pixels)
            .ok_or_else(|| "WIC RGB 缓冲区尺寸无效".into())
    }
}

type DecodeError = Box<dyn std::error::Error>;

fn decode_frame(
    path: &Path,
    decoder_class: &GUID,
    container_format: &GUID,
    orientation: u32,
) -> Result<Vec<u8>, String> {
    decode_frame_with(
        path,
        decoder_class,
        container_format,
        |factory, source, _, _| {
            unsafe {
                let bgr = factory.CreateFormatConverter()?;
                bgr.Initialize(
                    source,
                    &GUID_WICPixelFormat24bppBGR,
                    WICBitmapDitherTypeNone,
                    None,
                    0.0,
                    WICBitmapPaletteTypeCustom,
                )?;
                let transform = exif_transform(orientation);
                let source: IWICBitmapSource = if transform == WICBitmapTransformRotate0 {
                    bgr.cast()?
                } else {
                    // Cache at most one bounded BGR frame for non-sequential reads.
                    let bitmap = factory.CreateBitmapFromSource(&bgr, WICBitmapCacheOnLoad)?;
                    let rotator = factory.CreateBitmapFlipRotator()?;
                    rotator.Initialize(&bitmap, transform)?;
                    rotator.cast()?
                };
                write_jpeg(factory, &source)
            }
        },
    )
}

fn decode_frame_with<T>(
    path: &Path,
    decoder_class: &GUID,
    container_format: &GUID,
    process: impl FnOnce(&IWICImagingFactory, &IWICBitmapSource, u32, u32) -> Result<T, DecodeError>,
) -> Result<T, String> {
    let mut filename: Vec<u16> = path.as_os_str().encode_wide().collect();
    if filename.contains(&0) {
        return Err("图片路径含空字符".into());
    }
    filename.push(0);
    let _apartment = Apartment::enter().map_err(|e| format!("WIC COM 初始化失败：{e}"))?;

    // All interfaces and the filename buffer remain alive on this COM thread.
    let result: Result<T, DecodeError> = unsafe {
        (|| {
            let factory: IWICImagingFactory =
                CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let input = factory.CreateStream()?;
            input.InitializeFromFilename(PCWSTR(filename.as_ptr()), GENERIC_READ.0)?;
            // An ARW's TIFF header can also match the generic TIFF decoder.
            let decoder: IWICBitmapDecoder =
                CoCreateInstance(decoder_class, None, CLSCTX_INPROC_SERVER)?;
            decoder.Initialize(&input, WICDecodeMetadataCacheOnDemand)?;
            if decoder.GetContainerFormat()? != *container_format {
                return Err("WIC 解码器返回了意外的图片格式".into());
            }
            let frame = decoder.GetFrame(0)?;
            let mut width = 0;
            let mut height = 0;
            frame.GetSize(&mut width, &mut height)?;
            // The base output dimensions come from GetFrame. EXIF may swap axes.
            if width == 0
                || height == 0
                || width > MAX_DIMENSION
                || height > MAX_DIMENSION
                || u64::from(width) * u64::from(height) > MAX_PIXELS
            {
                return Err("WIC 帧尺寸超过原片查看上限".into());
            }

            process(&factory, &frame.cast()?, width, height)
        })()
    };
    result.map_err(|e: DecodeError| format!("WIC 解码失败：{e}"))
}

fn exif_transform(orientation: u32) -> WICBitmapTransformOptions {
    match orientation {
        2 => WICBitmapTransformFlipHorizontal,
        3 => WICBitmapTransformRotate180,
        4 => WICBitmapTransformFlipVertical,
        // WIC applies the flip before the rotation in a combined transform.
        5 => WICBitmapTransformOptions(
            WICBitmapTransformRotate90.0 | WICBitmapTransformFlipVertical.0,
        ),
        6 => WICBitmapTransformRotate90,
        7 => WICBitmapTransformOptions(
            WICBitmapTransformRotate90.0 | WICBitmapTransformFlipHorizontal.0,
        ),
        8 => WICBitmapTransformRotate270,
        _ => WICBitmapTransformRotate0,
    }
}

fn write_jpeg(
    factory: &IWICImagingFactory,
    source: &IWICBitmapSource,
) -> Result<Vec<u8>, DecodeError> {
    // The bounded BGR source supplies small strips to the encoder.
    unsafe {
        let mut width = 0;
        let mut height = 0;
        source.GetSize(&mut width, &mut height)?;
        let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
        let encoder = factory.CreateEncoder(&GUID_ContainerFormatJpeg, &GUID_VendorMicrosoft)?;
        encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
        let mut frame = None;
        let mut options = None;
        encoder.CreateNewFrame(&mut frame, &mut options)?;
        let frame = frame.ok_or("WIC 未创建 JPEG 帧")?;
        frame.Initialize(options.as_ref())?;
        frame.SetSize(width, height)?;
        let mut format = GUID_WICPixelFormat24bppBGR;
        frame.SetPixelFormat(&mut format)?;
        if format != GUID_WICPixelFormat24bppBGR {
            return Err("WIC JPEG 编码器未接受 BGR 像素".into());
        }

        let stride = width * 3;
        let mut strip = vec![0; (stride * STRIP_ROWS.min(height)) as usize];
        for top in (0..height).step_by(STRIP_ROWS as usize) {
            let rows = STRIP_ROWS.min(height - top);
            let rect = WICRect {
                X: 0,
                Y: top as i32,
                Width: width as i32,
                Height: rows as i32,
            };
            let pixels = &mut strip[..(stride * rows) as usize];
            source.CopyPixels(&rect, stride, pixels)?;
            frame.WritePixels(rows, stride, pixels)?;
            jpeg_length(&stream)?;
        }
        frame.Commit()?;
        encoder.Commit()?;

        let length = jpeg_length(&stream)?;
        if length == 0 {
            return Err("WIC 未生成 JPEG 数据".into());
        }
        let mut jpeg = vec![0; length as usize];
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut read = 0;
        stream
            .Read(jpeg.as_mut_ptr().cast(), length as u32, Some(&mut read))
            .ok()?;
        if u64::from(read) != length {
            return Err("WIC JPEG 缓冲区读取不完整".into());
        }
        Ok(jpeg)
    }
}

fn jpeg_length(stream: &IStream) -> Result<u64, DecodeError> {
    let mut stat = STATSTG::default();
    unsafe { stream.Stat(&mut stat, STATFLAG_NONAME)? };
    if stat.cbSize > MAX_JPEG_BYTES {
        return Err("WIC JPEG 超过 64 MiB 原片查看上限".into());
    }
    Ok(stat.cbSize)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{codecs::jpeg::JpegEncoder, ExtendedColorType, Rgb, RgbImage};
    use windows::Win32::Graphics::Imaging::CLSID_WICJpegDecoder;

    #[test]
    fn jpeg_preview_scales_before_rotation_and_checks_dimensions() {
        let mut bytes = Vec::new();
        let input = RgbImage::from_pixel(3000, 2000, Rgb([220, 45, 77]));
        JpegEncoder::new_with_quality(&mut bytes, 90).encode_image(&input).unwrap();
        for (edge, orientation, size) in [(320, 1, (320, 213)), (2560, 6, (1707, 2560))] {
            let jpeg = jpeg_preview(&bytes, (3000, 2000), edge, orientation).unwrap();
            let photo = image::load_from_memory(&jpeg).unwrap().into_rgb8();
            assert_eq!(photo.dimensions(), size);
            assert!(photo.get_pixel(1, 1)[0].abs_diff(220) < 8);
        }
        assert!(jpeg_preview(&bytes, (90, 90), 320, 1).is_err());
        assert!(jpeg_preview(&bytes, (3000, 2000), 4096, 1).is_err());
    }

    #[test]
    fn wic_export_reads_scaled_rgb_pixels() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.jpg");
        let mut file = fs::File::create(&path).unwrap();
        let pixels = RgbImage::from_pixel(120, 80, Rgb([232, 41, 96]));
        JpegEncoder::new_with_quality(&mut file, 95)
            .encode_image(&pixels)
            .unwrap();
        drop(file);
        let scaled = decode_frame_with(
            &path,
            &CLSID_WICJpegDecoder,
            &GUID_ContainerFormatJpeg,
            |factory, source, width, height| read_export_pixels(factory, source, width, height, 60),
        )
        .unwrap();
        assert_eq!(scaled.dimensions(), (60, 40));
        for (actual, expected) in scaled.get_pixel(0, 0).0.into_iter().zip([232, 41, 96]) {
            assert!(actual.abs_diff(expected) < 6);
        }
    }

    #[test]
    fn wic_full_frame_preserves_dimensions_and_applies_all_exif_orientations() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("方向.jpeg");
        let colors = [
            Rgb([240, 16, 16]),
            Rgb([16, 240, 16]),
            Rgb([16, 16, 240]),
            Rgb([240; 3]),
        ];
        let input = RgbImage::from_fn(80, 48, |x, y| {
            colors[usize::from(x >= 40) + 2 * usize::from(y >= 24)]
        });
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, 95)
            .encode(input.as_raw(), 80, 48, ExtendedColorType::Rgb8)
            .unwrap();
        fs::write(&path, jpeg).unwrap();

        let corner_order = [
            [0, 1, 2, 3],
            [1, 0, 3, 2],
            [3, 2, 1, 0],
            [2, 3, 0, 1],
            [0, 2, 1, 3],
            [2, 0, 3, 1],
            [3, 1, 2, 0],
            [1, 3, 0, 2],
        ];
        for (index, order) in corner_order.iter().enumerate() {
            let orientation = index as u32 + 1;
            let jpeg = decode_frame(
                &path,
                &CLSID_WICJpegDecoder,
                &GUID_ContainerFormatJpeg,
                orientation,
            )
            .unwrap();
            let decoded = image::load_from_memory(&jpeg).unwrap().into_rgb8();
            let (width, height) = decoded.dimensions();
            assert_eq!(
                (width, height),
                if orientation >= 5 { (48, 80) } else { (80, 48) }
            );
            for ((x, y), color) in [
                (8, 8),
                (width - 9, 8),
                (8, height - 9),
                (width - 9, height - 9),
            ]
            .into_iter()
            .zip(order)
            {
                for (actual, expected) in
                    decoded.get_pixel(x, y).0.into_iter().zip(colors[*color].0)
                {
                    assert!(
                        actual.abs_diff(expected) < 30,
                        "orientation {orientation}: unexpected pixel at ({x}, {y})"
                    );
                }
            }
        }
    }
}

use jpeg_decoder::{Decoder, PixelFormat};
use std::{io::Cursor, ops::Range};

const ISO: &[u8] = b"urn:iso:std:iso:ts:21496:-1\0";
const XMP: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";

type Check<T> = Result<T, String>;

fn invalid(reason: &str) -> String {
    format!("Ultra HDR 校验失败：{reason}")
}

struct Segment<'a> {
    marker: u8,
    position: usize,
    payload: &'a [u8],
}

struct Header<'a> {
    segments: Vec<Segment<'a>>,
    scan: usize,
}

fn header(data: &[u8]) -> Check<Header<'_>> {
    if !data.starts_with(&[0xff, 0xd8]) {
        return Err(invalid("缺少 JPEG SOI"));
    }
    let mut segments = Vec::new();
    let mut at = 2;
    while data.get(at) == Some(&0xff) {
        while data.get(at) == Some(&0xff) {
            at += 1;
        }
        let marker = *data.get(at).ok_or_else(|| invalid("JPEG 标记截断"))?;
        let position = at - 1;
        at += 1;
        let length = data.get(at..at + 2).ok_or_else(|| invalid("JPEG 段截断"))?;
        let length = u16::from_be_bytes([length[0], length[1]]) as usize;
        if length < 2 {
            return Err(invalid("JPEG 段长度非法"));
        }
        let payload = data
            .get(at + 2..at + length)
            .ok_or_else(|| invalid("JPEG 段越界"))?;
        if marker == 0xda {
            return Ok(Header {
                segments,
                scan: position,
            });
        }
        segments.push(Segment {
            marker,
            position,
            payload,
        });
        at += length;
    }
    Err(invalid("找不到 JPEG 扫描段"))
}

#[derive(Clone)]
struct Entry {
    attr: u32,
    dependency: u32,
    range: Range<usize>,
}

fn entries(data: &[u8], h: &Header<'_>) -> Check<Vec<Entry>> {
    let index = parse_entries(data.len(), h)?;
    for entry in &index {
        let image = &data[entry.range.clone()];
        if !image.starts_with(&[0xff, 0xd8]) || !image.ends_with(&[0xff, 0xd9]) {
            return Err(invalid("MPF 图像边界错误"));
        }
    }
    Ok(index)
}
fn parse_entries(size: usize, h: &Header<'_>) -> Check<Vec<Entry>> {
    let mut mpfs = h
        .segments
        .iter()
        .filter(|s| s.marker == 0xe2 && s.payload.starts_with(b"MPF\0"));
    let Some(mpf) = mpfs.next() else {
        return Ok(vec![Entry {
            attr: 0,
            dependency: 0,
            range: 0..size,
        }]);
    };
    if mpfs.next().is_some() {
        return Err(invalid("重复 MPF"));
    }
    let t = &mpf.payload[4..];
    let little = match t.get(..2) {
        Some(b"II") => true,
        Some(b"MM") => false,
        _ => return Err(invalid("MPF 字节序非法")),
    };
    let u16_at = |at: usize| -> Check<u16> {
        let raw: [u8; 2] = t
            .get(at..at + 2)
            .ok_or_else(|| invalid("MPF 越界"))?
            .try_into()
            .unwrap();
        Ok(if little {
            u16::from_le_bytes(raw)
        } else {
            u16::from_be_bytes(raw)
        })
    };
    let u32_at = |at: usize| -> Check<u32> {
        let raw: [u8; 4] = t
            .get(at..at + 4)
            .ok_or_else(|| invalid("MPF 越界"))?
            .try_into()
            .unwrap();
        Ok(if little {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        })
    };
    if u16_at(2)? != 42 {
        return Err(invalid("MPF TIFF 版本非法"));
    }
    let ifd = u32_at(4)? as usize;
    let count = u16_at(ifd)? as usize;
    let mut num = None;
    let mut table = None;
    for i in 0..count {
        let at = ifd + 2 + i * 12;
        match u16_at(at)? {
            0xb001 if u16_at(at + 2)? == 4 && u32_at(at + 4)? == 1 && num.is_none() => {
                num = Some(u32_at(at + 8)? as usize)
            }
            0xb002 if u16_at(at + 2)? == 7 && table.is_none() => {
                table = Some((u32_at(at + 8)? as usize, u32_at(at + 4)? as usize))
            }
            0xb001 | 0xb002 => return Err(invalid("MPF 标签非法")),
            _ => {}
        }
    }
    let num = num
        .filter(|n| (1..=8).contains(n))
        .ok_or_else(|| invalid("MPF 图像数量非法"))?;
    let (table, bytes) = table.ok_or_else(|| invalid("MPF 缺少图像索引"))?;
    if bytes != num * 16 || table > t.len() || bytes > t.len() - table {
        return Err(invalid("MPF 图像索引长度非法"));
    }
    let mut result: Vec<Entry> = Vec::new();
    for i in 0..num {
        let at = table + i * 16;
        let length = u32_at(at + 4)? as usize;
        let offset = u32_at(at + 8)? as usize;
        let start = if i == 0 && offset == 0 {
            0
        } else if i != 0 && offset != 0 {
            mpf.position + 8 + offset
        } else {
            return Err(invalid("MPF 图像偏移非法"));
        };
        let range = start
            ..start
                .checked_add(length)
                .ok_or_else(|| invalid("MPF 图像范围溢出"))?;
        if length < 4
            || range.end > size
            || result
                .iter()
                .any(|e| range.start < e.range.end && e.range.start < range.end)
        {
            return Err(invalid("MPF 图像边界错误或重叠"));
        }
        result.push(Entry {
            attr: u32_at(at)?,
            dependency: u32_at(at + 12)?,
            range,
        });
    }
    Ok(result)
}

fn xmp<'a>(h: &Header<'a>) -> Option<&'a str> {
    h.segments
        .iter()
        .filter(|s| s.marker == 0xe1 && s.payload.starts_with(XMP))
        .filter_map(|s| std::str::from_utf8(&s.payload[XMP.len()..]).ok())
        .find(|s| s.contains("http://ns.adobe.com/hdr-gain-map/1.0/"))
}

fn iso<'a>(h: &Header<'a>) -> Option<&'a [u8]> {
    h.segments
        .iter()
        .find(|s| s.marker == 0xe2 && s.payload.starts_with(ISO))
        .map(|s| &s.payload[ISO.len()..])
}

fn attribute<'a>(xml: &'a str, key: &str) -> Option<&'a str> {
    let value = xml.split_once(&format!("{key}=\""))?.1;
    value.split_once('"').map(|(v, _)| v)
}

fn declared_gain_length(h: &Header<'_>) -> Option<usize> {
    let xml = xmp(h)?;
    let item = xml
        .split_once("Item:Semantic=\"GainMap\"")?
        .1
        .split_once("/>")?
        .0;
    if attribute(item, "Item:Mime")? != "image/jpeg" {
        return None;
    }
    attribute(item, "Item:Length")?.parse().ok()
}

fn gain_entry(data: &[u8], h: &Header<'_>, index: &[Entry]) -> Check<usize> {
    let declared = declared_gain_length(h);
    let mut matches = Vec::new();
    for (i, entry) in index.iter().enumerate().skip(1) {
        let aux = header(&data[entry.range.clone()])?;
        let by_iso = iso(h).is_some() && iso(&aux).is_some_and(|m| m.len() >= 61);
        let by_xmp = declared == Some(entry.range.len())
            && xmp(&aux).is_some_and(|s| {
                attribute(s, "hdrgm:Version") == Some("1.0")
                    && attribute(s, "hdrgm:GainMapMax").is_some()
            });
        if by_iso || by_xmp {
            matches.push(i);
        }
    }
    if matches.len() != 1 {
        return Err(invalid("没有唯一可识别的增益图"));
    }
    Ok(matches[0])
}

pub(super) fn is_hdr(jpg: &[u8]) -> bool {
    let Ok(h) = header(jpg) else { return false };
    // Conservatively skip files that explicitly declare an HDR gain map,
    // including a damaged map. A Sony MPF preview alone is not HDR.
    iso(&h).is_some()
        || declared_gain_length(&h).is_some()
        || xmp(&h).is_some_and(|s| s.contains("Item:Semantic=\"GainMap\""))
}

pub(super) fn gain(output: &[u8]) -> Check<&[u8]> {
    let h = header(output)?;
    let index = entries(output, &h)?;
    let i = gain_entry(output, &h, &index)?;
    Ok(&output[index[i].range.clone()])
}

fn decode(data: &[u8]) -> Check<(Vec<u8>, usize, usize, PixelFormat)> {
    if !data.ends_with(&[0xff, 0xd9]) {
        return Err(invalid("JPEG 缺少 EOI"));
    }
    let mut decoder = Decoder::new(Cursor::new(data));
    decoder.set_max_decoding_buffer_size(200 << 20);
    let pixels = decoder
        .decode()
        .map_err(|e| invalid(&format!("JPEG 完整解码：{e}")))?;
    let info = decoder.info().ok_or_else(|| invalid("缺少 JPEG 尺寸"))?;
    let w = info.width as usize;
    let h = info.height as usize;
    let channels = match info.pixel_format {
        PixelFormat::RGB24 => 3,
        PixelFormat::L8 => 1,
        _ => return Err(invalid("不支持的 JPEG 像素格式")),
    };
    if w == 0 || h == 0 || pixels.len() != w * h * channels {
        return Err(invalid("解码像素数量不符"));
    }
    Ok((pixels, w, h, info.pixel_format))
}

struct GainParameters {
    min: f32,
    max: f32,
    gamma: f32,
    sdr_offset: f32,
    hdr_offset: f32,
}

fn gain_parameters(base: &Header<'_>, map: &Header<'_>, length: usize) -> Check<GainParameters> {
    if iso(base) != Some(&[0u8; 4][..])
        || declared_gain_length(base) != Some(length)
        || xmp(base).and_then(|s| attribute(s, "hdrgm:Version")) != Some("1.0")
    {
        return Err(invalid("基础图 ISO / XMP 不一致"));
    }
    let m = iso(map)
        .filter(|m| m.len() == 61 && m[..4] == [0; 4] && m[4] == 0x40)
        .ok_or_else(|| invalid("增益图 ISO 版本或通道不符"))?;
    let fraction = |at: usize| -> Check<f32> {
        let n = i32::from_be_bytes(m[at..at + 4].try_into().unwrap());
        let d = u32::from_be_bytes(m[at + 4..at + 8].try_into().unwrap());
        if d == 0 {
            return Err(invalid("ISO 参数分母为零"));
        }
        Ok(n as f32 / d as f32)
    };
    let capacity_min = fraction(5)?;
    let capacity_max = fraction(13)?;
    let p = GainParameters {
        min: fraction(21)?,
        max: fraction(29)?,
        gamma: fraction(37)?,
        sdr_offset: fraction(45)?,
        hdr_offset: fraction(53)?,
    };
    if capacity_min != 0.0
        || capacity_max <= 0.0
        || capacity_max > 16.0
        || p.min < 0.0
        || p.min >= p.max
        || p.max > capacity_max
        || p.gamma <= 0.0
        || p.sdr_offset < 0.0
        || p.hdr_offset < 0.0
    {
        return Err(invalid("增益图参数超出支持范围"));
    }
    let xml = xmp(map).ok_or_else(|| invalid("缺少增益图 XMP"))?;
    if attribute(xml, "hdrgm:Version") != Some("1.0")
        || attribute(xml, "hdrgm:BaseRenditionIsHDR") != Some("False")
    {
        return Err(invalid("增益图 XMP 版本或基础图类型不符"));
    }
    for (key, expected) in [
        ("GainMapMin", p.min),
        ("GainMapMax", p.max),
        ("Gamma", p.gamma),
        ("OffsetSDR", p.sdr_offset),
        ("OffsetHDR", p.hdr_offset),
        ("HDRCapacityMin", capacity_min),
        ("HDRCapacityMax", capacity_max),
    ] {
        let actual: f32 = attribute(xml, &format!("hdrgm:{key}"))
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| invalid("XMP 增益参数缺失"))?;
        if !actual.is_finite() || (actual - expected).abs() > 0.000002 {
            return Err(invalid("ISO 与 XMP 增益参数不一致"));
        }
    }
    Ok(p)
}

fn axis(source: usize, target: usize) -> Vec<(usize, usize, f32)> {
    (0..target)
        .map(|i| {
            let position = ((i as f32 + 0.5) * source as f32 / target as f32 - 0.5)
                .clamp(0.0, (source - 1) as f32);
            let low = position.floor() as usize;
            (low, (low + 1).min(source - 1), position - low as f32)
        })
        .collect()
}

fn reconstruct(
    pixels: &[u8],
    width: usize,
    height: usize,
    map: &[u8],
    mw: usize,
    mh: usize,
    p: &GainParameters,
    lanes: usize,
) -> Check<()> {
    if width == 0 || height == 0 || pixels.len() != width * height * 3 || map.len() != mw * mh {
        return Err(invalid("像素数据长度不符"));
    }
    let scale = if width.div_ceil(8) > 700 || height.div_ceil(8) > 700 {
        16
    } else {
        8
    };
    if mw != width.div_ceil(scale) || mh != height.div_ceil(scale) {
        return Err(invalid("增益图与基础图尺寸比例不符"));
    }
    let x_axis = axis(mw, width);
    let y_axis = axis(mh, height);
    let linear: Vec<f32> = (0..=255)
        .map(|v| {
            let v = v as f32 / 255.0;
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        })
        .collect();
    let ceiling = (1.0 + p.sdr_offset) * p.max.exp2() + 0.001;
    let inverse_gamma = 1.0 / p.gamma;
    let stride = width * 3;
    // Each band includes every RGB channel; interpolation uses global coordinates.
    check_rows(height, lanes, |start, end| {
        let mut maximum = 0f32;
        let mut checksum = 0f64;
        for (row, &(y0, y1, wy)) in pixels[start * stride..end * stride]
            .chunks_exact(stride)
            .zip(&y_axis[start..end])
        {
            for (rgb, &(x0, x1, wx)) in row.chunks_exact(3).zip(&x_axis) {
                let top = map[y0 * mw + x0] as f32 * (1.0 - wx) + map[y0 * mw + x1] as f32 * wx;
                let bottom = map[y1 * mw + x0] as f32 * (1.0 - wx) + map[y1 * mw + x1] as f32 * wx;
                let encoded = (top * (1.0 - wy) + bottom * wy) / 255.0;
                let corrected = if p.gamma == 1.0 {
                    encoded
                } else {
                    encoded.powf(inverse_gamma)
                };
                let gain = (p.min + (p.max - p.min) * corrected).exp2();
                for &channel in rgb {
                    let hdr =
                        ((linear[channel as usize] + p.sdr_offset) * gain - p.hdr_offset).max(0.0);
                    if !hdr.is_finite() || hdr > ceiling {
                        return Err(invalid("HDR 重建像素非法"));
                    }
                    maximum = maximum.max(hdr);
                    checksum += hdr as f64;
                }
            }
        }
        if !checksum.is_finite() || !maximum.is_finite() {
            return Err(invalid("HDR 重建失败"));
        }
        Ok(())
    })
}

fn check_rows(
    height: usize,
    lanes: usize,
    check: impl Fn(usize, usize) -> Check<()> + Sync,
) -> Check<()> {
    let lanes = lanes.clamp(1, height);
    if lanes == 1 {
        return check(0, height);
    }
    std::thread::scope(|scope| {
        let check = &check;
        let mut handles = Vec::with_capacity(lanes - 1);
        for i in 1..lanes {
            let start = height * i / lanes;
            let end = height * (i + 1) / lanes;
            let handle = std::thread::Builder::new()
                .spawn_scoped(scope, move || check(start, end))
                .map_err(|_| invalid("无法启动校验线程"))?;
            handles.push(handle);
        }
        check(0, height / lanes)?;
        for handle in handles {
            handle.join().map_err(|_| invalid("校验线程异常"))??;
        }
        Ok(())
    })
}

fn primary_segments<'a>(h: &Header<'a>, generated: bool) -> Vec<(u8, &'a [u8])> {
    h.segments
        .iter()
        .filter(|s| {
            if s.marker == 0xe2 && s.payload.starts_with(b"MPF\0") {
                return false;
            }
            !(generated
                && ((s.marker == 0xe2 && s.payload.starts_with(ISO))
                    || (s.marker == 0xe1
                        && s.payload.starts_with(XMP)
                        && std::str::from_utf8(s.payload).is_ok_and(|s| {
                            s.contains("xmlns:hdrgm=") && s.contains("Item:Semantic=\"GainMap\"")
                        }))))
        })
        .map(|s| (s.marker, s.payload))
        .collect()
}

#[cfg(test)]
pub(super) fn verify(original: &[u8], output: &[u8]) -> Check<()> {
    verify_parallel(original, output, 1)
}

pub(super) fn verify_parallel(original: &[u8], output: &[u8], lanes: usize) -> Check<()> {
    let old = header(original)?;
    let new = header(output)?;
    let old_index = entries(original, &old)?;
    let new_index = entries(output, &new)?;
    let gm_index = gain_entry(output, &new, &new_index)?;
    if is_hdr(original) || gm_index != new_index.len() - 1 || new_index.len() != old_index.len() + 1
    {
        return Err(invalid("MPF 图像数量或增益图顺序不符"));
    }
    let old_end = old_index[0].range.end;
    let new_end = new_index[0].range.end;
    let gm = &new_index[gm_index];
    if gm.range.start != new_end || gm.attr != 0 || gm.dependency != 0 {
        return Err(invalid("增益图 MPF 位置或属性非法"));
    }
    if old_index.len() > 1
        && (old_index[0].attr != new_index[0].attr
            || old_index[0].dependency != new_index[0].dependency)
    {
        return Err(invalid("基础图 MPF 属性改变"));
    }
    if original.get(old.scan..old_end) != output.get(new.scan..new_end)
        || old.scan >= old_end
        || new.scan >= new_end
        || primary_segments(&old, false) != primary_segments(&new, true)
    {
        return Err(invalid("基础图 JPEG 扫描数据或原有元数据改变"));
    }
    if original[old_end..] != output[gm.range.end..] {
        return Err(invalid("索尼原有预览或尾部私有数据改变"));
    }
    for (before, after) in old_index.iter().skip(1).zip(&new_index[1..gm_index]) {
        if before.attr != after.attr
            || before.dependency != after.dependency
            || before.range.start - old_end != after.range.start - gm.range.end
            || original[before.range.clone()] != output[after.range.clone()]
        {
            return Err(invalid("原有 MPF 预览位置或内容改变"));
        }
        let _ = decode(&output[after.range.clone()])?;
    }
    let gm_data = &output[gm.range.clone()];
    let p = gain_parameters(&new, &header(gm_data)?, gm_data.len())?;
    let (pixels, w, h, format) = decode(&output[..new_end])?;
    let (map, mw, mh, map_format) = decode(gm_data)?;
    if format != PixelFormat::RGB24 || map_format != PixelFormat::L8 {
        return Err(invalid("基础图或增益图颜色通道错误"));
    }
    reconstruct(&pixels, w, h, &map, mw, mh, &p, lanes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_mpf_is_not_hdr() {
        let jpg = b"\xff\xd8\xff\xe2\x00\x06MPF\0\xff\xda\x00\x02\xff\xd9";
        assert!(!is_hdr(jpg));
        assert!(gain(jpg).is_err());
    }

    #[test]
    fn gain_interpolation_edges() {
        assert_eq!(axis(1, 4), vec![(0, 0, 0.0); 4]);
        let axis = axis(2, 4);
        assert_eq!(axis[1], (0, 1, 0.25));
        assert_eq!(axis[2], (0, 1, 0.75));
    }

    #[test]
    fn parallel_verify_covers_every_row_and_propagates_tail_failure() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        for lanes in [1, 2, 4, 8, 16] {
            let visits = [const { AtomicUsize::new(0) }; 13];
            check_rows(visits.len(), lanes, |start, end| {
                for row in &visits[start..end] {
                    row.fetch_add(1, Ordering::Relaxed);
                }
                Ok(())
            })
            .unwrap();
            assert!(visits.iter().all(|row| row.load(Ordering::Relaxed) == 1));
            assert!(check_rows(13, lanes, |_, end| if end == 13 {
                Err(invalid("tail"))
            } else {
                Ok(())
            })
            .is_err());
        }
    }

    #[test]
    fn reconstruct_checks_map_dimensions() {
        let p = GainParameters {
            min: 0.0,
            max: 2.0,
            gamma: 1.0,
            sdr_offset: 0.015625,
            hdr_offset: 0.015625,
        };
        assert!(reconstruct(&[128; 8 * 8 * 3], 8, 8, &[255], 1, 1, &p, 3).is_ok());
        assert!(reconstruct(&[128; 8 * 8 * 3], 8, 8, &[255, 255], 2, 1, &p, 3).is_err());
    }
}

// Read only the JPEG metadata and bounded auxiliary images. An ordinary Sony
// MPF preview has no gain-map metadata and never qualifies for an HDR badge.
fn primary_header(file: &mut std::fs::File) -> Check<Vec<u8>> {
    use std::io::Read;
    let size = file.metadata().map_err(super::err)?.len() as usize;
    let mut prefix = Vec::with_capacity(8192);
    for end in [8192, 131072, 1 << 20] {
        file.take((end - prefix.len()) as u64)
            .read_to_end(&mut prefix)
            .map_err(super::err)?;
        if header(&prefix).is_ok() || prefix.len() == size {
            break;
        }
    }
    Ok(prefix)
}
pub(super) fn declares_hdr(file: &mut std::fs::File) -> Check<bool> {
    Ok(is_hdr(&primary_header(file)?))
}
pub(super) fn probe(file: &mut std::fs::File) -> Check<bool> {
    use std::io::{Read, Seek, SeekFrom};
    let size = file.metadata().map_err(super::err)?.len() as usize;
    let prefix = primary_header(file)?;
    if !is_hdr(&prefix) {
        return Ok(false);
    }
    let h = header(&prefix)?;
    let index = parse_entries(size, &h)?;
    let declared = declared_gain_length(&h);
    let mut found = 0;
    for entry in index.iter().skip(1) {
        if entry.range.len() > 8 << 20 {
            continue;
        }
        file.seek(SeekFrom::Start(entry.range.start as u64))
            .map_err(super::err)?;
        let mut map = vec![0; entry.range.len()];
        file.read_exact(&mut map).map_err(super::err)?;
        if !map.ends_with(&[0xff, 0xd9]) {
            continue;
        }
        let meta = header(&map)?;
        let iso_pair = iso(&h).is_some() && iso(&meta).is_some_and(|p| p.len() >= 5);
        let xmp_pair = declared == Some(map.len())
            && xmp(&meta).is_some_and(|x| x.contains("hdrgm:GainMapMax"));
        if iso_pair || xmp_pair {
            let mut decoder = Decoder::new(Cursor::new(&map));
            decoder.read_info().map_err(super::err)?;
            if decoder.info().is_some_and(|i| i.width > 0 && i.height > 0) {
                found += 1;
            }
        }
    }
    Ok(found == 1)
}

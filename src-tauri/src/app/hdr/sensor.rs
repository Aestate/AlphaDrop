//! Read Sony's sensor IFD, not the small JPEG preview IFD.
use super::*;
use std::io::{Seek, SeekFrom};

fn read<const N: usize>(file: &mut File, offset: u64) -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    file.seek(SeekFrom::Start(offset))
        .and_then(|_| file.read_exact(&mut bytes))
        .map_err(|_| "RAW 文件不完整")?;
    Ok(bytes)
}
fn number(data: &[u8]) -> u32 {
    u32::from_le_bytes(data[..4].try_into().unwrap())
}
fn tags(file: &mut File, offset: u32) -> Result<HashMap<u16, (u16, u32, u32)>, String> {
    let count = u16::from_le_bytes(read(file, offset as u64)?);
    if count == 0 || count > 256 {
        return Err("RAW 目录异常".into());
    }
    let mut bytes = vec![0; count as usize * 12];
    file.read_exact(&mut bytes).map_err(|_| "RAW 文件不完整")?;
    Ok(bytes
        .chunks_exact(12)
        .map(|t| {
            let id = u16::from_le_bytes([t[0], t[1]]);
            let ty = u16::from_le_bytes([t[2], t[3]]);
            let n = number(&t[4..]);
            let value = if ty == 3 && n == 1 {
                number(&t[8..]) & 65535
            } else {
                number(&t[8..])
            };
            (id, (ty, n, value))
        })
        .collect())
}
pub(super) fn describe(raw: &Path, jpg: &Path) -> Result<String, String> {
    let mut f = open(raw)?;
    let head = read::<8>(&mut f, 0)?;
    if &head[..4] != b"II*\0" {
        return Err("不支持此 RAW 格式".into());
    }
    let main = tags(&mut f, number(&head[4..]))?;
    let sensor = match main.get(&330) {
        Some(&(4, 1, offset)) => tags(&mut f, offset)?,
        _ => HashMap::new(),
    };
    let get = |key| sensor.get(&key).or_else(|| main.get(&key)).copied();
    let scalar = |key| get(key).map(|(_, _, v)| v).unwrap_or_default();
    let (w, h) = (scalar(256), scalar(257));
    let (aw, ah) = if let Some((4, 2, at)) = get(0x74c8) {
        let area = read::<8>(&mut f, at as u64)?;
        (number(&area), number(&area[4..]))
    } else {
        (w, h)
    };
    if !(64..=16384).contains(&w)
        || !(64..=16384).contains(&h)
        || aw < 64
        || ah < 64
        || aw > w
        || ah > h
    {
        return Err("RAW 有效画幅异常".into());
    }
    let format = match scalar(259) {
        7 => "Lossless",
        32767 => "ARW2",
        1 => "Uncompressed",
        _ => return Err("不支持此 RAW 格式".into()),
    };
    let mut decoder = jpeg_decoder::Decoder::new(std::io::BufReader::new(open(jpg)?));
    decoder.read_info().map_err(|_| "无法读取 JPG 尺寸")?;
    let info = decoder.info().ok_or("无法读取 JPG 尺寸")?;
    Ok(format!(
        "RAW {format} {aw}×{ah} · JPG {}×{}",
        info.width, info.height
    ))
}

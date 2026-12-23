//! Run the native parser outside the import process. The worker receives bytes only.
use super::Strength;
use std::io::{Read, Write};
use std::process::{Command, Stdio};

pub(super) const RAW_LIMIT: usize = 192 << 20;
pub(super) const JPG_LIMIT: usize = 128 << 20;
pub(super) const EXTRA: usize = 8 << 20;

unsafe extern "C" {
    fn alphadrop_encode(
        raw: *const u8,
        rn: usize,
        jpg: *const u8,
        jn: usize,
        out: *mut u8,
        capacity: usize,
        used: *mut usize,
        cap: u32,
    ) -> i32;
}
pub(super) fn encode(raw: &[u8], jpg: &[u8], strength: Strength) -> Result<Vec<u8>, String> {
    if raw.len() > RAW_LIMIT || jpg.len() > JPG_LIMIT || raw.len() < 64 || jpg.len() < 64 {
        return Err("原件大小异常".into());
    }
    let mut out = vec![0; jpg.len() + EXTRA];
    let mut used = 0;
    // The adapter bounds reads and writes to these live slices and retains no pointers.
    let rc = unsafe {
        alphadrop_encode(
            raw.as_ptr(),
            raw.len(),
            jpg.as_ptr(),
            jpg.len(),
            out.as_mut_ptr(),
            out.len(),
            &mut used,
            strength.cap(),
        )
    };
    match rc {
        0 if used > jpg.len() && used <= out.len() => {
            out.truncate(used);
            Ok(out)
        }
        1 => Err("已有增益图".into()),
        2 => Err("不支持此 RAW 格式".into()),
        3 => Err("画面无法可靠对齐，请核对原片".into()),
        _ => Err("无法解码原件，文件可能损坏".into()),
    }
}
pub(crate) fn worker() -> std::io::Result<()> {
    // Malformed media must not monopolise the queue indefinitely.
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(90));
        std::process::exit(2);
    });
    let mut input = std::io::stdin().lock();
    let mut read = |max: usize| -> std::io::Result<Vec<u8>> {
        let mut buf = [0; 4];
        input.read_exact(&mut buf)?;
        let size = u32::from_le_bytes(buf) as usize;
        if size > max {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        let mut buf = vec![0; size];
        input.read_exact(&mut buf)?;
        Ok(buf)
    };
    let raw = read(RAW_LIMIT)?;
    let jpg = read(JPG_LIMIT)?;
    let mut stdout = std::io::stdout().lock();
    let mut cap = [0; 4];
    input.read_exact(&mut cap)?;
    let strength = match u32::from_le_bytes(cap) {
        1500 => Strength::Soft,
        2000 => Strength::Normal,
        3000 => Strength::Strong,
        _ => return Err(std::io::ErrorKind::InvalidData.into()),
    };
    match encode(&raw, &jpg, strength) {
        Ok(bytes) => stdout.write_all(&bytes)?,
        Err(e) => stdout.write_all(e.as_bytes())?,
    }
    stdout.flush()
}
pub(super) fn isolated(raw: &[u8], jpg: &[u8], strength: Strength) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(std::env::current_exe().map_err(super::err)?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000 | 0x00004000); // no window, below normal priority
    }
    let mut process = cmd
        .arg("--uhdr-encode-stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(super::err)?;
    let result = (|| -> std::io::Result<Vec<u8>> {
        let mut pipe = process.stdin.take().unwrap();
        for bytes in [raw, jpg] {
            pipe.write_all(&(bytes.len() as u32).to_le_bytes())?;
            pipe.write_all(bytes)?;
        }
        pipe.write_all(&strength.cap().to_le_bytes())?;
        drop(pipe);
        let mut out = Vec::new();
        process
            .stdout
            .take()
            .unwrap()
            .take((jpg.len() + EXTRA + 1) as u64)
            .read_to_end(&mut out)?;
        Ok(out)
    })();
    let status = process.wait().map_err(super::err)?;
    let out = result.map_err(super::err)?;
    if !status.success() || out.len() > jpg.len() + EXTRA {
        return Err("编码进程异常，已保留原件".into());
    }
    if !out.starts_with(&[255, 216]) {
        return Err(if !out.is_empty() && out.len() < 200 {
            String::from_utf8_lossy(&out).into_owned()
        } else {
            "编码未生成 JPEG".into()
        });
    }
    Ok(out)
}

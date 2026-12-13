//! Explicit removable-volume enumeration and Windows Shell safe removal.
//! Tests only use temporary directories; no enumeration is performed by tests.
use crate::model::Card;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub fn local(root: PathBuf) -> Result<Card, String> {
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("请选择文件夹".into());
    }
    Ok(Card {
        id: format!("local:{}", root.display()),
        label: format!(
            "本地 · {}",
            root.file_name().unwrap_or_default().to_string_lossy()
        ),
        root,
        total: 0,
        free: 0,
    })
}
fn drive_letter(card: &Card) -> Result<u8, String> {
    if !card.id.starts_with("volume:") {
        return Err("仅允许安全弹出已识别的可移动卷；本地目录不可弹出".into());
    }
    let s = card.root.to_string_lossy();
    let b = s.as_bytes();
    if b.len() != 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || !matches!(b[2], b'\\' | b'/')
    {
        return Err("弹出目标必须是完整盘符根目录".into());
    }
    let c = b[0].to_ascii_uppercase();
    let expected = format!("volume:{}:", c as char);
    let hash = card
        .id
        .strip_prefix(&expected)
        .ok_or("卷标识与盘符不匹配")?;
    if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效卷标识".into());
    }
    Ok(c)
}
fn volume_id(letter: u8, serial: u32) -> String {
    // Only an opaque digest leaves this module, never the raw volume serial.
    let mut bytes = serial.to_le_bytes().to_vec();
    bytes.push(letter);
    format!(
        "volume:{}:{}",
        letter as char,
        &blake3::hash(&bytes).to_hex()[..32]
    )
}
#[cfg(windows)]
mod win {
    use super::*;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16,
            name_size: u32,
            serial: *mut u32,
            max_component: *mut u32,
            flags: *mut u32,
            filesystem: *mut u16,
            filesystem_size: u32,
        ) -> i32;
        fn GetDiskFreeSpaceExW(
            root: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }
    fn removable(letter: u8) -> bool {
        unsafe { GetDriveTypeW(wide(&format!("{}:\\", letter as char)).as_ptr()) == 2 }
    }
    pub fn volumes() -> Result<Vec<Card>, String> {
        let mask = unsafe { GetLogicalDrives() };
        if mask == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let mut out = Vec::new();
        for i in 0..26 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = b'A' + i;
            if !removable(letter) {
                continue;
            }
            let root = PathBuf::from(format!("{}:\\", letter as char));
            if ![
                "DCIM",
                "PRIVATE/M4ROOT/CLIP",
                "M4ROOT/CLIP",
                "MP_ROOT",
                "PRIVATE/AVCHD/BDMV/STREAM",
                "AVCHD/BDMV/STREAM",
                "XDROOT/Clip",
                "PRIVATE/XDROOT/Clip",
                "AVF_INFO",
            ]
            .iter()
            .any(|p| root.join(p).is_dir())
            {
                continue;
            }
            let w = wide(&root.to_string_lossy());
            let mut label = [0u16; 261];
            let mut total = 0;
            let mut free = 0;
            let mut available = 0;
            let mut serial = 0;
            let ok = unsafe {
                GetVolumeInformationW(
                    w.as_ptr(),
                    label.as_mut_ptr(),
                    261,
                    &mut serial,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    0,
                )
            };
            if ok == 0 {
                continue;
            }
            if unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut available, &mut total, &mut free) }
                == 0
            {
                continue;
            }
            let label = if ok != 0 {
                String::from_utf16_lossy(
                    &label[..label.iter().position(|c| *c == 0).unwrap_or(label.len())],
                )
            } else {
                "Sony 存储卡".into()
            };
            out.push(Card {
                id: volume_id(letter, serial),
                root,
                label,
                total,
                free: available,
            });
        }
        Ok(out)
    }
    pub fn eject(card: &Card) -> Result<(), String> {
        let letter = drive_letter(card)?;
        if !removable(letter) {
            return Err("目标当前不是可移动卷，未执行弹出".into());
        }
        let w = wide(&format!("{}:\\", letter as char));
        let mut serial = 0;
        if unsafe {
            GetVolumeInformationW(
                w.as_ptr(),
                std::ptr::null_mut(),
                0,
                &mut serial,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
            )
        } == 0
        {
            return Err("无法重新核对卷身份，未执行弹出".into());
        }
        if volume_id(letter, serial) != card.id {
            return Err("盘符上的存储卡已更换，未执行弹出；请刷新设备".into());
        }
        // A fixed system executable and one validated ASCII letter: no path interpolation.
        // Shell owns flushing/veto handling. We never force dismount a busy volume.
        let system = std::env::var_os("SystemRoot").ok_or("找不到 Windows 系统目录")?;
        let executable = Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let script=format!("$ErrorActionPreference='Stop'; $s=New-Object -ComObject Shell.Application; $n=$s.NameSpace(17); $i=$n.ParseName('{}:'); if ($null -eq $i) {{throw 'Volume not found'}}; $i.InvokeVerb('Eject')",letter as char);
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new(executable)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &script,
            ])
            .creation_flags(0x08000000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                if !status.success() {
                    return Err(format!(
                        "Windows Shell 拒绝弹出 ({status})；请关闭占用卡的程序后重试"
                    ));
                }
                break;
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Windows Shell 弹出请求超时；不能确认安全拔出".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        for _ in 0..50 {
            // A no-media reader may remain DRIVE_REMOVABLE. Confirm readiness as well.
            let w = wide(&format!("{}:\\", letter as char));
            let mut a = 0;
            let mut t = 0;
            let mut f = 0;
            let drive_type = unsafe { GetDriveTypeW(w.as_ptr()) };
            if drive_type == 1 {
                return Ok(());
            }
            if unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut a, &mut t, &mut f) } == 0 {
                // Access denied/I/O failure does not demonstrate safe removal.
                let code = std::io::Error::last_os_error().raw_os_error();
                if matches!(code, Some(21 | 1112)) {
                    return Ok(());
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        Err(
            "已请求 Windows 安全弹出，但卷仍可访问；未确认安全移除，请检查系统提示和占用程序"
                .into(),
        )
    }
}
#[cfg(windows)]
pub use win::{eject, volumes};
#[cfg(not(windows))]
pub fn volumes() -> Result<Vec<Card>, String> {
    Ok(Vec::new())
}
#[cfg(not(windows))]
pub fn eject(card: &Card) -> Result<(), String> {
    drive_letter(card)?;
    Err("安全弹出仅支持 Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_fixture_cannot_eject() {
        let d = tempfile::tempdir().unwrap();
        let c = local(d.path().into()).unwrap();
        assert!(c.id.starts_with("local:"));
        assert!(drive_letter(&c).is_err());
    }
    #[test]
    fn reject_forged_or_nested_roots() {
        let c = Card {
            id: volume_id(b'E', 123),
            root: PathBuf::from("E:\\folder"),
            label: String::new(),
            total: 0,
            free: 0,
        };
        assert!(drive_letter(&c).is_err());
        let c = Card {
            root: PathBuf::from("F:\\"),
            ..c
        };
        assert!(drive_letter(&c).is_err());
    }
    #[test]
    fn accept_only_matching_drive_root() {
        let c = Card {
            id: volume_id(b'E', 123),
            root: PathBuf::from("E:\\"),
            label: String::new(),
            total: 0,
            free: 0,
        };
        assert_eq!(drive_letter(&c).unwrap(), b'E');
        assert_ne!(volume_id(b'E', 123), volume_id(b'E', 124));
    }
    #[test]
    fn file_not_directory() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("file");
        fs::write(&p, b"fixture").unwrap();
        assert!(local(p).is_err());
    }
}

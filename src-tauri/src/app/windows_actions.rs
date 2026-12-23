use super::{regular_file, CheckedFile, RecycleAttempt};
use crate::{app::err, engine};
use std::{
    collections::HashSet,
    ffi::{c_void, OsStr, OsString},
    fs,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        process::CommandExt,
    },
    path::{Component, Path, PathBuf, Prefix},
    process::Command,
    ptr,
    sync::{Arc, Mutex},
};
use windows::{
    core::{implement, Ref, BOOL, HRESULT, PCWSTR},
    Win32::{
        Foundation::{GlobalFree, E_ABORT, HANDLE, HGLOBAL, HWND, MAX_PATH},
        Storage::FileSystem::{GetDriveTypeW, GetVolumeNameForVolumeMountPointW},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            DataExchange::{
                CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW,
                SetClipboardData,
            },
            Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
            SystemInformation::GetWindowsDirectoryW,
        },
        UI::{
            Shell::{
                FileOperation, IFileOperation, IFileOperationProgressSink,
                IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName,
                SHRegGetBoolUSValueW, ShellExecuteW, CFSTR_PREFERREDDROPEFFECT, DROPFILES,
                FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO,
                FOF_FILESONLY, FOF_NOERRORUI, FOF_NORECURSION, FOF_NO_CONNECTED_ELEMENTS,
                FOF_SILENT, FOF_WANTNUKEWARNING, SIGDN_FILESYSPATH, TSF_DELETE_RECYCLE_IF_POSSIBLE,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain([0]).collect()
}

fn ordinary_component(name: &OsStr) -> bool {
    let value = name.to_string_lossy();
    if value.is_empty()
        || value.ends_with(['.', ' '])
        || value.chars().any(|ch| {
            ch.is_control() || matches!(ch, ':' | '"' | '\\' | '/' | '*' | '?' | '<' | '>' | '|')
        })
    {
        return false;
    }
    let base = value
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|digit| {
            matches!(
                digit,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

pub(super) fn shell_path(path: &Path) -> Result<PathBuf, String> {
    let unsupported = "Windows Shell 不支持此文件路径";
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(unsupported.into());
    };
    let mut converted = match prefix.kind() {
        Prefix::Disk(disk) | Prefix::VerbatimDisk(disk) => {
            PathBuf::from(format!("{}:\\", char::from(disk)))
        }
        Prefix::UNC(host, share) | Prefix::VerbatimUNC(host, share)
            if ordinary_component(host) && ordinary_component(share) =>
        {
            let mut root = OsString::from(r"\\");
            root.push(host);
            root.push(r"\");
            root.push(share);
            root.push(r"\");
            PathBuf::from(root)
        }
        _ => return Err(unsupported.into()),
    };
    if components.next() != Some(Component::RootDir) {
        return Err(unsupported.into());
    }
    for part in components {
        match part {
            Component::Normal(name) if ordinary_component(name) => converted.push(name),
            _ => return Err(unsupported.into()),
        }
    }
    if converted.file_name().is_none() {
        return Err(unsupported.into());
    }
    Ok(converted)
}

pub(in crate::app) fn fixed_path(path: &Path) -> Result<PathBuf, String> {
    let path = shell_path(path)?;
    let root = path.ancestors().last().ok_or("无效的本地盘符")?;
    if !matches!(root.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
    {
        return Err("此操作仅支持本机固定磁盘上的文件".into());
    }
    let root = wide(root.as_os_str());
    const DRIVE_FIXED: u32 = 3;
    if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != DRIVE_FIXED {
        return Err("此操作仅支持本机固定磁盘上的文件".into());
    }
    Ok(path)
}

pub(super) fn recycle_path(path: &Path) -> Result<PathBuf, String> {
    let path = fixed_path(path)?;
    if path.as_os_str().encode_wide().count() >= MAX_PATH as usize {
        return Err("路径过长，Windows 回收站无法安全处理".into());
    }
    check_recycle_settings(&path)?;
    Ok(path)
}

fn check_recycle_settings(path: &Path) -> Result<(), String> {
    use windows::core::w;
    let root = wide(path.ancestors().last().ok_or("无效的本地盘符")?.as_os_str());
    let mut volume = [0u16; MAX_PATH as usize];
    let policies = w!(r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer");
    if unsafe { SHRegGetBoolUSValueW(policies, w!("NoRecycleFiles"), false, false).as_bool() } {
        return Err("Windows 策略已禁用回收站".into());
    }
    unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(root.as_ptr()), &mut volume) }
        .map_err(|e| format!("无法确认本机磁盘的回收站：{e}"))?;
    let len = volume
        .iter()
        .position(|code| *code == 0)
        .ok_or("无效的卷标识")?;
    let volume = String::from_utf16(&volume[..len]).map_err(err)?;
    let guid = volume
        .strip_prefix(r"\\?\Volume")
        .and_then(|name| name.strip_suffix('\\'))
        .filter(|name| name.starts_with('{') && name.ends_with('}'))
        .ok_or("无效的卷标识")?;
    let options = wide(OsStr::new(&format!(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{guid}"
    )));
    if unsafe {
        SHRegGetBoolUSValueW(PCWSTR(options.as_ptr()), w!("NukeOnDelete"), false, false).as_bool()
    } {
        return Err("此磁盘已禁用回收站".into());
    }
    Ok(())
}

pub(in crate::app) fn reveal(path: &Path) -> Result<(), String> {
    let path = shell_path(path)?;
    let mut windows_dir = [0u16; MAX_PATH as usize];
    let count = unsafe { GetWindowsDirectoryW(Some(&mut windows_dir)) } as usize;
    if count == 0 || count >= windows_dir.len() {
        return Err("找不到 Windows 资源管理器".into());
    }
    let explorer = PathBuf::from(OsString::from_wide(&windows_dir[..count])).join("explorer.exe");
    let mut argument = OsString::from("/select,\"");
    argument.push(path);
    argument.push("\"");
    Command::new(explorer)
        .raw_arg(argument)
        .spawn()
        .map(drop)
        .map_err(|e| format!("无法在资源管理器中定位文件：{e}"))
}

struct Apartment;

impl Apartment {
    fn new() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

// Let Windows present its own picker, using only the validated catalog path.
// Do not register associations or accept executable paths from the webview.
pub(super) fn open_with(
    owner: windows::Win32::Foundation::HWND,
    path: &Path,
) -> Result<(), String> {
    use windows::Win32::UI::Shell::{SHOpenWithDialog, OAIF_EXEC, OPENASINFO};
    let _apartment = Apartment::new().map_err(err)?;
    let file = wide(shell_path(path)?.as_os_str());
    let request = OPENASINFO {
        pcszFile: PCWSTR(file.as_ptr()),
        pcszClass: PCWSTR::null(),
        oaifInFlags: OAIF_EXEC,
    };
    match unsafe { SHOpenWithDialog(Some(owner), &request) } {
        Ok(()) => Ok(()),
        Err(e) if e.code() == HRESULT::from_win32(1223) => Ok(()), // ERROR_CANCELLED
        Err(e) => Err(err(e)),
    }
}

pub(super) fn open_default(path: &Path) -> Result<(), String> {
    let _apartment = Apartment::new().map_err(err)?;
    let file = wide(shell_path(path)?.as_os_str());
    let result = unsafe {
        ShellExecuteW(
            None,
            windows::core::w!("open"),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("无法打开文件，请检查 Windows 默认应用".into());
    }
    Ok(())
}

struct Clipboard;

impl Drop for Clipboard {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

struct ClipboardMemory(HGLOBAL);

impl Drop for ClipboardMemory {
    fn drop(&mut self) {
        let _ = unsafe { GlobalFree(Some(self.0)) };
    }
}

fn clipboard_payload(paths: &[PathBuf]) -> Result<(DROPFILES, Vec<u16>), String> {
    if paths.is_empty() {
        return Err("找不到可复制的文件".into());
    }
    let mut names = Vec::new();
    for path in paths {
        names.extend(wide(shell_path(path)?.as_os_str()));
    }
    names.push(0);
    Ok((
        DROPFILES {
            pFiles: size_of::<DROPFILES>() as u32,
            fWide: BOOL(1),
            ..Default::default()
        },
        names,
    ))
}

pub(super) fn copy_files(hwnd: *mut c_void, paths: &[PathBuf]) -> Result<(), String> {
    if hwnd.is_null() {
        return Err("找不到可复制文件的窗口".into());
    }
    let (header, names) = clipboard_payload(paths)?;
    let offset = header.pFiles as usize;
    let size = offset + names.len() * size_of::<u16>();
    // CF_HDROP is a DROPFILES header followed by a double-NUL-terminated UTF-16 list.
    const CF_HDROP: u32 = 15;
    const DROPEFFECT_COPY: u32 = 1;
    unsafe {
        let format = RegisterClipboardFormatW(CFSTR_PREFERREDDROPEFFECT);
        if format == 0 {
            return Err("无法登记 Windows 剪贴板复制格式".into());
        }
        let effect = ClipboardMemory(GlobalAlloc(GMEM_MOVEABLE, size_of::<u32>()).map_err(err)?);
        let effect_ptr = GlobalLock(effect.0).cast::<u32>();
        if effect_ptr.is_null() {
            return Err("无法分配文件剪贴板".into());
        }
        effect_ptr.write(DROPEFFECT_COPY);
        let _ = GlobalUnlock(effect.0);
        let buffer = ClipboardMemory(GlobalAlloc(GMEM_MOVEABLE, size).map_err(err)?);
        let out = GlobalLock(buffer.0).cast::<u8>();
        if out.is_null() {
            return Err("无法分配文件剪贴板".into());
        }
        out.cast::<DROPFILES>().write(header);
        ptr::copy_nonoverlapping(names.as_ptr(), out.add(offset).cast::<u16>(), names.len());
        // Windows returns zero when the final lock was successfully released.
        let _ = GlobalUnlock(buffer.0);
        OpenClipboard(Some(HWND(hwnd))).map_err(|e| format!("无法打开 Windows 剪贴板：{e}"))?;
        let _clipboard = Clipboard;
        EmptyClipboard().map_err(err)?;
        SetClipboardData(format, Some(HANDLE(effect.0 .0))).map_err(err)?;
        std::mem::forget(effect);
        SetClipboardData(CF_HDROP, Some(HANDLE(buffer.0 .0))).map_err(err)?;
        std::mem::forget(buffer); // Ownership transfers to Windows after SetClipboardData.
    }
    Ok(())
}

fn checked_stamp(path: &Path) -> Result<String, String> {
    let metadata = regular_file(path)?;
    if metadata.permissions().readonly() {
        return Err("文件已受保护".into());
    }
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(7)
        .open(path)
        .map_err(err)?;
    engine::stamp(&file)
}

fn item_path(item: Ref<'_, IShellItem>) -> windows::core::Result<PathBuf> {
    unsafe {
        let value = item.ok()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        if value.is_null() {
            return Err(E_ABORT.into());
        }
        let path = PathBuf::from(OsString::from_wide(value.as_wide()));
        CoTaskMemFree(Some(value.0.cast()));
        Ok(path)
    }
}

#[derive(Default)]
struct Recycled {
    requested: HashSet<PathBuf>,
    moved: HashSet<PathBuf>,
}

#[implement(IFileOperationProgressSink)]
struct RecycleOnly {
    files: Vec<CheckedFile>,
    state: Arc<Mutex<Recycled>>,
}

impl RecycleOnly_Impl {
    fn file_for(&self, path: &Path) -> windows::core::Result<&CheckedFile> {
        if let Some(candidate) = self.files.iter().find(|candidate| candidate.path == path) {
            return Ok(candidate);
        }
        let path = path.to_str().ok_or(E_ABORT)?.to_lowercase();
        let mut matches = self.files.iter().filter(|candidate| {
            candidate
                .path
                .to_str()
                .is_some_and(|name| name.to_lowercase() == path)
        });
        let candidate = matches.next().ok_or(E_ABORT)?;
        if matches.next().is_some() {
            return Err(E_ABORT.into());
        }
        Ok(candidate)
    }
}

#[allow(non_snake_case)]
impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
    fn PreDeleteItem(&self, flags: u32, item: Ref<'_, IShellItem>) -> windows::core::Result<()> {
        // The Shell calls this before touching the file. Abort if it has changed
        // the operation to a permanent deletion or chosen a different item.
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
            return Err(E_ABORT.into());
        }
        let shell_path = item_path(item)?;
        let file = self.file_for(&shell_path)?;
        let mut state = self.state.lock().map_err(|_| E_ABORT)?;
        if state.requested.contains(&file.path)
            || (shell_path != file.path
                && checked_stamp(&shell_path).ok().as_ref() != Some(&file.stamp))
            || self
                .files
                .iter()
                .filter(|checked| !state.moved.contains(&checked.path))
                .any(|checked| checked_stamp(&checked.path).ok().as_ref() != Some(&checked.stamp))
        {
            return Err(E_ABORT.into());
        }
        state.requested.insert(file.path.clone());
        Ok(())
    }

    fn PostDeleteItem(
        &self,
        flags: u32,
        item: Ref<'_, IShellItem>,
        status: HRESULT,
        destination: Ref<'_, IShellItem>,
    ) -> windows::core::Result<()> {
        status.ok()?;
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 || destination.as_ref().is_none() {
            return Err(E_ABORT.into());
        }
        let file = self.file_for(&item_path(item)?)?;
        let mut state = self.state.lock().map_err(|_| E_ABORT)?;
        if !state.requested.contains(&file.path) {
            return Err(E_ABORT.into());
        }
        state.moved.insert(file.path.clone());
        Ok(())
    }

    fn StartOperations(&self) -> windows::core::Result<()> {
        Ok(())
    }
    fn FinishOperations(&self, _status: HRESULT) -> windows::core::Result<()> {
        Ok(())
    }
    fn PreRenameItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
    ) -> windows::core::Result<()> {
        Err(E_ABORT.into())
    }
    fn PostRenameItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<'_, IShellItem>,
    ) -> windows::core::Result<()> {
        Ok(())
    }
    fn PreMoveItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
    ) -> windows::core::Result<()> {
        Err(E_ABORT.into())
    }
    fn PostMoveItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<'_, IShellItem>,
    ) -> windows::core::Result<()> {
        Ok(())
    }
    fn PreCopyItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
    ) -> windows::core::Result<()> {
        Err(E_ABORT.into())
    }
    fn PostCopyItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<'_, IShellItem>,
    ) -> windows::core::Result<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<'_, IShellItem>, _: &PCWSTR) -> windows::core::Result<()> {
        Err(E_ABORT.into())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Ref<'_, IShellItem>,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Ref<'_, IShellItem>,
    ) -> windows::core::Result<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> windows::core::Result<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> windows::core::Result<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> windows::core::Result<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> windows::core::Result<()> {
        Ok(())
    }
}

fn perform_recycle(files: &[CheckedFile], state: Arc<Mutex<Recycled>>) -> Result<(), String> {
    let _apartment = Apartment::new().map_err(err)?;
    let mut prepared = Vec::with_capacity(files.len());
    for file in files {
        let path = recycle_path(&file.path)?;
        if checked_stamp(&path)? != file.stamp {
            return Err("文件已变化，请刷新图库".into());
        }
        prepared.push(CheckedFile {
            path,
            stamp: file.stamp.clone(),
        });
    }
    unsafe {
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        operation
            .SetOperationFlags(
                FOFX_RECYCLEONDELETE
                    | FOFX_ADDUNDORECORD
                    | FOF_ALLOWUNDO
                    | FOF_FILESONLY
                    | FOF_NO_CONNECTED_ELEMENTS
                    | FOF_NORECURSION
                    | FOF_NOERRORUI
                    | FOFX_EARLYFAILURE
                    | FOF_SILENT
                    | FOF_WANTNUKEWARNING,
            )
            .map_err(err)?;
        let items: Vec<IShellItem> = prepared
            .iter()
            .map(|file| {
                let path = wide(file.path.as_os_str());
                SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)
            })
            .collect::<windows::core::Result<_>>()
            .map_err(err)?;
        let sink: IFileOperationProgressSink = RecycleOnly {
            files: prepared,
            state,
        }
        .into();
        let cookie = operation.Advise(&sink).map_err(err)?;
        let outcome = (|| {
            for item in &items {
                operation.DeleteItem(item, None)?;
            }
            operation.PerformOperations()?;
            if operation.GetAnyOperationsAborted()?.as_bool() {
                return Err(E_ABORT.into());
            }
            Ok::<(), windows::core::Error>(())
        })();
        let _ = operation.Unadvise(cookie);
        outcome.map_err(err)
    }
}

pub(super) fn recycle(files: &[CheckedFile], undo: &mut Vec<super::undo::Entry>) -> RecycleAttempt {
    // Keep only handles for which the Shell acknowledged a recycle operation.
    let entries: Vec<_> = files
        .iter()
        .filter_map(|file| {
            Some((
                shell_path(&file.path).ok()?,
                super::undo::Entry::library(file).ok()?,
            ))
        })
        .collect();
    let state = Arc::new(Mutex::new(Recycled::default()));
    let outcome = perform_recycle(files, Arc::clone(&state));
    let moved = state.lock().map_or(0, |state| {
        undo.extend(
            entries
                .into_iter()
                .filter_map(|(path, entry)| state.moved.contains(&path).then_some(entry)),
        );
        state.moved.len()
    });
    let error = match outcome {
        Err(e) => Some(format!("Windows 回收站未完成此组文件的回收：{e}")),
        Ok(()) if moved != files.len() => {
            Some("Windows 未确认所有文件已进入回收站，请刷新图库核对".into())
        }
        Ok(()) => None,
    };
    RecycleAttempt { moved, error }
}

#[test]
fn shell_sink_rejects_permanent_delete_or_changed_photo_before_io() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("local-test.JPG");
    fs::write(&path, b"synthetic photo").unwrap();
    let _apartment = Apartment::new().unwrap();
    let name = wide(path.as_os_str());
    let item: IShellItem =
        unsafe { SHCreateItemFromParsingName(PCWSTR(name.as_ptr()), None).unwrap() };
    let sink: IFileOperationProgressSink = RecycleOnly {
        files: vec![CheckedFile {
            path: path.clone(),
            stamp: checked_stamp(&path).unwrap(),
        }],
        state: Default::default(),
    }
    .into();
    // Exercise the native callback directly, without scheduling a deletion.
    unsafe {
        assert!(sink.PreDeleteItem(0, &item).is_err());
        fs::write(&path, b"replacement").unwrap();
        assert!(sink
            .PreDeleteItem(TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32, &item)
            .is_err());
    }
    assert_eq!(fs::read(path).unwrap(), b"replacement");
}

#[test]
fn clipboard_encodes_unicode_file_list_without_accessing_the_clipboard() {
    let paths = [
        PathBuf::from(r"\\?\C:\照片\A 1.ARW"),
        PathBuf::from(r"C:\照片\A 1.JPG"),
    ];
    let (header, names) = clipboard_payload(&paths).unwrap();
    assert_eq!(header.pFiles as usize, size_of::<DROPFILES>());
    assert!(header.fWide.as_bool());
    let expected: Vec<_> = "C:\\照片\\A 1.ARW\0C:\\照片\\A 1.JPG\0\0"
        .encode_utf16()
        .collect();
    assert_eq!(names, expected);
    assert!(clipboard_payload(&[]).is_err());
    assert!(shell_path(Path::new(r"\\?\C:\Photos\A.JPG:stream")).is_err());
    assert!(shell_path(Path::new(r"\\?\C:\Photos\CON.JPG")).is_err());
    assert!(shell_path(Path::new(r"C:relative.JPG")).is_err());
}

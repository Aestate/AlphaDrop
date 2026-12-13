# AlphaDrop Windows 分发

`build-distribution.ps1` 生成当前用户安装器和免安装单文件。两者均面向 Windows 10/11 x64，未签名。安装和启动不会请求管理员权限。

```powershell
./packaging/prepare-nsis.ps1 -Download
./packaging/build-distribution.ps1
```

默认读取 `src-tauri/target/release/alphadrop.exe` 及同目录 `WebView2Loader.dll`，输出到 `release/`。附加运行库可用 `-AdditionalRuntimeDll` 显式提供。每次构建保存 NSIS 编译日志、逐文件 SHA-256 和发行包清单。最终二进制更改后须重新封装。发行清单中的 payload 哈希用于核对版本。

安装器默认写入 `%LOCALAPPDATA%\Programs\AlphaDrop`，开始菜单同时提供常规启动和 `--local-only` 本地测试入口。卸载只删除清单列出的程序文件及快捷方式，不递归删除安装目录，也不删除设置、历史或图库。执行安装和卸载之前应关闭 AlphaDrop。

绿色包把程序和 DLL 解压到当前用户 TEMP 中独立、受保护的私有目录，等待程序退出后清理，再返回相同退出码。不会在运行期间移除 DLL。它保留调用者参数，包括 `--local-only` 和带空格的模拟目录。异常断电或强制终止包装进程可能留下临时目录，不能以关闭包装器代替正常退出程序。“免安装”指程序部署方式，预设与历史仍遵循应用自身的持久化位置。

绿色包装器检查包含自身路径的完整命令行。接近 NSIS 1024 字符缓冲区上限时明确拒绝启动，避免参数被静默截断。特别长的模拟目录路径可使用较短的测试目录或已安装版。

WebView2Loader.dll 不是完整 WebView2 Runtime。两种包装均检查用户及系统的 Evergreen Runtime 注册项。Windows 11 通常自带，但仍检查缺失情况。缺少时给出中文提示并可打开微软下载页面，不自动下载或安装组件。静默安装缺失运行时时退出码为 125。启动失败为 126。

NSIS 官方便携版固定为 3.11，源地址及 SHA-256 在 `prepare-nsis.ps1` 中锁定。下载地址：[NSIS 官方 SourceForge](https://sourceforge.net/projects/nsis/files/NSIS%203/3.11/nsis-3.11.zip/download)。运行时判断遵循 [微软 WebView2 分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。没有安装固定版浏览器或将 Microsoft Edge 浏览器视作运行时。

## 离线包装验证

```powershell
./packaging/test-packaging.ps1
```

此测试编译并运行自己的无设备 fixture，验证两个带空格路径和 `--local-only` 的传递、私有目录 ACL、运行期间文件保留、退出后清理及退出码 37 的传播。安装器只编译，真实 AlphaDrop、设备枚举、安装和卸载均不执行。生成测试包名带 `fixture-` 前缀，产物仅保留在 `.build/packaging-tests/`。

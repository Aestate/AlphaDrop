# 构建和测试 AlphaDrop

## 在 Windows 上开发

准备 Windows x64、WebView2、Node.js 22.18 或更高版本、Rust stable 和 Python 3.10 或更高版本。使用 MSVC 工具链时安装带 C++ 桌面开发组件的 Visual Studio 构建工具和 Windows SDK。以下命令都在仓库根目录执行。

```powershell
npm ci
npm run tauri dev
```

需要隔离工具链时，可在 PowerShell 7 运行 `./scripts/prepare-local.ps1` 下载项目指定的 Windows GNU 工具链和依赖，再运行 `./scripts/build-local.ps1`。下载和缓存放在 `.build/` 中。

开发调试视频播放时，运行 `./packaging/prepare-mpv.ps1 -Profile debug`。手动测试 release 版时去掉 `-Profile debug`。脚本只从指定构建提取校验过的共享版运行时，打包时自动执行。离线构建可预放对应归档到 `.build/mpv/lgpl.zip`。参见 [libmpv 构建与许可](packaging/mpv-NOTICE.txt)。发布前须核对第三方许可并备齐对应源码与构建材料。

可选视频回归测试使用能编码 libx264、libx265 及 MP4 中 PCM 的独立 FFmpeg。将其绝对路径设为 `ALPHADROP_FIXTURE_FFMPEG`，运行 `node scripts/test-xavc-desktop.mjs`。在可见桌面追加 `--surface` 检查普通窗口与全屏彩色画面。测试仅生成临时合成片段，测试编码器不随软件分发。

## 验证改动

```powershell
npm run test:i18n
node --experimental-strip-types --test tests/library-folders.test.mjs
npm run build
cargo test --release --locked --manifest-path src-tauri/Cargo.toml
cargo build --release --locked --manifest-path src-tauri/Cargo.toml
python -m unittest discover -s tests -v
```

最后一条命令启动真实桌面窗口，在临时目录创建两张模拟卡和独立图库。可用环境变量 `ALPHADROP_TEST_EXE` 指定便携版的绝对路径。测试涉及删除、保护和改名，只使用随仓库提供的合成素材。请勿把真实卡或图库传给测试脚本。

## 从哪里改起

| 范围 | 入口 |
| --- | --- |
| 窗口、图库与查看器 | `src/components/` |
| 文案和翻译 | `src/i18n.ts`、`src/locales/` |
| 扫描、导入和清理校验 | `src-tauri/src/engine.rs`、`src-tauri/tests/engine.rs` |
| 小图导出和体积估算 | `src-tauri/src/app/export.rs`、`src-tauri/src/app/export/estimate.rs`、`src-tauri/src/media/estimate.rs` |
| 桌面回归测试 | `tests/test_desktop.py`、`scripts/test-desktop.mjs` |

提交时说明改动影响、复现步骤和实际跑过的测试。涉及文件写入和清理时，请覆盖取消、文件冲突、校验失败和保护项。不要提交真实照片、EXIF、导入历史、签名文件或带私人路径的日志。

## 分发

参见 [Windows 打包说明](packaging/README.md)。构建缓存、程序包和本地验收记录已在 `.gitignore` 中排除。发布前检查版本、第三方许可和发行文件的 SHA-256。图标许可见 [Lucide](src-tauri/icons/LUCIDE-LICENSE.txt)。

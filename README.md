<div align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="AlphaDrop Icon" />
  <h1>AlphaDrop</h1>
  <p><strong>Sony camera photo & video importer for Windows — dual-card ingest, date archiving, RAW+JPG culling & quick JPEG export.</strong></p>
  <p><strong>专为索尼相机用户打造的 Windows 照片与视频导入工具 —— 双卡导入、按日归档、RAW+JPG 挑片与小图导出，全程本地运行。</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Tauri%202-Rust%20%2B%20React-FF6B00?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Release-v1.6.2-E65100?style=flat-square" alt="v1.6.2" />
    <img src="https://img.shields.io/badge/License-MIT-34C759?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.6.2/AlphaDrop-1.6.2-Windows-x64-Setup.exe">⬇️ 下载安装版 (Setup)</a> •
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.6.2/AlphaDrop-1.6.2-Windows-x64-Portable.exe">📦 下载便携版 (Portable)</a> •
    <a href="https://github.com/Aestate/AlphaDrop/releases/latest">📋 校验值与全部版本</a> •
    <a href="docs/guide.md">📖 使用指南</a>
  </p>

  <p>
    <a href="#-中文介绍">🇨🇳 简体中文</a> •
    <a href="#-english">🇺🇸 English</a> (<a href="README.en.md">Standalone EN</a>)
  </p>
</div>

---

<div align="center">
  <img src="docs/images/gallery.png" width="820" alt="AlphaDrop 图库，可按导入批次和拍摄日期浏览 RAW 与 JPG" /><br />
  <sub><b>AlphaDrop 图库视图：按导入批次与拍摄日期浏览 RAW + JPG / Gallery grouped by import batch and shoot date</b></sub>
</div>

---

## 🇨🇳 中文介绍

### 💡 为什么做 AlphaDrop？

AlphaDrop 源于索尼 **α7R V（A7RV / ILCE-7RM5）** 的双卡导入需求。最初的目标是替代索尼 [PlayMemories Home](https://helpguide.sony.net/dsc/1210/v1/zh-cn/contents/08/02/01/01.html) 里两个很实用的功能——**把影像导进电脑，再按拍摄日期找到它们**。

用双卡拍摄时，收工后还得核对两张卡、找齐 RAW 和 JPG，确认视频也拷完了，才敢清卡。AlphaDrop 把这几步放在同一个窗口里：导入前能看到每个文件要去哪儿，导入后可以直接打开这一批照片，挑出喜欢的几张直接导出发给别人。

### ✨ 第一次导入

> **A7RV 机身直连提示**：打开「菜单 → 设置 → USB → USB 连接模式」，选择「海量存储器 (MSC)」。如果连接时才选择模式，请选「影像传输 (MSC)」。参见 [索尼 A7RV 官方连接指南](https://helpguide.sony.net/ilc/2230/v1/zh-cn/contents/TP0002889301.html)。

1. 从发行文件中选择以 `Portable.exe` 结尾的便携版，或以 `Setup.exe` 结尾的安装包（运行需 [Microsoft WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)），也可以[从源码构建](CONTRIBUTING.md)。
2. 选一个保存位置，按示例选择目录格式。可加拍摄备注，例如 `2026\2026-06-08 西湖约拍`。
3. 插入读卡器，或把相机设为 USB 大容量存储模式。手动选择时请选**卡根目录**（只选 `DCIM` 可能漏掉 `PRIVATE` 下的视频）。
4. 核对卡槽、日期和预计写入量，点 **导入**。完成后点 **查看本次导入**。

> **默认保留卡内文件**：如果打开「导完删除源文件」，请先把备份卡切到「保留」，再核对确认框中的卡和文件数。清卡会直接删除所选来源中的文件，无法从图库回收站恢复。

### 📸 拍完之后

| 想做什么 | 怎么操作 |
| --- | --- |
| **整理双卡** | 相同内容自动去重，同名但内容不同的文件分别保留。可把 RAW、JPG 和视频分目录存放。 |
| **找一批照片** | 按拍摄年份、日期或导入批次浏览。历史记录可一键跳回对应的一批照片。 |
| **挑片** | 合并查看 RAW+JPG，两张并排对比。用 `F` 收藏、`X` 标废片、`1–5` 打星。 |
| **返图** | 从收藏或多选菜单点 **导出小图**。拖动质量滑条实时查看预计体积，批量时同时显示平均每张大小。 |
| **继续修图** | 右键复制文件、在资源管理器定位，或交给设置里指定的修图软件打开。 |

导出默认长边 **2048 像素**、质量 **85%**，保留可用的 EXIF。公开分享前如需隐藏拍摄信息和 GPS 位置，请开启 **清除拍摄和定位 EXIF**（预计大小来自抽样试编码，实际大小取决于画面内容）。

### 🛡️ 文件安全机制

- **保护锁状态**：开锁图标表示未保护，闭锁表示已保护。合并组内有受保护文件时显示闭锁，可点开查看各份状态。
- **来源安全删图**：在导入页或机内大图右键选 **删除照片…**（双卡或 RAW+JPG 合并时一次只删明确选中的一个文件）。AlphaDrop 会先在电脑上保存并回读校验，再删除来源中的那一份，可从 **设置 → 打开恢复文件夹** 找回（手动打开的本地来源目录同样适用）。
- **图库移入回收站**：在图库右键选 **移入回收站…**，无需先标废片。合并的 RAW+JPG 一起处理，独立查看器中只处理当前文件；受保护或收藏的照片自动跳过。
- **先校验再落盘**：新文件先写入临时文件，回读校验通过后才保存到正式位置；清卡前再次核对来源和目标，受保护文件自动保留。
- **清理废片保护**：图库中的「清理废片」使用 Windows 回收站，合并显示的 RAW+JPG 一起处理，任一文件受保护或被收藏时整组跳过。
- **元数据与导出隔离**：星级、收藏、标签和旋转记录保存在本机；导出小图另存为新文件，同名时自动编号。

更多支持格式、视频目录、RAW 预览、清卡规则和本地数据位置，请参见 [使用指南](docs/guide.md)。

### 🛠️ 参与开发与许可证

- **技术栈**：Tauri 2 · Rust · React · TypeScript（参见 [构建与测试](CONTRIBUTING.md) 和 [Windows 打包](packaging/README.md)，反馈问题时请隐去照片、定位、用户名和私人路径）。
- **许可证与 AI 辅助声明**：AlphaDrop 采用 [MIT 许可证](LICENSE)。本项目使用 AI 辅助编写代码、测试和文档，功能设计与发布决策由维护者负责；第三方组件沿用各自许可（图标见 [Lucide 许可](src-tauri/icons/LUCIDE-LICENSE.txt)）。
- AlphaDrop 为独立开发项目，与索尼无隶属关系；Sony、Alpha 和 PlayMemories Home 等名称归各自权利人所有。

---

## 🇺🇸 English

### 💡 Why AlphaDrop?

AlphaDrop grew out of a dual-card workflow on the **Sony α7R V (A7RV / ILCE-7RM5)**. The goal was to replace two everyday features of Sony's [PlayMemories Home](https://helpguide.sony.net/dsc/1210/v1/en/contents/08/02/01/01.html) — **importing a shoot and finding it again by date**.

With two cards, you also need to match RAW files to JPEGs, account for duplicates, and make sure the videos made it across. AlphaDrop shows where each file will go before you import. Once it finishes, you can open that batch and start picking photos right away.

### ✨ Your First Import

> **Connecting an A7RV over USB**: Go to **MENU → Setup → USB → USB Connection Mode** and select **MassStorage (MSC)**. If asked when connecting, choose **Image Transfer (MSC)**. See [Sony's A7RV USB connection guide](https://helpguide.sony.net/ilc/2230/v1/en/contents/TP0002887823.html).

1. Choose the portable build (`Portable.exe`) or the installer (`Setup.exe`). Both require the [Microsoft WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). You can also [build from source](CONTRIBUTING.md).
2. Choose a destination and preview the folder layout. An optional shoot note gives you a folder such as `2026\2026-06-08 West Lake portraits`.
3. Insert a card into a reader or connect the camera in USB mass storage mode. If browsing manually, choose the **root of the card** (selecting only `DCIM` can leave out videos under `PRIVATE`).
4. Check the cards, dates, and total size, then click **Import**. When it finishes, click **View this import**.

> **AlphaDrop keeps files on the cards by default.** If you enable **Delete after import**, set your backup card to **Keep** and check the cards and file counts in the confirmation dialog. Deleting files from a source bypasses the Windows Recycle Bin.

### 📸 After the Shoot

| Task | How it works |
| --- | --- |
| **Organize two cards** | Deduplicate identical files and keep both when names match but content differs. Optionally separate RAW, JPG, and video into folders. |
| **Find a shoot** | Browse by year, shooting date, or import batch. Open a batch directly from its history entry. |
| **Pick photos** | Group RAW+JPG pairs and compare two shots side by side. Press `F` to favorite, `X` to reject, and `1–5` to rate. |
| **Share a selection** | Choose **Export small JPGs** from favorites or the selection bar. Move the quality slider to see the estimated total size and average per photo. |
| **Keep editing** | Right-click to copy files, reveal them in File Explorer, or open them in an editor configured in Settings. |

Exports default to **2048 pixels** on the long edge and **85% quality** with available EXIF metadata retained. To hide camera details and GPS coordinates before sharing, turn on **Remove camera and location EXIF**.

### 🛡️ File Safety

- **Padlock status**: An open padlock means unprotected; a closed padlock marks protected photos or a group with at least one protected file.
- **Safe source deletion**: Right-click a photo in the import grid or source viewer and choose **Delete photo…** (for dual cards and RAW+JPG pairs, explicitly choose one file). AlphaDrop saves and verifies a recovery copy on this PC before removing that file from the source (**Settings → Open recovery folder** to retrieve it).
- **Library Recycle Bin**: Right-click a photo in the library and choose **Move to Recycle Bin…** without rejecting it first. Grouped RAW+JPG pairs move together in the grid; protected photos and favorites are kept.
- **Write-and-verify**: Each new file is written to a temporary location and read back for verification before moving into place, then compared again before deleting any source file.
- **Clean up rejected photos**: Uses the Windows Recycle Bin; if either file in a RAW+JPG pair is protected or favorited, the whole pair is skipped.
- **Local metadata**: Ratings, favorites, tags, and rotation settings stay on your computer. JPEG exports are saved as new files and auto-numbered.

The [user guide (Chinese)](docs/guide.md) covers supported formats, video folders, RAW previews, card cleanup, and local data storage.

### 🛠️ Contributing & License

- **Tech Stack**: Tauri 2 · Rust · React · TypeScript (see [building and testing](CONTRIBUTING.md) and [Windows packaging](packaging/README.md); remove personal photos, locations, usernames, and private paths before reporting issues).
- **License & AI-assisted development**: Available under the [MIT License](LICENSE). AI tools assisted with code, tests, and documentation while the maintainer makes design and release decisions. Third-party components retain their own licenses, including [Lucide icons](src-tauri/icons/LUCIDE-LICENSE.txt).
- AlphaDrop is an independent project unaffiliated with Sony. Sony, Alpha, and PlayMemories Home belong to their respective owners.

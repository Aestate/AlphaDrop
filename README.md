<div align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="AlphaDrop Icon" />
  <h1>AlphaDrop</h1>
  <p><strong>Sony camera photo & video importer for Windows — dual-card ingest, date archiving, RAW+JPG culling & quick JPEG export.</strong></p>
  <p><strong>专为索尼相机用户打造的 Windows 照片与视频导入工具 —— 双卡导入、按日归档、RAW+JPG 挑片与小图导出，全程本地运行。</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Tauri%202-Rust%20%2B%20React-FF6B00?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Release-v1.12.10-E65100?style=flat-square" alt="v1.12.10" />
    <img src="https://img.shields.io/badge/License-MIT-34C759?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.12.10/AlphaDrop-1.12.10-Windows-x64-Setup.exe">⬇️ 下载安装版 (Setup)</a> •
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.12.10/AlphaDrop-1.12.10-Windows-x64-Portable.exe">📦 下载便携版 (Portable)</a> •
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

### 选片与浏览

左侧切换 **导入** 和 **查看**。勾选缩略图左上角可批量选片，点照片仍可看大图。按住 Shift 勾选可连选，Ctrl+A 全选。导入页按选中组统计文件，RAW+JPG 一起导入。查看页可以按批次或文件夹浏览，选两张并排对比，按 **1:1** 检查细节。两张照片会同步缩放和移动，评分、收藏和废片标记则分开保存。键盘操作跟随高亮的照片。

拖动「图片大小」可选每行 3 到 9 张。调整窗口大小时，每行张数保持不变。滑条旁的比例菜单提供「横幅 3:2」（默认）、「方格填充」和「完整预览」。前两种居中裁切缩略图，完整预览保留全部构图。导入和查看共用网格设置。大图窗口会记住照片信息和直方图的开关。

点击导入页或图库中的视频即可在窗口内播放。按 Esc 退出。

视频信息和缩略图由内置 [libmpv](packaging/mpv-NOTICE.txt) 读取，缩略图会在本机缓存。普通 H.264 可直接在 WebView2 中播放。XAVC HS、XAVC S / S-I 的 10-bit 4:2:2 和 PCM 素材由 libmpv 播放原片，优先使用硬件解码。按空格暂停，方向键跳转。应用内无法播放时，可选择「使用系统播放器打开」。无需另装 FFmpeg 或解码插件，导入文件保持原样。

### Ultra HDR 副本

用 A7R V 拍摄同一张照片的 ARW 和 JPG。在 **设置 → 通用** 开启自动生成，或在图库右键点击 RAW+JPG 组合，选择 **生成 Ultra HDR 副本**。可选择亮部强度和保存位置。副本保留原 JPG 的分辨率、色彩和 EXIF，在支持 HDR 的环境中可切换 HDR 与 SDR。原件与副本分开保存。[查看使用方法](docs/guide.md#ultra-hdr-副本)

**设置 → 通用 → 生成速度** 默认选「均衡」。边选片边生成可以用「节能」，集中处理一批照片可以用「全速」。队列显示每分钟完成张数和预计剩余时间。三档都逐张读回、完整解码并检查每个像素。

### 🛡️ 文件安全机制

- **保护锁状态**：开锁图标表示未保护，闭锁表示已保护。合并组内有受保护文件时显示闭锁，可点开查看各份状态。
- 手动删除或清理废片后，可在右下角点 **撤销**。默认显示 20 秒，支持最近一次操作。同名新文件会保留。导入时的清卡和事后补清不支持撤销。
- 批量删除、导出小图和 Ultra HDR 队列会显示本轮进度和预计剩余时间。刚开始会先采样，任务很快完成时可能看不到估时。
- 勾选照片或视频后，点浮条或右键菜单中的 **删除所选**，也可以按 **Delete**。确认前可按 Esc 取消。图库文件进入 Windows 回收站，导入页一次只处理一张卡，双卡需明确指定。来源文件会先在电脑保存并回读校验，所选卡上同组的 RAW+JPG 一起处理，含受保护文件的组会保留。
- 未勾选时，在导入页或机内大图右键选 **删除照片…**。双卡或 RAW+JPG 合并时，一次只删明确选中的一个文件。AlphaDrop 会先在电脑上保存并回读校验，再删除来源中的那一份。可从 **设置 → 打开恢复文件夹** 找回。手动打开的本地来源目录也使用这套流程。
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

### Select and browse

Switch between **Import** and **Browse** in the sidebar. Use the checkbox in the top-left corner of each thumbnail to select photos. Clicking the image still opens the viewer. Shift-click a checkbox to select a range or press Ctrl+A to select all. Import keeps RAW+JPEG pairs together. Browse by batch or folder, compare two images and use **1:1** to check focus. Zoom and pan both images together. Rate, favorite or reject each photo independently. Keyboard shortcuts apply to the highlighted pane.

Use **Image size** to choose 3 to 9 images per row. Resizing the window keeps the same count. Open the menu next to the slider to choose **Landscape 3:2** (default), **Fill squares** or **Fit entire image**. The first two crop thumbnails to fill the frame. Import and Browse share these preferences. The viewer remembers whether the info panel and histogram are visible.

Click a video in Import or Browse to play it in the app. Press Esc to close the player.

AlphaDrop uses [libmpv](packaging/mpv-NOTICE.txt) to read media details, generate cached thumbnails and play original XAVC HS, XAVC S and S-I clips, including 10-bit 4:2:2 and PCM audio. Standard H.264 can play directly in WebView2. Hardware decoding is used when available. Use Space to pause and the arrow keys to seek. If a clip cannot play in the app, you can open it in the system player. No separate FFmpeg or codec installation is required. Imports preserve the originals.

### Ultra HDR copies

Shoot an ARW and a separate camera JPEG together on the A7R V. Enable automatic HDR in **Settings → General**, or right-click an archived RAW+JPEG pair and choose **Create Ultra HDR copies**. Pick highlight strength and save to a UHDR subfolder or alongside the JPEG with an _HDR suffix. Copies keep the JPEG’s resolution, colors and EXIF, including any location data. Compare HDR and SDR on a compatible display. Originals remain separate. The HDR queue also accepts a local folder and works offline.

In **Settings → General → Processing speed**, choose **Eco** while culling photos or **Full speed** for large batches. **Balanced** is the default. The queue shows photos per minute and estimated time remaining. Every mode reads each copy back, fully decodes it and verifies every pixel.

### 🛡️ File Safety

- **Padlock status**: An open padlock means unprotected; a closed padlock marks protected photos or a group with at least one protected file.
- After manual deletion or rejected-photo cleanup, click **Undo** in the bottom-right notification. It appears for 20 seconds by default and applies to the last operation. Existing files are never overwritten. Import cleanup and subsequent card cleanup cannot be undone.
- Batch deletion, JPEG export and the Ultra HDR queue show progress and a time estimate once throughput is available. Short jobs may finish before an estimate appears.
- Select photos or videos and choose **Delete selected** on the floating bar or the context menu, or press **Delete**. Press Esc to cancel before confirming. Library files go to the Windows Recycle Bin. Import handles one card at a time. Choose the card if more than one is listed. Each file is saved and verified on this PC before removal. RAW+JPG pairs on the chosen card are grouped, and protected groups are skipped.
- With no selection, right-click a photo in the import grid or source viewer and choose **Delete photo…**. For dual cards and RAW+JPG pairs, explicitly choose one file. AlphaDrop saves and verifies a recovery copy on this PC before removing that file from the source. Use **Settings → Open recovery folder** to retrieve it. This also applies to local import folders.
- **Library Recycle Bin**: Right-click a photo in the library and choose **Move to Recycle Bin…** without rejecting it first. Grouped RAW+JPG pairs move together in the grid; protected photos and favorites are kept.
- **Write-and-verify**: Each new file is written to a temporary location and read back for verification before moving into place, then compared again before deleting any source file.
- **Clean up rejected photos**: Uses the Windows Recycle Bin; if either file in a RAW+JPG pair is protected or favorited, the whole pair is skipped.
- **Local metadata**: Ratings, favorites, tags, and rotation settings stay on your computer. JPEG exports are saved as new files and auto-numbered.

The [user guide (Chinese)](docs/guide.md) covers supported formats, video folders, RAW previews, card cleanup, and local data storage.

### 🛠️ Contributing & License

- **Tech Stack**: Tauri 2 · Rust · React · TypeScript (see [building and testing](CONTRIBUTING.md) and [Windows packaging](packaging/README.md); remove personal photos, locations, usernames, and private paths before reporting issues).
- **License & AI-assisted development**: Available under the [MIT License](LICENSE). AI tools assisted with code, tests, and documentation while the maintainer makes design and release decisions. Third-party components retain their own licenses, including [Lucide icons](src-tauri/icons/LUCIDE-LICENSE.txt).
- AlphaDrop is an independent project unaffiliated with Sony. Sony, Alpha, and PlayMemories Home belong to their respective owners.

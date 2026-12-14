# AlphaDrop

**简体中文** · [English](README.en.md)

**给索尼相机用户的 Windows 照片和视频导入工具。** 从双卡导入、按拍摄日期归档，到挑片、打星、导出小图，都可以在本机完成。

Windows 10 / 11 x64 · 简体中文 / English · 便携版 / 安装版

[下载安装版](https://github.com/Aestate/AlphaDrop/releases/download/v1.6.2/AlphaDrop-1.6.2-Windows-x64-Setup.exe) · [下载便携版](https://github.com/Aestate/AlphaDrop/releases/download/v1.6.2/AlphaDrop-1.6.2-Windows-x64-Portable.exe) · [最新版本及校验值](https://github.com/Aestate/AlphaDrop/releases/latest) · [使用指南](docs/guide.md) · [MIT 许可证](LICENSE)

![AlphaDrop 图库，可按导入批次和拍摄日期浏览 RAW 与 JPG](docs/images/gallery.png)

## 为什么做 AlphaDrop

AlphaDrop 源于索尼 **α7R V（A7RV / ILCE-7RM5）** 的双卡导入需求。最初的目标是替代索尼 [PlayMemories Home](https://helpguide.sony.net/dsc/1210/v1/zh-cn/contents/08/02/01/01.html) 里两个很实用的功能——把影像导进电脑，再按拍摄日期找到它们。用双卡拍摄时，收工后还得核对两张卡、找齐 RAW 和 JPG，确认视频也拷完了，才敢清卡。

AlphaDrop 把这几步放在同一个窗口里。导入前能看到每个文件要去哪儿，导入后可以直接打开这一批照片，挑出喜欢的几张发给别人。

## 第一次导入

**A7RV 机身直连**　打开「菜单 → 设置 → USB → USB 连接模式」，选择「海量存储器 (MSC)」。如果连接时才选择模式，请选「影像传输 (MSC)」。[查看索尼 A7RV 官方连接指南](https://helpguide.sony.net/ilc/2230/v1/zh-cn/contents/TP0002889301.html)

1. 从发行文件中选择以 `Portable.exe` 结尾的便携版，或以 `Setup.exe` 结尾的安装包。运行需要 [Microsoft WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。也可以[从源码构建](CONTRIBUTING.md)。
2. 选一个保存位置，按示例选择目录格式。可加拍摄备注，例如 `2026\2026-06-08 西湖约拍`。
3. 插入读卡器，或把相机设为 USB 大容量存储模式。手动选择时请选**卡根目录**，只选 DCIM 可能漏掉 PRIVATE 下的视频。
4. 核对卡槽、日期和预计写入量，点 **导入**。完成后点 **查看本次导入**。

**默认保留卡内文件。** 如果打开「导完删除源文件」，请先把备份卡切到「保留」，再核对确认框中的卡和文件数。清卡会直接删除所选来源中的文件，无法从图库回收站恢复。

## 拍完之后

| 想做什么 | 怎么操作 |
| --- | --- |
| 整理双卡 | 相同内容去重，同名但内容不同的文件分别保留。可把 RAW、JPG 和视频分目录存放。 |
| 找一批照片 | 按拍摄年份、日期或导入批次浏览。历史记录可跳回对应的一批照片。 |
| 挑片 | 合并查看 RAW+JPG，两张并排对比。用 F 收藏、X 标废片、1–5 打星。 |
| 返图 | 从收藏或多选菜单点 **导出小图**。拖动质量滑条查看预计体积，批量时同时显示平均每张大小。 |
| 继续修图 | 右键复制文件、在资源管理器定位，或交给设置里指定的修图软件。 |

导出默认长边 **2048 像素**、质量 **85%**，保留可用的 EXIF。公开分享前，如需隐藏拍摄信息和 GPS 位置，请开启 **清除拍摄和定位 EXIF**。预计大小来自抽样试编码，实际大小取决于画面内容。

## 文件安全

- 开锁图标表示未保护，闭锁表示已保护。合并组内有受保护文件时显示闭锁，可点开查看各份状态。
- 在导入页或机内大图右键选 **删除照片…**。双卡或 RAW+JPG 合并时，一次只删明确选中的一个文件。AlphaDrop 会先在电脑上保存并回读校验，再删除来源中的那一份。可从 **设置 → 打开恢复文件夹** 找回。手动打开的本地来源目录也使用这套流程。
- 在图库右键选 **移入回收站…**，无需先标废片。合并的 RAW+JPG 一起处理，在独立查看器中只处理当前文件。受保护或收藏的照片不会移入回收站。
- 新文件先写入临时文件，回读校验通过后才保存到正式位置。清卡前再次核对来源和目标，受保护文件自动保留。
- 图库中的「清理废片」使用 Windows 回收站。合并显示的 RAW+JPG 会一起处理，任一文件受保护或被收藏时整组跳过。
- 星级、收藏、标签和旋转记录保存在本机。导出小图另存为新文件，同名时自动编号。

详见[使用指南](docs/guide.md)，包括支持的格式、视频目录、RAW 预览、清卡规则和本地数据位置。

## 参与开发

使用 Tauri 2、Rust、React 和 TypeScript。参见[构建与测试](CONTRIBUTING.md)和 [Windows 打包](packaging/README.md)。反馈问题时请隐去照片、定位、用户名和私人路径。

## 许可证与 AI 辅助开发

AlphaDrop 采用 [MIT 许可证](LICENSE)。本项目使用 AI 辅助编写代码、测试和文档，功能设计与发布决策由维护者负责。第三方组件沿用各自的许可，图标见 [Lucide 许可](src-tauri/icons/LUCIDE-LICENSE.txt)。

AlphaDrop 是独立开发的项目，与索尼无隶属关系。Sony、Alpha 和 PlayMemories Home 等名称归各自权利人所有。

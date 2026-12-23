<div align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="AlphaDrop Icon" />
  <h1>AlphaDrop</h1>
  <p><strong>Sony camera photo & video importer for Windows — dual-card ingest, date archiving, RAW+JPG culling & quick JPEG export.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Tauri%202-Rust%20%2B%20React-FF6B00?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Release-v1.12.10-E65100?style=flat-square" alt="v1.12.10" />
    <img src="https://img.shields.io/badge/License-MIT-34C759?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.12.10/AlphaDrop-1.12.10-Windows-x64-Setup.exe">⬇️ Download Installer (Setup)</a> •
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.12.10/AlphaDrop-1.12.10-Windows-x64-Portable.exe">📦 Download Portable</a> •
    <a href="https://github.com/Aestate/AlphaDrop/releases/latest">📋 Checksums & Releases</a> •
    <a href="docs/guide.md">📖 User Guide (CN)</a>
  </p>

  <p>
    <a href="README.md">🇨🇳 简体中文</a> •
    <strong>🇺🇸 English</strong>
  </p>
</div>

---

<div align="center">
  <img src="docs/images/gallery.png" width="820" alt="AlphaDrop library with RAW and JPG files grouped by date and import batch (Chinese interface)" /><br />
  <sub><b>AlphaDrop library with RAW and JPG files grouped by date and import batch</b></sub>
</div>

---

## 💡 Why AlphaDrop?

AlphaDrop grew out of a dual-card workflow on the **Sony α7R V (A7RV / ILCE-7RM5)**. The aim was to replace two everyday features of Sony's [PlayMemories Home](https://helpguide.sony.net/dsc/1210/v1/en/contents/08/02/01/01.html) — **importing a shoot and finding it again by date**.

With two cards, you also need to match RAW files to JPEGs, account for duplicates, and make sure the videos made it across. AlphaDrop shows where each file will go before you import. Once it finishes, you can open that batch and start picking photos.

## ✨ Your First Import

> **Connecting an A7RV over USB**: On the camera, go to **MENU → Setup → USB → USB Connection Mode** and select **MassStorage (MSC)**. If the camera asks when you connect, choose **Image Transfer (MSC)**. See [Sony's A7RV USB connection guide](https://helpguide.sony.net/ilc/2230/v1/en/contents/TP0002887823.html).

1. Choose the portable build ending in `Portable.exe` or the installer ending in `Setup.exe`. Both require the [Microsoft WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). You can also [build from source](CONTRIBUTING.md).
2. Choose a destination and preview the folder layout. An optional shoot note gives you a folder such as `2026\2026-06-08 West Lake portraits`.
3. Insert a card into a reader or connect the camera in USB mass storage mode. If browsing manually, choose the **root of the card**. Selecting only `DCIM` can leave out videos under `PRIVATE`.
4. Check the cards, dates, and total size, then click **Import**. When it finishes, click **View this import**.

> **AlphaDrop keeps files on the cards by default.** If you enable **Delete after import**, set your backup card to **Keep** and check the cards and file counts in the confirmation dialog. Deleting files from a source bypasses the Windows Recycle Bin.

## 📸 After the Shoot

| Task | How it works |
| --- | --- |
| **Organize two cards** | Deduplicate identical files and keep both when names match but content differs. Optionally separate RAW, JPG, and video into folders. |
| **Find a shoot** | Browse by year, shooting date, or import batch. Open a batch directly from its history entry. |
| **Pick photos** | Group RAW+JPG pairs and compare two shots side by side. Press `F` to favorite, `X` to reject, and `1–5` to rate. |
| **Share a selection** | Choose **Export small JPGs** from favorites or the selection bar. Move the quality slider to see the estimated total size and, for batches, the average per photo. |
| **Keep editing** | Right-click to copy files, reveal them in File Explorer, or open them in an editor configured in Settings. |

Exports default to **2048 pixels** on the long edge and **85% quality**. Available EXIF metadata is retained. To hide camera details and GPS coordinates before sharing, turn on **Remove camera and location EXIF**. Size estimates use sample encodes, so actual sizes vary with image content.

## Select and browse

Switch between **Import** and **Browse** in the sidebar. Use the checkbox in the top-left corner of each thumbnail to select photos. Clicking the image still opens the viewer. Shift-click a checkbox to select a range or press Ctrl+A to select all. Import keeps RAW+JPEG pairs together. Browse by batch or folder, compare two images and use **1:1** to check focus. Zoom and pan both images together. Rate, favorite or reject each photo independently. Keyboard shortcuts apply to the highlighted pane.

Use **Image size** to choose 3 to 9 images per row. Resizing the window keeps the same count. Open the menu next to the slider to choose **Landscape 3:2** (default), **Fill squares** or **Fit entire image**. The first two crop thumbnails to fill the frame. Import and Browse share these preferences. The viewer remembers whether the info panel and histogram are visible.

Click a video in Import or Browse to play it in the app. Press Esc to close the player.

AlphaDrop uses [libmpv](packaging/mpv-NOTICE.txt) to read media details, generate cached thumbnails and play original XAVC HS, XAVC S and S-I clips, including 10-bit 4:2:2 and PCM audio. Standard H.264 can play directly in WebView2. Hardware decoding is used when available. Use Space to pause and the arrow keys to seek. If a clip cannot play in the app, you can open it in the system player. No separate FFmpeg or codec installation is required. Imports preserve the originals.

## Ultra HDR copies

Shoot an ARW and a separate camera JPEG together on the A7R V. Enable automatic HDR in **Settings → General**, or right-click an archived RAW+JPEG pair and choose **Create Ultra HDR copies**. Pick highlight strength and save to a UHDR subfolder or alongside the JPEG with an _HDR suffix. Copies keep the JPEG’s resolution, colors and EXIF, including any location data. Compare HDR and SDR on a compatible display. Originals remain separate. The HDR queue also accepts a local folder and works offline.

In **Settings → General → Processing speed**, choose **Eco** while culling photos or **Full speed** for large batches. **Balanced** is the default. The queue shows photos per minute and estimated time remaining. Every mode reads each copy back, fully decodes it and verifies every pixel.

## 🛡️ File Safety

- An open padlock means unprotected. A closed padlock marks protected photos or a group with at least one protected file.
- After manual deletion or rejected-photo cleanup, click **Undo** in the bottom-right notification. It appears for 20 seconds by default and applies to the last operation. Existing files are never overwritten. Import cleanup and subsequent card cleanup cannot be undone.
- Batch deletion, JPEG export and the Ultra HDR queue show progress and a time estimate once throughput is available. Short jobs may finish before an estimate appears.
- Select photos or videos and choose **Delete selected** on the floating bar or the context menu, or press **Delete**. Press Esc to cancel before confirming. Library files go to the Windows Recycle Bin. Import handles one card at a time. Choose the card if more than one is listed. Each file is saved and verified on this PC before removal. RAW+JPG pairs on the chosen card are grouped, and protected groups are skipped.
- With no selection, right-click a photo in the import grid or source viewer and choose **Delete photo…**. For dual cards and RAW+JPG pairs, explicitly choose one file. AlphaDrop saves and verifies a recovery copy on this PC before removing that file from the source. Use **Settings → Open recovery folder** to retrieve it. This also applies to local import folders.
- In the library, right-click a photo and choose **Move to Recycle Bin…** without marking the photo as rejected first. A grouped RAW+JPG pair moves together in the grid. The viewer acts on the current file only. Protected photos and favorites are kept.
- AlphaDrop writes each new file to a temporary location and reads it back for verification before moving it into place. It compares the source and destination again before deleting any source file. Protected files stay on the card.
- **Clean up rejected photos** in the library uses the Windows Recycle Bin. Grouped RAW+JPG pairs move together. If either file is protected or marked as a favorite, the whole pair is skipped.
- Ratings, favorites, tags, and rotation settings stay on your computer. JPEG exports are saved as new files and automatically numbered to avoid overwriting existing files.

The [user guide (Chinese)](docs/guide.md) covers supported formats, video folders, RAW previews, card cleanup, and local data storage.

## 🛠️ Contributing

AlphaDrop uses Tauri 2, Rust, React, and TypeScript. See [building and testing (Chinese)](CONTRIBUTING.md) and [Windows packaging (Chinese)](packaging/README.md). Before reporting an issue, remove personal photos, locations, usernames, and private paths.

## 📄 License & AI-Assisted Development

AlphaDrop is available under the [MIT License](LICENSE). AI tools assisted with code, tests, and documentation. The maintainer makes design and release decisions. Third-party components retain their own licenses, including the [Lucide icons](src-tauri/icons/LUCIDE-LICENSE.txt).

AlphaDrop is an independent project unaffiliated with Sony. Sony, Alpha, and PlayMemories Home belong to their respective owners.

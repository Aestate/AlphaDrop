<div align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="AlphaDrop Icon" />
  <h1>AlphaDrop</h1>
  <p><strong>Sony camera photo & video importer for Windows — dual-card ingest, date archiving, RAW+JPG culling & quick JPEG export.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Tauri%202-Rust%20%2B%20React-FF6B00?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Release-v1.6.2-E65100?style=flat-square" alt="v1.6.2" />
    <img src="https://img.shields.io/badge/License-MIT-34C759?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.6.2/AlphaDrop-1.6.2-Windows-x64-Setup.exe">⬇️ Download Installer (Setup)</a> •
    <a href="https://github.com/Aestate/AlphaDrop/releases/download/v1.6.2/AlphaDrop-1.6.2-Windows-x64-Portable.exe">📦 Download Portable</a> •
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

## 🛡️ File Safety

- An open padlock means unprotected. A closed padlock marks protected photos or a group with at least one protected file.
- Right-click a photo in the import grid or source viewer and choose **Delete photo…**. For dual cards and RAW+JPG pairs, explicitly choose one file. AlphaDrop saves and verifies a recovery copy on this PC before removing that file from the source. Use **Settings → Open recovery folder** to retrieve it. This also applies to local import folders.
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

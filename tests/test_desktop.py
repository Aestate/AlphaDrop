"""End-to-end WebView2 test of a built AlphaDrop release, using two synthetic cards."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import shutil
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]


class DesktopImport(unittest.TestCase):
    def test_two_cards_import_and_existing_files(self):
        with tempfile.TemporaryDirectory(prefix="AlphaDrop QA ") as temp:
            work = Path(temp)
            payload = (ROOT / "tests/fixtures/gradient.jpg").read_bytes()
            landscape = payload
            # EXIF IFD0 Orientation=6, 160×96 JPEG must display as 96×160.
            exif = b"Exif\x00\x00" + bytes.fromhex("49492a0008000000010012010300010000000600000000000000")
            payload = payload[:2] + b"\xff\xe1" + (len(exif)+2).to_bytes(2,"big") + exif + payload[2:]
            for name in ["Card-A", "Card-B"]:
                source = work / name / "DCIM/100MSDCF"
                source.mkdir(parents=True)
                (source / "DSC00001.JPG").write_bytes(payload)
                os.utime(source / "DSC00001.JPG", (1750000000, 1750000000))
            raw = work / "Card-B/DCIM/100MSDCF/DSC00001.ARW"
            raw.write_bytes(b"Synthetic preview fixture\x00" + payload)
            os.utime(raw, (1750000000, 1750000000))
            locked = work / "DSC00001.ARW"
            shutil.copy2(raw, locked)
            locked.chmod(0o444)
            extra = work / "DSC00002.JPG"
            extra.write_bytes(payload + b"QA second exposure")
            os.utime(extra, (1750000000, 1750000000))
            settings = work / "settings"
            settings.mkdir()
            large = work / "Many"
            for group in range(30):
                folder = large / f"set-{group:02}"
                folder.mkdir(parents=True)
                for n in range(100):
                    (folder / f"IMG_{n:04}.JPG").write_bytes(payload if n % 2 else landscape)
            profile = dict(id="fixture", name="离线验收", root=str(work/"Library"),
                           template="{YYYY}/{YYYY}-{MM}-{DD}", split=False, xml=False,
                           proxy=False, mtime=True, clear_index=False)
            (settings / "fixture-profiles.json").write_text(json.dumps(dict(
                profiles=[profile, dict(profile, id="alternate", name="备用验收",
                                         root=str(work/"Alternate")),
                          dict(profile, id="overlap", name="重叠验收", root=str(work/"Card-A")),
                          dict(profile, id="many", name="大量照片", root=str(large))],
                active="fixture", theme="dark")), encoding="utf-8")
            try:
                completed = subprocess.run(["node", "scripts/test-desktop.mjs", str(work)],
                                           cwd=ROOT, capture_output=True, text=True,
                                           encoding="utf-8", errors="replace", timeout=150)
                print(completed.stdout, end="")
                print(completed.stderr, end="")
                if os.environ.get("ALPHADROP_TEST_LOG"):
                    log = Path(os.environ["ALPHADROP_TEST_LOG"])
                    log.parent.mkdir(parents=True, exist_ok=True)
                    log.write_text(completed.stdout + completed.stderr, encoding="utf-8")
                completed.check_returncode()
            finally:
                if os.environ.get("ALPHADROP_TEST_RESULT") and (work/"desktop-result.json").exists():
                    result_path = Path(os.environ["ALPHADROP_TEST_RESULT"])
                    result_path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(work/"desktop-result.json", result_path)
            ui = json.loads((work/"desktop-result.json").read_text(encoding="utf-8"))
            self.assertTrue(ui["success"])
            self.assertEqual(ui["errors"], [])
            self.assertTrue((settings/"thumbnail-cache/thumbnails-v1").is_dir())
            edits = json.loads((settings/"photo-edits.json").read_text(encoding="utf-8"))
            self.assertIn(dict(rating=4, rotation=90, tag="精选", flag="none"), edits.values())
            self.assertTrue(any(x["flag"]=="favorite" and x["rating"]==3 and x["tag"]=="刷新后保存" for x in edits.values()))
            self.assertEqual(set(ui["layouts"]), {"dark", "light"})
            self.assertGreaterEqual(len(ui["checks"]), 20)
            reports = sorted((settings/"history").glob("*.json"))
            self.assertEqual(len(reports), 6)
            runs = [json.loads(p.read_text(encoding="utf-8")) for p in reports]
            first, second, last_only, third, unlocked, movies = runs
            self.assertEqual(len(movies["outcome"]["written"]),4)
            for target in movies["outcome"]["written"]:
                path=Path(target)
                expected_video = (ROOT/"tests/fixtures/sunset.mp4").read_bytes() if path.suffix==".MP4" else ("video-fixture-"+path.name).encode()
                if path.name == "C1001.MP4":
                    # The desktop fixture puts a legal MP4 free box ahead of the
                    # trailing index so playback must read past the chunk limit.
                    offset = expected_video.index(b"moov") - 4
                    size = 9 * 1024 * 1024
                    padding = size.to_bytes(4, "big") + b"free" + bytes(size - 8)
                    expected_video = expected_video[:offset] + padding + expected_video[offset:]
                self.assertEqual(path.read_bytes(), expected_video)
                self.assertEqual(next((work/"Card-A").rglob(path.name)).read_bytes(),path.read_bytes())
            self.assertTrue(all(r["status"] == "completed" and "next" not in r for r in runs))
            self.assertEqual(len(first["outcome"]["written"]), 2)
            self.assertEqual(len(second["outcome"]["written"]), 1)
            self.assertEqual(len(second["outcome"]["existing"]), 2)
            self.assertEqual([r["outcome"]["deleted"] for r in [first, second]], [[], []])
            self.assertEqual(len(last_only["outcome"]["existing"]), 1)
            self.assertEqual([Path(p).name for p in last_only["outcome"]["deleted"]], ["DSC00002.JPG"])
            self.assertFalse((work/"Card-B/DCIM/100MSDCF/DSC00002.JPG").exists())
            self.assertEqual(next((work/"Library").rglob("DSC00002.JPG")).read_bytes(), payload + b"QA second exposure")
            self.assertEqual([Path(p).name for p in third["outcome"]["protected"]], ["DSC00001.ARW"])
            self.assertEqual([Path(p).name for p in unlocked["outcome"]["deleted"]], ["DSC00001.ARW"])
            self.assertFalse((work/"Card-A/DCIM/100MSDCF/DSC00001.ARW").exists())
            self.assertEqual(len(third["outcome"]["deleted"]), 1)
            self.assertEqual(len(third["outcome"]["existing"]), 2)
            self.assertEqual(third["outcome"]["written"], [])
            removed = Path(third["outcome"]["deleted"][0])
            expected = work/"Card-A/DCIM/100MSDCF/DSC00001.JPG"
            self.assertTrue(removed.parent.samefile(expected.parent))
            self.assertEqual(removed.name, expected.name)
            self.assertFalse(expected.exists())
            for source in work.glob("Card-*/DCIM/100MSDCF/*"):
                copies = list((work / "Library").rglob(source.name))
                self.assertEqual(len(copies), 1)
                self.assertEqual(hashlib.sha256(copies[0].read_bytes()).digest(),
                                 hashlib.sha256(source.read_bytes()).digest())
            self.assertEqual(len(list(work.glob("Card-B/DCIM/100MSDCF/*"))), 2)
            self.assertEqual((work/"Card-B/DCIM/100MSDCF/DSC00001.JPG").read_bytes(), payload)
            self.assertEqual(raw.read_bytes(), b"Synthetic preview fixture\x00" + payload)
            self.assertEqual(len(list((work/"Library").rglob("*.JPG"))), 2)
            self.assertEqual(len(list((work/"Library").rglob("*.ARW"))), 1)
            self.assertFalse((work/"Alternate").exists(), "切换预设只生成计划，不能创建导入输出")
            persisted = json.loads((settings/"profiles.json").read_text(encoding="utf-8"))
            self.assertEqual(persisted["active"], "fixture")
            self.assertEqual(persisted["theme"], "light")
            # WebView2's crash reporter can outlive the native window briefly.
            # Wait for its handle to be released before TemporaryDirectory exits.
            marker = work / "webview/EBWebView/CrashpadMetrics-active.pma"
            for _ in range(60):
                try:
                    marker.unlink(missing_ok=True)
                    break
                except PermissionError:
                    time.sleep(0.25)


if __name__ == "__main__":
    unittest.main()

import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { basename, join, resolve } from "node:path";
import {
  createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

// Generate only synthetic clips in a disposable local test directory.
// The encoder is a test dependency, never the bundled playback runtime.
const fixturesOnly = process.argv.includes("--fixtures-only");
const encoder = process.env.ALPHADROP_FIXTURE_FFMPEG && resolve(process.env.ALPHADROP_FIXTURE_FFMPEG);
const exe = resolve(process.env.ALPHADROP_TEST_EXE || "src-tauri/target/release/alphadrop.exe");
if (!encoder || !existsSync(encoder) || (!fixturesOnly && !existsSync(exe))) {
  console.error("Set ALPHADROP_FIXTURE_FFMPEG to the local GPL fixture encoder and ALPHADROP_TEST_EXE to the desktop executable.");
  process.exit(2);
}

const fixtures = [
  { name: "C0001", codec: "libx265", pixelFormat: "yuv422p10le", duration: 12, audio: true },
  { name: "C0002", codec: "libx264", pixelFormat: "yuv422p10le", duration: 3, audio: true },
  { name: "C0003", codec: "libx265", pixelFormat: "yuv420p10le", duration: 3, audio: false },
  { name: "C0004", codec: "libx265", pixelFormat: "yuv422p10le", duration: 4.5, audio: true,
    rate: "60000/1001", pcm: "pcm_s24le", channels: 4 },
  { name: "C0005", codec: "libx264", pixelFormat: "yuv422p10le", duration: 4.5, audio: true,
    rate: "25", gop: 50 },
];
const work = mkdtempSync(join(tmpdir(), "AlphaDrop XAVC QA "));
const card = join(work, "Card-XAVC 试片");
const clips = join(card, "PRIVATE", "M4ROOT", "CLIP");
const library = join(work, "Library");
const settings = join(work, "settings");
const digest = async (path) => {
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(path)) sha.update(chunk);
  return sha.digest("hex");
};
const ensure = (condition, message) => {
  if (!condition) throw new Error(message);
};
let stage = "";
const step = async (label, action) => {
  stage = label;
  await action();
  console.log("PASS " + label);
};
let child, ended, browser, launchFailed = false, pageErrors = 0;

try {
  await step("Generate 4K XAVC-style synthetic test clips", async () => {
    mkdirSync(clips, { recursive: true });
    mkdirSync(settings);
    for (const fixture of fixtures) {
      fixture.path = join(clips, fixture.name + ".MP4");
      const args = [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-f", "lavfi", "-i", "testsrc=size=3840x2160:rate=" + (fixture.rate || "24"),
      ];
      if (fixture.audio) {
        args.push("-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000");
      }
      args.push(
        "-t", String(fixture.duration), "-map", "0:v:0",
        "-c:v", fixture.codec, "-preset", "ultrafast", "-pix_fmt", fixture.pixelFormat,
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        "-threads", "4",
      );
      if (fixture.codec === "libx264") {
        args.push("-profile:v", "high422", "-g", String(fixture.gop || 1), "-crf", "26");
      } else {
        args.push("-tag:v", "hvc1", "-x265-params", "pools=4:frame-threads=2:keyint=48:log-level=error", "-crf", "26");
      }
      if (fixture.audio) args.push("-map", "1:a:0", "-c:a", fixture.pcm || "pcm_s16le", "-ac", String(fixture.channels || 2));
      else args.push("-an");
      args.push("-movflags", "+faststart", fixture.path);
      const result = spawnSync(encoder, args, { windowsHide: true, stdio: "inherit", timeout: 300000 });
      ensure(result.status === 0, "Fixture encoder failed for " + fixture.name);
      fixture.digest = await digest(fixture.path);
      console.log("Generated", fixture.name, fixture.codec, fixture.pixelFormat, fixture.duration + "s", fixture.rate || "24", fixture.audio ? (fixture.pcm || "pcm_s16le") + "/" + (fixture.channels || 2) + "ch" : "silent");
    }
    writeFileSync(join(settings, "profiles.json"), JSON.stringify({
      profiles: [{
        id: "xavc-qa", name: "XAVC QA", root: library,
        template: "{YYYY}/{YYYY}-{MM}-{DD}", split: false,
        xml: false, proxy: false, mtime: true, clear_index: false,
      }],
      active: "xavc-qa", theme: "dark",
    }));
  });

  if (!fixturesOnly) {
    stage = "Launch isolated local-only desktop";
    const server = createServer();
    await new Promise((done, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", done);
    });
    const port = server.address().port;
    await new Promise((done) => server.close(done));
    const endpoint = "http://127.0.0.1:" + port;
    child = spawn(exe, ["--local-only", card], {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        ALPHADROP_FIXTURE_FFMPEG: "",
        ALPHADROP_LOCAL_DATA: settings,
        WEBVIEW2_USER_DATA_FOLDER: join(work, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-port=" + port +
          " --remote-debugging-address=127.0.0.1 --disable-background-networking",
      },
    });
    child.once("error", () => { launchFailed = true; });
    ended = new Promise((done) => child.once("close", done));
    let connected = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (launchFailed || child.exitCode !== null) throw new Error("Launch failed");
      try {
        if ((await fetch(endpoint + "/json/version")).ok) {
          connected = true;
          break;
        }
      } catch {}
      await delay(250);
    }
    ensure(connected, "WebView2 CDP endpoint did not start");
    browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
    const context = browser.contexts()[0];
    const page = context.pages()[0] || await context.waitForEvent("page", { timeout: 8000 });
    page.on("pageerror", () => { pageErrors++; });
    page.setDefaultTimeout(20000);
    await page.locator(".profile-trigger").waitFor();
    await page.evaluate(() => localStorage.setItem("alphadrop.language", "zh-CN"));
    await page.reload();

    const tile = (fixture) => page.locator(".import-media").filter({ hasText: fixture.name }).first();
    const dialog = page.locator(".video-player-dialog");
    const video = dialog.locator("video");
    const open = async (fixture) => {
      await tile(fixture).locator(".media-open").click();
      await dialog.waitFor();
    };
    const close = async () => {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      ensure(await video.count() === 0, "Playback element survived close");
    };
    const assertPicture = async (element) => {
      // A populated, colourful test frame establishes real image decoding.
      const pixels = await element.evaluate((media) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const context = canvas.getContext("2d");
        context.drawImage(media, 0, 0, 32, 32);
        const rgba = context.getImageData(0, 0, 32, 32).data;
        let minimum = 255, maximum = 0, colourful = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          const lo = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
          const hi = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]);
          minimum = Math.min(minimum, lo);
          maximum = Math.max(maximum, hi);
          if (hi - lo > 24) colourful++;
        }
        return { minimum, maximum, colourful };
      });
      ensure(pixels.maximum - pixels.minimum > 100 && pixels.colourful > 50, "Frame was blank or lacked decoded picture content");
    };

    await step("Decoded video thumbnails for all fixtures", async () => {
      for (const fixture of fixtures) {
        const thumb = tile(fixture).locator(".thumb img");
        await tile(fixture).scrollIntoViewIfNeeded();
        await thumb.waitFor({ timeout: 15000 });
        await page.waitForFunction((el) => el.complete && el.naturalWidth > 0 && el.naturalHeight > 0,
          await thumb.elementHandle(), { timeout: 20000 });
        ensure(await thumb.evaluate(img=>img.naturalWidth===320 && img.naturalHeight===180), "Expected a 320 × 180 thumbnail");
        await assertPicture(thumb);
      }
    });

    page.on("console", msg => {if (msg.type()==="warning") console.log(msg.text().slice(0,140));});
    const native = dialog.locator(".video-original");
    const waitNative = async (predicate) => {
      await page.waitForFunction(predicate, undefined, {timeout:16000});
    };
    const assertNativePicture = () => {
      if (!process.argv.includes("--surface")) return;
      const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-File",
        resolve("scripts/test-video-surface.ps1"), "-Launcher", String(child.pid)],
        { encoding:"utf8", windowsHide: true, timeout: 12000 });
      console.log(result.stdout.trim());
      ensure(result.status===0, "No native picture: " + result.stderr.slice(0,240));
    };
    for (const f of fixtures) {
      await step("Native " + f.name + " original dimensions, rate, clock, pause and seek", async () => {
        const started=Date.now();
        await open(f);
        await page.locator('.video-original[data-ready="true"]').waitFor({timeout:16000});
        console.log("ready ms", Date.now()-started, await native.evaluate(n=>({...n.dataset})));
        ensure(await native.locator(".original-volume").count() === Number(f.audio), "Wrong audio track detection");
        ensure(await native.locator(".original-progress").evaluate(el => Number(el.max)).then(duration=>Math.abs(duration-f.duration)<0.15), "Wrong duration");
        const meta=await native.evaluate(n=>({...n.dataset}));
        ensure(Number(meta.width)===3840 && Number(meta.height)===2160, "not 4K");
        const fps = f.rate==="60000/1001" ? 60000/1001 : Number(f.rate||24);
        ensure(Math.abs(Number(meta.fps)-fps)<0.05, "wrong FPS");
        await waitNative(() => Number(document.querySelector(".video-original")?.dataset.time)>0.4);
        if(f.audio) await waitNative(() => Number(document.querySelector(".video-original")?.dataset.audio)>0);
        if (f.rate === "60000/1001") {
          await waitNative(() => Number(document.querySelector(".video-original")?.dataset.time)>2.4);
          console.log("59.94p after 2.4s", await native.evaluate(n=>({...n.dataset})));
        }
        await native.getByRole("button",{name:"暂停",exact:true}).click();
        await waitNative(()=>document.querySelector(".video-original")?.dataset.paused==="true");
        if(f===fixtures[0]) assertNativePicture();
        const seek=native.locator(".original-progress");
        const box=await seek.boundingBox();
        await seek.click({position:{x:box.width*0.72,y:box.height/2}});
        await page.waitForFunction(d=>Math.abs(+document.querySelector(".video-original")?.dataset.time-d*0.72)<0.5,f.duration,{timeout:5000});
        await native.getByRole("button",{name:"播放",exact:true}).click();
        await waitNative(()=>document.querySelector(".video-original")?.dataset.paused==="false");
        if(f===fixtures[0]){
          // WebView2 requires a focused document and a fresh user gesture.
          await page.bringToFront();
          await page.evaluate(() => document.addEventListener("fullscreenerror", () =>
            console.warn("WebView2 fullscreen failed, document focus=" + document.hasFocus()), {once:true}));
          console.log("Fullscreen eligibility", await page.evaluate(() => [document.hasFocus(), document.fullscreenEnabled, document.visibilityState]));
          await native.getByRole("button",{name:"全屏",exact:true}).click();
          await waitNative(()=>!!document.fullscreenElement);
          await page.waitForTimeout(400);
          assertNativePicture();
          await native.getByRole("button",{name:"退出全屏",exact:true}).click();
          await waitNative(()=>!document.fullscreenElement);
        }
        await close();
        ensure(await native.count()===0,"Native player survived close");
      });
    }
    await step("No changes to simulated card originals or page errors", async () => {
      for (const fixture of fixtures) {
        ensure(await digest(fixture.path) === fixture.digest, "Source was modified: " + fixture.name);
      }
      ensure(pageErrors === 0, "Uncaught WebView2 page errors");
    });
  }
} catch (error) {
  console.error(error.message);
  console.error(error.name, error.stack?.split("\n")
    .filter((line) => line.includes("test-xavc-desktop.mjs:"))
    .map((line) => line.split("mjs:").at(-1)).join(" "));
  console.error("FAIL " + stage);
  process.exitCode = 1;
} finally {
  if (child?.pid && child.exitCode === null) {
    const target = /-Portable\.exe$/i.test(basename(exe))
      ? "(Get-CimInstance Win32_Process -Filter \"ParentProcessId=" + child.pid +
        " AND Name='alphadrop.exe'\").ProcessId"
      : String(child.pid);
    const command = "$targetId=" + target + "; if ($targetId) { $process=Get-Process -Id $targetId" +
      " -ErrorAction SilentlyContinue; if ($process) { [void]$process.CloseMainWindow() } }";
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
      { windowsHide: true, encoding: "utf8" });
  }
  if (browser) await browser.close().catch(() => {});
  if (ended && !(await Promise.race([ended.then(() => true), delay(10000, false)]))) {
    if (child.exitCode === null) child.kill();
    await Promise.race([ended, delay(5000)]);
  }
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 15, retryDelay: 250 });
  } catch {
    console.error("FAIL isolated test directory cleanup");
    process.exitCode = 1;
  }
}

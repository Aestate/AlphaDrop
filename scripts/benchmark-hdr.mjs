import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

// No sample discovery, screenshots, traces, raw error dumps or permanent logs.
const count = Number(process.env.ALPHADROP_BENCH_COUNT || 8);
const mode = process.env.ALPHADROP_BENCH_MODE || "balanced";
const interrupt = process.env.ALPHADROP_BENCH_INTERRUPT === "1";
if (!["balanced", "full", "eco"].includes(mode)) throw Error("Unknown performance mode");
if (!Number.isInteger(count)||count<1||count>32) throw Error("Expected 1–32 pairs");
const input = process.env.ALPHADROP_HDR_SAMPLE;
if (!input || !/^DSC019(31|26)\.JPG$/i.test(basename(input))) {
  console.error("Set ALPHADROP_HDR_SAMPLE to the local DSC01931.JPG or DSC01926.JPG.");
  process.exit(2);
}
const jpeg = resolve(input);
const stem = basename(jpeg).slice(0, -4);
const raw = join(dirname(jpeg), stem + ".ARW");
const exe = resolve(
  process.env.ALPHADROP_TEST_EXE || "src-tauri/target/release/alphadrop.exe",
);
if (![jpeg, raw, exe].every(existsSync)) {
  console.error("The specified pair or desktop executable is missing.");
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), "AlphaDrop HDR QA "));
const card = join(work, "Card-HDR");
const dcim = join(card, "DCIM", "100MSDCF");
const library = join(work, "Library");
const settings = join(work, "settings");
const names = [stem + ".JPG", stem + ".ARW"];
const originals = [jpeg, raw];
if (count > 1) {
  for (const ext of ["JPG", "ARW"]) originals.push(join(dirname(jpeg), "DSC01929." + ext));
}
const copies = names.map((name) => join(dcim, name));
const digest = async (path) => {
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(path)) sha.update(chunk);
  return sha.digest("hex");
};
const same = async (path, expected) => (await digest(path)) === expected;
const ensure = (condition) => {
  if (!condition) throw new Error("assertion failed");
};
const files = (root) => {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return files(path);
    return entry.isFile() ? [path] : [];
  });
};
const isHdr = (path) => /_HDR\.JPG$/i.test(path) || relative(library, path).split(sep)
  .some((part) => part.toUpperCase() === "UHDR");
let stage = "";
const step = async (label, action) => {
  stage = label;
  await action();
  console.log("PASS " + label);
};
let child, ended, browser, launchFailed = false, pageErrors = 0;
let expected;
try {
  await step("Isolated card and settings", async () => {
    mkdirSync(dcim, { recursive: true });
    mkdirSync(settings);
    expected = await Promise.all(originals.map(digest));
    for (const [index, path] of originals.slice(0, 2).entries()) {
      const { atime, mtime } = statSync(path);
      copyFileSync(path, copies[index]);
      chmodSync(copies[index], 0o666);
      utimesSync(copies[index], atime, mtime);
      ensure(await same(copies[index], expected[index]));
    }
    for (let i=1;i<count;i++) {
      for (const ext of ["JPG","ARW"]) {
        const sample=(i%2?"DSC01929":stem)+"."+ext;
        copyFileSync(join(dirname(jpeg),sample),join(dcim,"DSC"+(2000+i).toString().padStart(5,"0")+"."+ext));
      }
    }
    writeFileSync(join(settings, "profiles.json"), JSON.stringify({
      profiles: [{
        id: "hdr-qa", name: "HDR QA", root: library,
        template: "{YYYY}/{YYYY}-{MM}-{DD}", split: false,
        xml: false, proxy: false, mtime: true, clear_index: false,
      }],
      active: "hdr-qa", theme: "dark", hdr: {auto:true,location:"subfolder",strength:"normal",performance: mode},
    }));
  });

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
      ALPHADROP_HDR_SAMPLE: "",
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
    if (launchFailed || child.exitCode !== null) throw new Error("launch failed");
    try {
      if ((await fetch(endpoint + "/json/version")).ok) {
        connected = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  ensure(connected);
  browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ||
    await context.waitForEvent("page", { timeout: 8000 });
  page.on("pageerror", () => { pageErrors++; });
  page.setDefaultTimeout(20000);
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const text = (root, value) => root.getByText(value, { exact: true });
  await page.locator(".profile-trigger").waitFor();
  await page.evaluate(() => localStorage.setItem("alphadrop.language", "zh-CN"));
  await page.reload();


  await page.locator('button[aria-label="详细清单"]:enabled').waitFor();
  await button("Ultra HDR 队列").click();
  await button("暂停队列").click();
  await button("继续队列").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  stage="import";
  const ti=performance.now();
  await page.locator(".actionbar button.primary:enabled").click();
  await page.getByRole("heading",{name:"已完成",exact:true}).waitFor({timeout:30000});
  console.log('local import ms',Math.round(performance.now()-ti));
  await button("完成",dialog).click();
  await button("Ultra HDR 队列").click();
  await text(dialog.getByRole("status"),"等待处理 "+count).waitFor();
  stage="queue";
  const resume=button("继续队列");
  await resume.waitFor();
  const progress = dialog.getByRole("progressbar", { name:"本轮 HDR" });
  await progress.waitFor();
  ensure(await progress.evaluate((el, n) => el.value === 0 && el.max === n, count));
  const t=performance.now();
  await resume.click();
  if (interrupt) {
    stage = "Cancel one running job and immediately retry";
    await text(dialog.getByRole("status"), "正在处理 3").waitFor();
    await button("取消当前任务", dialog).first().click();
    await button("重试", dialog).click();
    await button("暂停队列", dialog).click();
    await button("继续队列", dialog).waitFor();
    await delay(2500);
    const saved = files(library).filter(p => isHdr(p) && /\.jpg$/i.test(p));
    ensure(saved.length > 0 && saved.length < count);
    await button("继续队列", dialog).click();
    await dialog.getByRole("status").getByText(/约剩/).waitFor();
    console.log("PASS cancel, retry, pause, resume and ETA");
  }
  let etaVisible = false;
  const done=new Set(),times=[];
  while (done.size<count && performance.now()-t<240000) {
    for (const p of files(library).filter(p=>isHdr(p)&&p.toLowerCase().endsWith(".jpg")&&!done.has(p))) {
      done.add(p);
      times.push(Math.round(performance.now()-t));
    }
    if (!etaVisible && done.size && await dialog.locator(".task-progress").getByText(/约剩/).count()) {
      etaVisible = true;
    }
    await delay(15);
  }
  ensure(done.size===count);
  await text(dialog.getByRole("status"),"已完成 "+count).waitFor();
  ensure(await progress.evaluate((el,n) => el.value === n && el.max === n, count));
  if (count >= 12) ensure(etaVisible);
  console.log("HDR progress",count,"/",count,"ETA",etaVisible);
  ensure(pageErrors===0);
  ensure(files(library).filter(isHdr).length === count);
  ensure(!files(library).some(path => basename(path).startsWith(".alphadrop-hdr-")));
  console.log(JSON.stringify({count,times,perMinute:60000*count/times.at(-1),uiMs:Math.round(performance.now()-t)}));
  const hash=createHash("sha256");
  for (const file of [...done].sort()) hash.update(await digest(file));
  const combined = hash.digest("hex");
  console.log("Combined output digest", combined);
  if (process.env.ALPHADROP_BENCH_EXPECTED) ensure(combined === process.env.ALPHADROP_BENCH_EXPECTED);
  for (const file of originals) ensure(await same(file,expected[originals.indexOf(file)]));

} catch (e) {
  console.error(e.name, e.stack?.split("\n").filter(s => s.includes("benchmark-hdr.mjs:")).map(s=>s.split("mjs:").at(-1)).join(" "));
  // Playwright errors may contain rendered filenames, paths or photo metadata.
  console.error("FAIL " + stage);
  process.exitCode = 1;
} finally {
  if (child?.pid && child.exitCode === null) {
    // The portable launcher waits for its private AlphaDrop child.
    const target = /-Portable\.exe$/i.test(exe)
      ? "(Get-CimInstance Win32_Process -Filter \"ParentProcessId=" + child.pid +
        " AND Name='alphadrop.exe'\").ProcessId"
      : String(child.pid);
    const close = "$targetId=" + target + "; if ($targetId) { $process=Get-Process -Id $targetId" +
      " -ErrorAction SilentlyContinue; if ($process) { $process.Refresh(); " +
      "Write-Output $process.PeakWorkingSet64; [void]$process.CloseMainWindow() } }";
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", close],
      { windowsHide: true, encoding: "utf8" });
    if (Number(result.stdout)) console.log("App peak working set (bytes)", Number(result.stdout));
  }
  if (browser) await browser.close().catch(() => {});
  if (ended && !(await Promise.race([ended.then(() => true), delay(10000, false, { ref: false })]))) {
    if (child.exitCode === null) child.kill();
    await Promise.race([ended, delay(5000, false, { ref: false })]);
  }
  try {
    // Only remove the directory created by mkdtempSync above.
    rmSync(work, { recursive: true, force: true, maxRetries: 15, retryDelay: 250 });
  } catch {
    console.error("FAIL isolated test directory cleanup");
    process.exitCode = 1;
  }
}

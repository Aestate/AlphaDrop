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
const media = (root) => files(root).filter((p) => /\.(jpg|jpeg|arw)$/i.test(p));
const beside = process.env.ALPHADROP_TEST_BESIDE !== "0";
const isHdr = (path) => /_HDR\.JPG$/i.test(path) || relative(library, path).split(sep)
  .some((part) => part.toUpperCase() === "UHDR");
let stage = "";
const step = async (label, action) => {
  stage = label;
  await action();
  console.log("PASS " + label);
};
let child, ended, browser, launchFailed = false, pageErrors = 0;
let expected, archived, output, outputDigest;
try {
  await step("Isolated card and settings", async () => {
    mkdirSync(dcim, { recursive: true });
    mkdirSync(settings);
    expected = await Promise.all(originals.map(digest));
    for (const [index, path] of originals.entries()) {
      const { atime, mtime } = statSync(path);
      copyFileSync(path, copies[index]);
      chmodSync(copies[index], 0o666);
      utimesSync(copies[index], atime, mtime);
      ensure(await same(copies[index], expected[index]));
    }
    copyFileSync("tests/fixtures/gradient.jpg", join(dcim, "DSC09999.JPG"));
    if (process.env.ALPHADROP_TEST_HEIF) {
      copyFileSync(process.env.ALPHADROP_TEST_HEIF,join(dcim,"DSC07777.HIF"));
      writeFileSync(join(dcim,"DSC07778.HIF"),"not an HEIF image");
    }
    writeFileSync(join(settings, "profiles.json"), JSON.stringify({
      profiles: [{
        id: "hdr-qa", name: "HDR QA", root: library,
        template: "{YYYY}/{YYYY}-{MM}-{DD}", split: false,
        xml: false, proxy: false, mtime: true, clear_index: false,
      }],
      active: "hdr-qa", theme: "dark",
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
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const text = (root, value) => root.getByText(value, { exact: true });
  await page.locator(".profile-trigger").waitFor();
  await page.evaluate(() => localStorage.setItem("alphadrop.language", "zh-CN"));
  await page.reload();

  if (process.env.ALPHADROP_TEST_HEIF) await step("HEIF preview or actionable codec fallback", async () => {
    for (const stem of ["DSC07777", "DSC07778"]) {
      const tile = page.locator(".import-media").filter({ hasText: stem }).first();
      await tile.waitFor();
      const next = context.waitForEvent("page");
      await tile.locator(".media-open").click();
      const viewer = await next;
      const help = button("下载 HEIF 图像扩展",viewer).first();
      const picture = viewer.locator("main img").first();
      await help.or(picture).first().waitFor({timeout:18000});
      if (await help.isVisible()) {
        console.log("HEIF fallback",stem);
      } else {
        ensure(stem === "DSC07777");
        await viewer.waitForFunction(()=> document.querySelector("main img")?.naturalWidth > 0);
        await button("100% 原片",viewer).click();
        await viewer.locator('main img[src^="blob:"]').waitFor();
        console.log("HEIF WIC preview and 1:1 passed");
      }
      const closed = viewer.waitForEvent("close");
      await viewer.keyboard.press("Escape");
      await closed;
    }
  });
  await step("Select the pair and exclude the other photo", async () => {
    await page.locator('button[aria-label="详细清单"]:enabled').waitFor();
    const tile = page.locator(".import-media").filter({hasText:stem}).first();
    await tile.hover();
    await tile.locator(".media-selection-check").click();
    ensure(await page.locator(".import-batch").isVisible());
    await button("详细清单").click();
    ensure(await dialog.locator("tbody tr").count() === 2);
    await page.keyboard.press("Escape");
  });

  await step("Minimum width and paused queue", async () => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", {width:780,height:580,deviceScaleFactor:1,mobile:false});
    ensure(await page.evaluate(() => [".actionbar", ".topbar"].every(selector => {
      const el = document.querySelector(selector);
      return el && el.scrollWidth <= el.clientWidth + 1;
    })));
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await button("Ultra HDR 队列").click();
    await button("暂停队列").click();
    await button("继续队列").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  });

  await step("Enable automatic HDR and persist strength and destination", async () => {
    await button("设置").click();
    const control = dialog.getByRole("switch", {name:"导入后自动生成 Ultra HDR"});
    await control.waitFor();
    ensure(!(await control.isChecked()));
    await control.click();
    ensure(await button("均衡",dialog).getAttribute("aria-pressed")==="true");
    await button(beside ? "全速" : "节能", dialog).click();
    if (beside) {
      await button("原 JPG 同级（_HDR.JPG）", dialog).click();
      await button("增强", dialog).click();
    }
    await button("保存设置",dialog).click();
    await dialog.waitFor({state:"hidden"});
    await button("设置").click();
    ensure(await control.isChecked());
    ensure(await button(beside ? "全速" : "节能",dialog).getAttribute("aria-pressed")==="true");
    ensure(await button(beside ? "增强" : "标准",dialog).getAttribute("aria-pressed")==="true");
    await page.keyboard.press("Escape");
    ensure(await page.locator(".import-batch").isVisible());
  });

  await step("Import completed and both archived originals match byte for byte", async () => {
    await page.locator(".actionbar button.primary:enabled").click();
    await page.getByRole("heading", { name: "已完成", exact: true })
      .waitFor({ timeout: 180000 });
    const imported = media(library).filter((path) => !isHdr(path));
    ensure(imported.length === 2);
    archived = names.map((name) => imported.find((path) => basename(path) === name));
    ensure(archived.every(Boolean));
    for (const [index, path] of archived.entries()) {
      ensure(await same(path, expected[index]));
      ensure(await same(copies[index], expected[index]));
    }
    await button("完成", dialog).click();
  });

  const queueButton = button("Ultra HDR 队列");
  await step("Offline queue completes and publishes a separate verified JPEG", async () => {
    await queueButton.click();
    await text(page, "Ultra HDR 队列").first().waitFor();
    await text(dialog.getByRole("status"), "等待处理 1").waitFor();
    ensure(media(library).filter(isHdr).length === 0);
    await button("继续队列").click();
    await Promise.race([button("预览成片").waitFor({ timeout: 60000 }), text(dialog.getByRole("status"), "失败 1").waitFor({timeout:61000}).then(async()=>{console.error("Queue failed", (await dialog.locator("p.muted").first().innerText()).replace(/(?:[a-z]:|\\\\).*/ig,"[path]"));throw Error("failed");})]);
    await text(dialog.getByRole("status"), "已完成 1").waitFor();
    await dialog.getByRole("status").getByText(/张\/分钟/).waitFor();
    const outputs = media(library).filter(isHdr);
    ensure(outputs.length === 1 && /\.jpe?g$/i.test(outputs[0]));
    output = outputs[0];
    ensure(beside ? output === join(dirname(archived[0]),stem+"_HDR.JPG") :
      relative(library,output).split(sep)[0]==="UHDR");
    outputDigest = await digest(output);
    ensure(outputDigest !== expected[0] && statSync(output).size > statSync(archived[0]).size);
  });

  await step("Base image and gain map preview both decode", async () => {
    await button("预览成片").click();
    await dialog.locator(".hdr-display").waitFor();
    for (const label of ["基础图", "增益图"]) {
      const image = page.getByRole("img", { name: label, exact: true });
      await image.waitFor({ timeout: 60000 });
      const handle = await image.elementHandle();
      await page.waitForFunction(
        (img) => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
        handle,
        { timeout: 60000 },
      );
      await handle.dispose();
    }
    await button("预览成片").click();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  });

  await step("Library rescan shows originals and one HDR copy", async () => {
    await tab("查看").click();
    const gallery = page.getByRole("region", { name: "归档照片" });
    await gallery.waitFor();
    await button("刷新图库").click();
    await page.waitForFunction(() =>
      !document.querySelector('[aria-label="正在刷新图库"]') &&
      document.querySelectorAll(".library-gallery .media").length === 2,
    );
    ensure(media(library).filter(isHdr).length === 1);
    ensure(await same(output, outputDigest));
  });

  await step("HDR badge, format filter and full gain-map JPEG in the viewer", async () => {
    const badges = page.locator(".library-gallery .hdr-badge");
    await badges.first().waitFor();
    ensure(await badges.count() === 1);
    await button("格式筛选").click();
    await page.getByRole("menuitemradio", { name: "Ultra HDR", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".library-gallery .media").length === 1
      && document.querySelector(".library-gallery .hdr-badge"));
    const opened = context.waitForEvent("page", { timeout: 15000 });
    await page.locator(".library-gallery .media-open").click();
    const viewer = await opened;
    viewer.setDefaultTimeout(20000);
    await viewer.locator(".hdr-display").waitFor();
    await viewer.waitForFunction((width) => {
      const image = document.querySelector("main img");
      return image && image.src.startsWith("blob:") && image.naturalWidth === width && image.naturalHeight === 6336;
    }, stem.endsWith("26") ? 9504 : 7392);
    const capabilities = await viewer.evaluate(() => ({
      high: matchMedia("(dynamic-range: high)").matches,
      limit: CSS.supports("dynamic-range-limit", "standard"),
    }));
    console.log("WebView2 HDR capability", capabilities);
    const hdrButton = button("HDR 显示", viewer);
    const sdrButton = button("SDR 显示", viewer);
    if (capabilities.high && capabilities.limit) {
      await sdrButton.click();
      ensure(await viewer.locator("main img").evaluate(img => getComputedStyle(img).getPropertyValue("dynamic-range-limit")) === "standard");
      await hdrButton.click();
      ensure(await viewer.locator("main img").evaluate(img => getComputedStyle(img).getPropertyValue("dynamic-range-limit")) === "no-limit");
    } else if (!capabilities.high) {
      ensure(await hdrButton.isDisabled());
      await viewer.getByText(/当前显示 SDR 基础图/).waitFor();
    }
    // Exercise an SDR-only media query without changing the Windows display.
    const cdp = await context.newCDPSession(viewer);
    await cdp.send("Emulation.setEmulatedMedia", {features: [{name:"dynamic-range", value:"standard"}]});
    if (!await viewer.evaluate(() => matchMedia("(dynamic-range: high)").matches)) {
      await viewer.getByText(/当前显示 SDR 基础图/).waitFor();
      ensure(await hdrButton.isDisabled());
      console.log("PASS SDR fallback");
    }
    await cdp.send("Emulation.setEmulatedMedia", {features: []});
    const closed = viewer.waitForEvent("close");
    await viewer.keyboard.press("Escape");
    await closed;
    await button("格式筛选").click();
    await page.getByRole("menuitemradio", { name: "全部格式", exact: true }).click();
  });

  await step("Rescan recognizes the existing HDR result and offers no duplicate job", async () => {
    const originalFolder = relative(library, dirname(archived[0])).replaceAll("\\", "/");
    const folders = page.locator(".library-folder-row");
    await folders.first().waitFor();
    let chosen;
    for (const candidate of await folders.all()) {
      const value = await candidate.getAttribute("data-folder");
      if (value?.replaceAll("\\", "/") === originalFolder) {
        chosen = candidate;
        break;
      }
    }
    ensure(chosen);
    await chosen.click();
    await page.locator(".library-gallery .media").filter({hasText:"RAW"}).first().click({button:"right"});
    await page.getByRole("menuitem",{name:"生成 Ultra HDR 副本"}).click();
    await text(page,"没有新的 HDR 副本需要生成").waitFor();
    await button("关闭提示").click();
    ensure(!await dialog.count());
    ensure(media(library).filter(isHdr).length === 1);
    ensure(await same(output, outputDigest));
  });

  await step("Normal verified source cleanup deletes only simulated card copies", async () => {
    await tab("导入").click();
    const clean = page.getByRole("button", { name: /^(清理上次已导文件|清理已导文件|清理卡内已导文件)$/ });
    await clean.waitFor();
    await clean.click();
    const checkbox = dialog.getByRole("checkbox", { name: /清理 .*Card-HDR$/ });
    if (!(await checkbox.isChecked())) await checkbox.click();
    await dialog.getByRole("button", { name: /^确认删除(?:卡内)? 2 个文件$/ }).click();
    await page.getByRole("heading", { name: "已完成", exact: true })
      .waitFor({ timeout: 180000 });
    ensure(copies.every((path) => !existsSync(path)));
    ensure(existsSync(join(dcim,"DSC09999.JPG")));
    ensure(media(library).every(path => !path.endsWith("DSC09999.JPG")));
    for (const [index, path] of originals.entries()) {
      ensure(await same(path, expected[index]));
      ensure(await same(archived[index], expected[index]));
    }
    ensure(media(library).filter(isHdr).length === 1);
    ensure(await same(output, outputDigest));
    ensure(pageErrors === 0);
  });
} catch (e) {
  console.error(e.name, e.stack?.split("\n").filter(s => s.includes("test-hdr-desktop.mjs:")).map(s=>s.split("mjs:").at(-1)).join(" "));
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
  if (ended && !(await Promise.race([ended.then(() => true), delay(10000, false)]))) {
    if (child.exitCode === null) child.kill();
    await Promise.race([ended, delay(5000)]);
  }
  try {
    // Only remove the directory created by mkdtempSync above.
    rmSync(work, { recursive: true, force: true, maxRetries: 15, retryDelay: 250 });
  } catch {
    console.error("FAIL isolated test directory cleanup");
    process.exitCode = 1;
  }
}

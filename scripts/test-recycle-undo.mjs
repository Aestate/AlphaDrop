import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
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

  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

if(process.env.ALPHADROP_TEST_RECYCLE !== "1") throw Error("Opt in to recycling one synthetic temporary JPEG with ALPHADROP_TEST_RECYCLE=1");
const exe = resolve(process.env.ALPHADROP_TEST_EXE || "src-tauri/target/release/alphadrop.exe");
if (![exe].every(existsSync)) throw Error("Fixture or application missing.");
const work = mkdtempSync(join(tmpdir(), "AlphaDrop Stress QA "));
const card = join(work,"FakeCard"), dcim = join(card,"DCIM","100MSDCF");
const library = join(work,"Library"), settings = join(work,"settings");
const full = join(library,"Full");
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
let stage = "fixture";
let child, ended, browser, launchFailed = false, pageErrors = 0;
try {

  mkdirSync(dcim,{recursive:true});
  mkdirSync(full,{recursive:true});
  mkdirSync(settings);
  const testFile = join(full,"AlphaDrop-undo-test.JPG");
  copyFileSync(resolve("tests/fixtures/gradient.jpg"),testFile);
  const before = await digest(testFile);
  writeFileSync(join(settings,"profiles.json"),JSON.stringify({
    profiles:[{id:"stable",name:"Stability",root:library,template:"{YYYY}/{YYYY}-{MM}-{DD}",
      split:false,xml:false,proxy:false,mtime:true,clear_index:false}],
    active:"stable",theme:"dark",
  }));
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


  page.setDefaultTimeout(60000);
  const tab = name => page.getByRole("tab", {name, exact:true});
  stage = "isolated shell test";
  await tab("查看").click();
  const gallery = page.locator(".library-gallery");
  await gallery.getByText("1 项",{exact:true}).waitFor();
  await button("查看 AlphaDrop-undo-test.JPG").waitFor();
  ensure(files(library).length === 1 && files(library)[0] === testFile);
  await button("全选当前项目",gallery).click();
  await button("删除所选",gallery).click();
  await dialog.getByText("将把 1 个文件移入 Windows 回收站。").waitFor();
  await button("移入回收站",dialog).click();
  await Promise.race([
    button("撤销").waitFor({timeout:10000}),
    dialog.getByRole("alert").waitFor({timeout:10000}).then(async()=>{
      console.log((await dialog.getByRole("alert").innerText()).replace(/([a-zA-Z]):.*/g, "[test path]"));
      throw Error("Shell error");
    })
  ]);
  ensure(!existsSync(testFile));
  console.log("PASS temporary sample recycled");
  stage = "undo";
  await button("撤销").click();
  await page.locator(".app-toast").getByText("已恢复 1 个文件").waitFor({timeout:10000});
  await button("查看 AlphaDrop-undo-test.JPG").waitFor();
  ensure(await same(testFile,before));
  ensure(pageErrors===0);
  console.log("PASS restored to the same folder with identical bytes");
} catch (e) {
  console.error(e.name, e.stack?.split("\n").filter(s => s.includes("test-recycle-undo.mjs:")).map(s=>s.split("mjs:").at(-1)).join(" "));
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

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

const count = 48, total = 10000;
const jpeg = process.env.ALPHADROP_HDR_SAMPLE;
if (!jpeg || !/^DSC019(31|26)\.JPG$/i.test(basename(jpeg))) throw Error("Specify the offline HDR fixture.");
const originals = [jpeg, join(dirname(jpeg),"DSC01929.JPG")];
const exe = resolve(process.env.ALPHADROP_TEST_EXE || "src-tauri/target/release/alphadrop.exe");
if (![...originals,exe].every(existsSync)) throw Error("Fixture or application missing.");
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
  const hashes = await Promise.all(originals.map(digest));
  mkdirSync(dcim,{recursive:true});
  mkdirSync(full,{recursive:true});
  mkdirSync(settings);
  for(let n=0;n<count;n++) {
    const name = "DSC"+(10000+n)+".JPG";
    for (const dir of [dcim,full]) {
      const file = join(dir,name);
      copyFileSync(originals[n%2],file);
      chmodSync(file,0o666);
    }
  }
  for(let i=0;i<total-count;i++) {
    const folder = join(library,"Set"+String(Math.floor(i/100)).padStart(3,"0"));
    if(i%100===0) mkdirSync(folder);
    copyFileSync(resolve("tests/fixtures/gradient.jpg"),join(folder,"TEST"+i+".JPG"));
  }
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
  stage = "library scan";
  await tab("查看").click();
  const gallery = page.locator(".library-gallery");
  await gallery.getByText(total+" 项",{exact:true}).waitFor();
  const scroll = gallery.locator(".gallery-content");
  console.log("PASS library",total,"photos",count,"large JPEGs");
  for (let pass=0; pass<4; pass++) {
    const view = pass%2 ? "列表视图" : "网格视图";
    stage = "scroll "+pass;
    await button(view,gallery).click();
    const sample = await scroll.evaluate(async el => {
      let peak=0, blank=0;
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      for(let i=0;i<121;i++) {
        el.scrollTop=(el.scrollHeight-el.clientHeight)*(1-Math.abs(60-i)/60);
        await frame(); await frame();
        const n=el.querySelectorAll(".media").length;
        peak=Math.max(peak,n);
        if(!n) blank++;
      }
      return {peak,blank,scrollTop:el.scrollTop};
    });
    console.log("Pass", pass+1, JSON.stringify(sample));
    ensure(sample.peak>0 && sample.peak<150 && sample.blank===0 && sample.scrollTop===0);
    await tab("导入").click();
    await tab("查看").click();
    await gallery.getByText(total+" 项",{exact:true}).waitFor();
  }
  stage="search, select all, clear";
  await button("网格视图",gallery).click();
  await button("全选当前项目",gallery).click();
  await gallery.getByText("已选 "+total+" 项",{exact:true}).waitFor();
  await button("取消选择",gallery).click();
  await gallery.locator("input[type=search]").fill("DSC1");
  await gallery.getByText(count+" 项",{exact:true}).waitFor();
  await button("全选当前项目",gallery).click();
  await button("导出小图", gallery).click();
  stage="export";
  ensure((await dialog.getByLabel("导出目录",{exact:true}).getAttribute("title")).startsWith(full));
  async function measure(label, launch, finished) {
    const start=performance.now();
    await launch();
    const meter=page.locator(".task-progress").filter({hasText:label});
    await meter.getByText(/约剩/).waitFor({timeout:180000});
    const state = await meter.locator("progress").evaluate(p=>[p.value,p.max]);
    ensure(state[0]>0 && state[0]<state[1] && state[1]===count);
    await finished.waitFor({timeout:180000});
    console.log("PASS",stage,"ETA",state.join("/"),"elapsedMs",Math.round(performance.now()-start));
  }
  await measure("导出进度",()=>button("开始导出").click(), page.locator(".app-toast").getByText("已导出 "+count+" 张照片。"));
  stage="full JPEG decode";
  const output=join(full,"Export");
  ensure(files(output).length===count);
  const decode = spawnSync("python", ["-B","-c",
    "from PIL import Image\nimport sys,pathlib\nfor p in pathlib.Path(sys.argv[1]).iterdir():\n with Image.open(p) as im:\n  im.load()\n  assert im.format=='JPEG' and max(im.size)==2048", output],{windowsHide:true});
  ensure(decode.status===0);
  console.log("PASS decoded outputs",count);
  await button("取消选择",gallery).click();
  await tab("导入").click();
  stage="manual batch removal";
  await button("全选当前项目").click();
  await button("删除所选").click();
  const remove=button("确认删除 "+count+" 个文件");
  await remove.waitFor();
  await measure("删除进度",()=>remove.click(),button("撤销"));
  ensure(files(dcim).length===0);
  stage="batch undo";
  await measure("正在恢复",()=>button("撤销").click(), page.locator(".app-toast").getByText("已恢复 "+count+" 个文件"));
  stage="verify";
  for(let n=0;n<count;n++) {
    for(const dir of [dcim,full]) ensure(await same(join(dir,"DSC"+(10000+n)+".JPG"), hashes[n%2]));
  }
  for(const [i,path] of originals.entries()) ensure(await same(path,hashes[i]));
  ensure(pageErrors===0);
  console.log("PASS SHA256 all restored, library and original fixtures unchanged; no page errors");
} catch (e) {
  console.error(e.name, e.stack?.split("\n").filter(s => s.includes("test-stress.mjs:")).map(s=>s.split("mjs:").at(-1)).join(" "));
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

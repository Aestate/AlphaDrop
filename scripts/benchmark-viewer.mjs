// Usage: node scripts/benchmark-viewer.mjs <directory of 10 landscape JPEGs wider than 2560px>
// Append --entrance to sample the first animation frame for each of the 11 cold thumbnails.
// Append --scroll to test rapid scrolling with 500 directory entries backed by the test copies.
// Inputs are copied, never edited. All WebView, library and cache state is private to this run.
import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { linkSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
const exe = resolve(process.env.ALPHADROP_TEST_EXE || "src-tauri/target/release/alphadrop.exe");
const inputs = readdirSync(process.argv[2]).filter(name => /\.jpe?g$/i.test(name)).sort().slice(0,10);
if (inputs.length !== 10 || !existsSync(exe)) throw Error("Build AlphaDrop and supply 10 test JPEGs");
const work = mkdtempSync(join(tmpdir(),"AlphaDrop Viewer QA "));
const settings = join(work,"settings"), library = join(work,"Library"), card = join(work,"Card");
const times = {};
const errors = [];
const scroll = process.argv.includes("--scroll");
let browser, child, ended;
try {
  for (const dir of [settings,library,join(card,"DCIM","100MSDCF")]) mkdirSync(dir,{recursive:true});
  copyFileSync(resolve("tests/fixtures/gradient.jpg"),join(card,"DCIM","100MSDCF","DSC00000.JPG"));
  for (let i=0;i<inputs.length;i++) {
    const src=join(process.argv[2],inputs[i]);
    const file=join(library,"TEST_0"+i+".JPG");
    copyFileSync(src,file);
    if (!i) times.bytes=statSync(file).size;
  }
  const payload=readFileSync(join(library,"TEST_09.JPG"));
  writeFileSync(join(library,"TEST_10.ARW"),Buffer.concat([Buffer.from("Synthetic embedded JPEG test"),payload]));
  if (scroll) {
    for (let i=11; i<500; i++) {
      linkSync(join(library,"TEST_0"+(i%10)+".JPG"),join(library,"TEST_"+String(i).padStart(3,"0")+".JPG"));
    }
  }
  writeFileSync(join(settings,"profiles.json"),JSON.stringify({
    profiles:[{id:"bench",name:"Test",root:library,template:"{YYYY}/{YYYY}-{MM}-{DD}",split:false,xml:false,proxy:false,mtime:true,clear_index:false}],
    active:"bench",theme:"dark",
  }));
  const server=createServer();
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const endpoint="http://127.0.0.1:"+server.address().port;
  await new Promise(r=>server.close(r));
  child=spawn(exe,["--local-only",card],{windowsHide:true,stdio:["ignore","ignore","inherit"],env:{
    ...process.env,ALPHADROP_LOCAL_DATA:settings,WEBVIEW2_USER_DATA_FOLDER:join(work,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+endpoint.split(":").pop()+" --remote-debugging-address=127.0.0.1 --disable-background-networking"}});
  ended=new Promise(r=>child.once("close",code=>{console.log("app exit",code);r();}));
  for (let i=0;i<80;i++) {
    try { if ((await fetch(endpoint+"/json/version")).ok) break; } catch {}
    await delay(200);
  }
  browser=await chromium.connectOverCDP(endpoint,{timeout:5000});
  const context=browser.contexts()[0], page=context.pages()[0] ?? await context.waitForEvent("page");
  const watch=p=>p.on("pageerror",e=>errors.push(e.message));
  watch(page);
  await page.locator(".profile-trigger").waitFor();
  await page.evaluate(()=>localStorage.setItem("alphadrop.language","zh-CN"));
  await page.reload();
  if (process.argv.includes("--entrance")) {
    times.entrance=await page.getByRole("tab",{name:"查看"}).evaluate(async tab=>{
      if(matchMedia("(prefers-reduced-motion: reduce)").matches) return "reduced";
      const start=performance.now();
      const seen=new Set();
      const samples=[];
      tab.click();
      while(performance.now()-start<12000) {
        await new Promise(requestAnimationFrame);
        for(const anim of document.getAnimations()) {
          if(anim.id!=="folder-enter" || seen.has(anim)) continue;
          const target=anim.effect.target;
          if(!target.closest(".library-gallery")) continue;
          const image=target.querySelector("img");
          seen.add(anim);
          samples.push({
            at:Math.round(performance.now()-start),
            ready:!!(image?.complete && image.naturalWidth),
            delay:anim.effect.getTiming().delay, duration:anim.effect.getTiming().duration
          });
        }
        if(samples.length===11) break;
      }
      return samples;
    });
    console.log("entrance", JSON.stringify(times.entrance));
    if (times.entrance!=="reduced" && (times.entrance.length!==11 ||
        times.entrance.some(x=>!x.ready || x.duration!==340 || x.delay>300)))
      throw Error("Cold thumbnails did not all enter after loading");
  } else if (scroll) {
    await page.getByRole("tab",{name:"查看"}).click();
    await page.locator(".library-gallery .thumb img").first().waitFor();
    times.scroll=await page.locator(".library-gallery .virtual-gallery").evaluate(async root=>{
      const frame=()=>new Promise(requestAnimationFrame);
      if (root.scrollHeight < root.clientHeight * 8) throw Error("Test grid too short");
      const jump=async end=>{
        for (let i=1;i<8;i++) {
          root.scrollTop=(root.scrollHeight-root.clientHeight)*(end ? i/8 : 1-i/8);
          await new Promise(r=>setTimeout(r,40));
        }
        const start=performance.now();
        root.scrollTop=end ? root.scrollHeight : 0;
        await frame();
        await frame();
        const sample=[];
        let count=0;
        while (performance.now()-start<20000) {
          await frame();
          const box=root.getBoundingClientRect();
          const visible=[...root.querySelectorAll(".virtual-media-cell")].filter(el=>{
            const rect=el.getBoundingClientRect();
            return rect.bottom>box.top && rect.top<box.bottom;
          });
          const loaded=visible.filter(el=>{
            const img=el.querySelector(".thumb img");
            return img?.complete && img.naturalWidth>0;
          }).length;
          if (loaded!==count) {
            count=loaded;
            sample.push([Math.round(performance.now()-start),count]);
          }
          if (count>0 && count===visible.length) return {visible:count,sample};
        }
        throw Error("Incomplete viewport "+JSON.stringify(sample));
      };
      return {bottom:await jump(true),top:await jump(false)};
    });
    console.log("scroll",JSON.stringify(times.scroll));
  } else {
    await measureViewer();
  }
  async function measureViewer() {
    const gallery=page.locator(".library-gallery");
    for (const pass of ["gridCold","gridWarm"]) {
      times[pass] = await page.getByRole("tab",{name:"查看"}).evaluate(async tab=>{
        const start=performance.now(), sample=[];
        tab.click();
        while(performance.now()-start<40000) {
          await new Promise(requestAnimationFrame);
          const count=[...document.querySelectorAll(".library-gallery .thumb img")].filter(img=>img.complete && img.naturalWidth).length;
          if(count>sample.length) while(sample.length<count) sample.push(Math.round(performance.now()-start));
          if(count===11) return sample;
        }
        throw Error("Incomplete test grid: "+sample.length);
      });
      console.log(pass,JSON.stringify(times[pass]));
      if(pass==="gridCold") {
        await page.reload();
        await page.locator(".profile-trigger").waitFor();
      }
    }
    await delay(1300);
    for (const pass of ["first","reopen"]) {
      const opened=context.waitForEvent("page");
      const start=performance.now();
      await gallery.getByRole("button",{name:"查看 TEST_00.JPG",exact:true}).click();
      const win=await opened;
      watch(win);
      await win.waitForFunction(()=>document.querySelector(".viewer-canvas[data-ready=true] img")?.naturalWidth===2560);
      const launch=Math.round(performance.now()-start);
      const flip=await win.evaluate(async()=>{
        const results=[];
        for(let i=1;i<=7;i++) {
          await new Promise(r=>setTimeout(r,300));
          const t=performance.now();
          window.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",cancelable:true}));
          const frame=()=>new Promise(requestAnimationFrame);
          for (;;) {
            await frame();
            const img=document.querySelector(".viewer-canvas[data-ready=true] img");
            if (img?.alt==="TEST_0"+i+".JPG" && img.naturalWidth===2560 && img.complete) break;
            if(performance.now()-t>12000) throw Error("Full preview timed out on "+i);
          }
          await frame();
          results.push(Math.round(performance.now()-t));
        }
        return results;
      });
      times[pass]={launch,flip,median:[...flip].sort((a,b)=>a-b)[3]};
      console.log(pass,JSON.stringify(times[pass]));
      if(pass==="first"){
        await delay(2000);
        times.backend=await win.evaluate(async()=>{
          const invoke=window.__TAURI_INTERNALS__.invoke;
          const {token,photos}=await invoke("viewer_selection");
          const probe=async(cmd,index)=>{
            const start=performance.now();
            const result=await invoke(cmd,{token,group:photos[index].id});
            return [Math.round(performance.now()-start),result.byteLength??result.length??0];
          };
          const out={};
          for(const cmd of ["photo_details","original","preview"]) {
            out[cmd]=[];
            for(const i of [9,9,9]) out[cmd].push(await probe(cmd,i));
          }
          out.embedded=await probe("preview",10);
          return out;
        });
        console.log("backend",JSON.stringify(times.backend));
      }
      const closed=win.waitForEvent("close");
      await win.keyboard.press("Escape");
      await closed;
    }
  }
  if(errors.length) throw Error(errors.join(", "));
  if(process.env.ALPHADROP_BENCH_RESULT) writeFileSync(process.env.ALPHADROP_BENCH_RESULT,JSON.stringify(times,null,2));
} finally {
  if (child?.pid && child.exitCode === null) {
    // Close the native test window just as its title-bar button would. For a
    // portable build the NSIS process owns one child, the actual application.
    const script =
      "$testRoot=" +
      child.pid +
      ";" +
      "$ids=@($testRoot)+@(Get-CimInstance Win32_Process -Filter \"ParentProcessId=$testRoot AND Name='alphadrop.exe'\" | ForEach-Object ProcessId);" +
      "Get-Process -Id $ids -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'alphadrop' } | ForEach-Object { [void]$_.CloseMainWindow() }";
    spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true },
    );
    if (browser) await browser.close().catch(() => {});
    if (
      (await Promise.race([ended.then(() => true), delay(10000, false)])) ===
      false
    ) {
      throw Error("The test application did not exit after closing its window.");
    }
  } else if (browser) {
    await browser.close().catch(()=>{});
  }
  rmSync(work,{recursive:true,force:true,maxRetries:15,retryDelay:250});
}

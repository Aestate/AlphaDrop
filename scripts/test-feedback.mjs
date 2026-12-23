// Run the actual React dialogs with deterministic responses in an isolated,
// offline browser. No Tauri backend, filesystem commands or Windows trash.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const fixture = await build({
  stdin: {
    loader: "tsx", resolveDir: process.cwd(),
    contents: `
      import { createRoot } from "react-dom/client";
      import { useState } from "react";
      import { LibraryRecycleDialog } from "./src/components/LibraryFileDialogs";
      import { Toast } from "./src/components/Toast";
      const request = {token:"test",groups:[0,1],mergedGroups:[]};
      function Scenario() {
        const [open, setOpen] = useState(true);
        return <>{open && <LibraryRecycleDialog request={request}
          onClose={() => setOpen(false)} onRecycled={() => window.refreshes++} />}<Toast /></>;
      }
      createRoot(document.getElementById("root")).render(<Scenario />);
    `,
  },
  bundle: true, write: false, platform: "browser", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  for (const failedCount of [0, 1]) {
    const page = await browser.newPage({locale: "zh-CN", offline: true});
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => route.fulfill({contentType:"text/html", body:'<div id="root"></div>'}));
    await page.goto("http://fixture.invalid/");
    await page.evaluate(failed => {
      localStorage.setItem("alphadrop.language", "zh-CN");
      window.refreshes = 0;
      window.__TAURI_INTERNALS__ = {
        async invoke(name, args) {
          const counts = { fileCount: 2, groupCount: 2, protectedCount: 0, protectedFileCount: 0, skippedCount: 0 };
          if (name === "recycle_preflight") return {...counts, confirmation: "fixture"};
          if (name !== "recycle_photos" || args.confirmation !== "fixture") throw Error("Unexpected command");
          return {...counts, fileCount: 2 - failed, failedCount: failed};
        },
      };
    }, failedCount);
    await page.addScriptTag({content: fixture.outputFiles[0].text});
    const dialog = page.getByRole("dialog");
    await dialog.getByText("将把 2 个文件移入 Windows 回收站。").waitFor();
    await dialog.getByRole("button", { name: "移入回收站", exact:true }).click();
    if (!failedCount) {
      await page.locator(".app-toast").getByText("已将 2 个文件移入回收站。").waitFor();
      assert.equal(await dialog.count(), 0);
      await page.locator(".app-toast").waitFor({state:"hidden", timeout:7000});
    } else {
      await dialog.getByText("1 个文件移动失败。").waitFor();
      assert.equal(await page.locator(".app-toast").count(), 0);
    }
    assert.equal(await page.evaluate(() => window.refreshes), 1);
    console.log("PASS", failedCount ? "Partial failures keep details" : "Success closes dialog, refreshes once and expires");
    await page.close();
  }
} finally {
  await browser.close();
}

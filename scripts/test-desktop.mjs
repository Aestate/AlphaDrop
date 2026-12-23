import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { resolve, join, extname } from "node:path";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  renameSync,
  statSync,
  readdirSync,
} from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const version = JSON.parse(
  readFileSync(resolve("package.json"), "utf8"),
).version;
const shotPrefix = "v" + version.replaceAll(".", "") + "-";
const work = resolve(process.argv[2]);
if (
  !existsSync(join(work, "Card-A/DCIM/100MSDCF/DSC00001.JPG")) ||
  !existsSync(join(work, "Card-B/DCIM/100MSDCF/DSC00001.ARW"))
)
  throw Error("Only the synthetic two-card fixture is supported.");
const evidence = { checks: [], screenshots: [], layouts: {}, errors: [] };
const verify = (condition, message) => {
  if (!condition) throw Error(message);
  evidence.checks.push(message);
};
const exe = resolve(
  process.env.ALPHADROP_TEST_EXE || "src-tauri/target/release/alphadrop.exe",
);
if (!existsSync(exe)) throw Error("Build the release executable first.");
const server = createServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
await new Promise((resolve) => server.close(resolve));
const child = spawn(
  exe,
  ["--local-only", join(work, "Card-A"), join(work, "Card-B")],
  {
    windowsHide: true,
    env: {
      ...process.env,
      ALPHADROP_LOCAL_DATA: join(work, "settings"),
      WEBVIEW2_USER_DATA_FOLDER: join(work, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=" +
        port +
        " --remote-debugging-address=127.0.0.1 --disable-background-networking",
    },
  },
);
const ended = new Promise((resolve) => child.once("exit", resolve));
let browser, page;
try {
  const endpoint = "http://127.0.0.1:" + port;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null)
      throw Error("Desktop exited with code " + child.exitCode);
    try {
      if ((await fetch(endpoint + "/json/version")).ok) break;
    } catch {}
    await delay(250);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
  const context = browser.contexts()[0];
  page =
    context.pages()[0] ||
    (await context.waitForEvent("page", { timeout: 8000 }));
  page.setDefaultTimeout(12000);
  const errors = evidence.errors;
  page.on("pageerror", (e) => errors.push(e.message));
  const screenshot = process.env.ALPHADROP_SCREENSHOT;
  const capture = async (name) => {
    if (screenshot)
      await page.screenshot({
        scale: "css",
        path: join(dirname(screenshot), shotPrefix + name + ".png"),
      });
  };
  const settingsFile = join(work, "settings/profiles.json");
  const language = async (code) => {
    await page.locator('[data-language="' + code + '"]').click();
    const htmlLang = await page.locator("html").getAttribute("lang");
    const expected =
      code === "system"
        ? await page.evaluate(() =>
            /^zh(?:-|$)/i.test(navigator.language) ? "zh-CN" : "en",
          )
        : code;
    verify(htmlLang === expected, "语言切换 " + code);
  };
  const preset = async (value) => {
    await page.getByTestId("archive-format-preset").click();
    await page.locator('[data-format-value="' + value + '"]').click();
  };
  const format = page.getByTestId("archive-format-preset");
  const preview = page.getByTestId("archive-format-preview");
  const split = page.getByTestId("archive-format-split").getByRole("switch");
  const assertTranslated = async (root, label) => {
    const leftovers = await root.evaluate((node) => {
      const text = [
        node.innerText,
        ...Array.from(
          node.querySelectorAll("[aria-label],[title],[placeholder]"),
        )
          .filter((el) => el.getClientRects().length)
          .flatMap((el) =>
            ["aria-label", "title", "placeholder"].map(
              (a) => el.getAttribute(a) || "",
            ),
          ),
      ].join("\n");
      return text
        .split("\n")
        .filter((s) =>
          /\p{Script=Han}/u.test(
            s.replace(
              /简体中文|旅拍|新手归档|离线验收|备用验收|大量照片|重叠验收|刷新后保存|双格式|精选/g,
              "",
            ),
          ),
        )
        .slice(0, 8);
    });
    verify(
      leftovers.length === 0,
      label + " 英文界面和辅助标签 " + leftovers.join(" / "),
    );
  };
  await language("system");
  await language("en");
  await assertTranslated(page.locator(".welcome"), "首次启动");
  await capture("welcome-en");
  await language("zh-CN");
  const onboarding = page.getByLabel("保存文件夹", { exact: true });
  await onboarding.waitFor();
  verify(
    !existsSync(settingsFile) && !(await page.locator(".actionbar").count()),
    "新用户先选目录，未提前保存或显示导入操作",
  );
  verify(!(await onboarding.inputValue()).includes("A7RM5"), "无个人机型预设");
  await capture("welcome");
  const begin = page.getByRole("button", { name: "开始使用" });
  for (const bad of [
    "relative",
    "C:" + String.fromCharCode(92),
    join(work, "DSC00002.JPG"),
  ]) {
    await onboarding.fill(bad);
    if (await begin.isEnabled()) await begin.click();
    await page.getByRole("alert").first().waitFor();
    verify(
      !existsSync(settingsFile),
      "拒绝无效目录 " +
        (bad === "relative"
          ? "相对路径"
          : bad.length === 3
            ? "盘根"
            : "已有文件"),
    );
  }
  const chosen = join(work, "新手归档");
  await onboarding.fill(chosen);
  await page.getByLabel("预设名称", { exact: true }).fill("旅拍");
  await preset("{YYYY}{MM}{DD}");
  verify(
    (await preview.innerText()).includes("20260608"),
    "紧凑日期模板即时预览",
  );
  await format.click();
  const options = page.locator(".archive-format [role=option]");
  await options.first().waitFor();
  const examples = [
    "2026 / 2026-06-08",
    "2026-06-08",
    "20260608",
    "2026-6-8",
    "2026-06",
    "2026 / 06 / 08",
    "2026 / 06 / 2026-06-08",
  ];
  verify(
    !(await page
      .locator(
        ".archive-format input, .archive-format-tokens, [data-format-value=custom]",
      )
      .count()) &&
      JSON.stringify(
        await options.locator(".archive-format-value").allTextContents(),
      ) === JSON.stringify(examples) &&
      !(await page.locator(".archive-format").innerText()).includes("{"),
    "欢迎页仅展示七种目录示例，无输入框或变量",
  );
  await capture("dropdown");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const customized = "{YYYY}/{MM}/{YYYY}-{MM}-{DD}";
  verify(
    (await format.innerText()).includes(examples[6]),
    "键盘选择末项即更新目录",
  );
  await split.click();
  const tree = await preview.innerText();
  verify(
    ["2026", "06", "2026-06-08", "RAW", "DSC00001.ARW"].every((part) =>
      tree.includes(part),
    ),
    "分层日期与媒体格式预览",
  );
  verify(
    !(await page.locator(".welcome [role=alert]").count()),
    "重新选择保存位置后清除上次路径报错",
  );
  await capture("chosen");
  await language("en");
  verify(
    (await format.innerText()).includes(examples[6]) &&
      (await page.locator("#welcome-name").inputValue()) === "旅拍",
    "切换语言保留用户自定义内容",
  );
  await page.locator(".welcome-continue").click();
  await page.locator(".profile-trigger").filter({ hasText: "旅拍" }).waitFor();
  const saved = JSON.parse(readFileSync(settingsFile, "utf8"));
  verify(
    saved.profiles.length === 1 &&
      saved.profiles[0].root === chosen &&
      !saved.first_run &&
      !existsSync(chosen),
    "保存新预设，不提前创建图库或复制文件",
  );
  verify(
    saved.profiles[0].template === customized && saved.profiles[0].split,
    "目录格式和分目录选项已保存",
  );
  const importGrid = page.locator(".import-gallery");
  const sizeControl = importGrid.locator("input[type=range]");
  async function framing(root, choice, label = "缩略图比例") {
    await root.getByRole("button",{name:label, exact:true}).click();
    await page.getByRole("menuitemradio",{name:choice, exact:true}).click();
  }
  verify(await importGrid.locator(".virtual-gallery").getAttribute("data-mode") === "landscape",
    "首次使用默认横幅 3:2");
  await framing(importGrid,"Fit entire image","Thumbnail framing");
  await sizeControl.press("End");
  await page.reload();
  await page.locator(".profile-trigger").filter({ hasText: "旅拍" }).waitFor();
  await importGrid.locator('.virtual-gallery[data-mode="fit"]').waitFor();
  verify(await sizeControl.getAttribute("aria-valuetext") === "3 per row", "重载保留完整预览和每行 3 张");
  await framing(importGrid,"Landscape 3:2","Thumbnail framing");
  await sizeControl.press("ArrowLeft");
  await sizeControl.press("ArrowLeft");
  const enButton = (name) => page.getByRole("button", { name, exact: true });
  await enButton("Detailed plan").click();
  const paths = await page
    .locator("tbody tr td:nth-child(2)")
    .allTextContents();
  verify(
    paths.length === 2 &&
      paths.every((p) =>
        p
          .replaceAll(String.fromCharCode(92), "/")
          .includes("2025/06/2025-06-15/"),
      ) &&
      paths.some((p) => p.includes("RAW")) &&
      paths.some((p) => p.includes("JPG")),
    "英文重载后实际清单日期和分目录符合模板",
  );
  await page.keyboard.press("Escape");
  await assertTranslated(page.locator("#root"), "导入页");
  await capture("import-en");
  await page.getByRole("switch", { name: "Delete after import" }).click();
  await page.locator(".actionbar .primary").click();
  await page.getByRole("dialog", { name: "Confirm import" }).waitFor();
  await assertTranslated(page.getByRole("dialog"), "清理确认");
  await page.keyboard.press("Escape");
  const managePreset = async (name = "管理预设…") => {
    await page.locator(".profile-trigger").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await managePreset("Manage presets…");
  verify(!(await page.getByText("External photo editors", { exact: true }).count()), "预设设置单独显示归档选项");
  await format.waitFor();
  verify(
    (await format.innerText()).includes(examples[6]) &&
      (await preview.innerText()).includes("2026-06-08"),
    "设置读取欢迎页保存的模板",
  );
  await assertTranslated(page.getByRole("dialog"), "设置");
  verify(await page.locator(".settings-nav-links").evaluate(nav => {
    const [a,b] = [...nav.children].map(node => node.getBoundingClientRect());
    return a.bottom <= b.top && Math.abs(a.left-b.left) < 1;
  }), "设置左侧常驻纵向导航");
  await capture("settings-en");
  await format.press("ArrowDown");
  await options.first().waitFor();
  await assertTranslated(page.locator(".archive-format"), "目录下拉菜单");
  await page.keyboard.press("Escape");
  verify(
    (await format.isVisible()) &&
      !(await options.count()) &&
      !(await page.locator(".archive-format input").count()),
    "设置无格式输入框，Esc 只关闭下拉菜单",
  );
  await preset("{YYYY}/{MM}/{DD}");
  verify(
    (await preview.innerText())
      .replaceAll(String.fromCharCode(92), "/")
      .includes("2026/06/08/RAW"),
    "设置切换预设同步更新预览",
  );
  await enButton("General").click();
  await page.getByText("External photo editors", { exact: true }).waitFor();
  await assertTranslated(page.getByRole("dialog"), "通用设置");
  await language("zh-CN");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  verify(
    JSON.parse(readFileSync(settingsFile, "utf8")).profiles[0].template ===
      "{YYYY}/{MM}/{DD}",
    "编辑后的目录格式已写入设置",
  );

  verify(!(await onboarding.count()), "加载已保存的设置后不再显示引导");
  const legacy = JSON.parse(readFileSync(settingsFile, "utf8"));
  const oldRule = "Travel {YY}/{M}-{D}";
  legacy.profiles[0].template = oldRule;
  writeFileSync(settingsFile, JSON.stringify(legacy));
  await page.reload();
  await managePreset();
  await format.waitFor();
  verify(
    (await format.innerText()).includes("Travel 26 / 6-8") &&
      (await format.innerText()).includes("原有格式"),
    "旧版规则显示为实际日期示例",
  );
  await preset("{YYYY}-{MM}");
  await preset(oldRule);
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  verify(
    JSON.parse(readFileSync(settingsFile, "utf8")).profiles[0].template ===
      oldRule,
    "切换选项后可恢复原有格式并原样保存",
  );
  copyFileSync(join(work, "settings/fixture-profiles.json"), settingsFile);
  await page.reload();
  await page
    .locator(".profile-trigger")
    .filter({ hasText: "离线验收" })
    .waitFor();
  await managePreset();
  await page.waitForFunction(
    () => document.activeElement?.id === "archive-root",
  );
  verify(
    (await page.locator("#archive-root").inputValue()) ===
      join(work, "Library"),
    "管理预设菜单直达当前预设保存路径",
  );
  await page.keyboard.press("Escape");
  const sortBy = async (label, value) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.getByRole("menuitemradio", { name: value, exact: true }).click();
  };

  await page
    .getByRole("checkbox", { name: "选择 Card-A", exact: true })
    .waitFor();
  const importButton = page.locator(".actionbar button.primary");
  const card = (name) =>
    page.getByRole("checkbox", { name: `选择 Card-${name}`, exact: true });
  const checked = async (control) =>
    (await control.getAttribute("aria-checked")) === "true";
  const setChecked = async (control, value) => {
    if ((await checked(control)) !== value) await control.click();
    if ((await checked(control)) !== value)
      throw Error("ARIA selection did not update");
  };
  const chooseProfile = async (name) => {
    await page.getByRole("button", { name: "导入预设", exact: true }).click();
    await page
      .getByRole("menuitemradio", { name: new RegExp("^" + name) })
      .click();
  };
  const ready = async () => {
    await page.locator('button[aria-label="详细清单"]:enabled').waitFor();
  };
  const inspectPlan = async (rows = 2, target = "Library") => {
    await page.getByRole("button", { name: "详细清单", exact: true }).click();
    const dialog = page.getByRole("dialog");
    verify(
      (await dialog.locator("tbody tr").count()) === rows,
      `清单 ${rows} 项`,
    );
    for (const cell of await dialog
      .locator("tbody tr td:nth-child(2)")
      .allTextContents())
      verify(cell.includes(target), `清单目标属于 ${target}`);
    await dialog
      .getByRole("button", { name: "关闭", exact: true })
      .last()
      .click();
  };
  await ready(); // No manual scan button: startup selection must auto-plan.
  await inspectPlan();
  const note = page.getByLabel("拍摄备注", { exact: true });
  await note.fill("  西湖?约拍.* ");
  await ready();
  await inspectPlan(2, "2025-06-15 西湖约拍");
  await note.fill("");
  await ready();
  await inspectPlan(2, "Library");
  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  await page.locator('img[src^="data:image/jpeg"]').first().waitFor();
  verify(
    await page
      .locator('img[src^="data:image/jpeg"]')
      .first()
      .evaluate((img) => img.complete && img.naturalWidth > 0),
    "真实缩略图已解码",
  );

  // Preset switching, card switching, then rapid changes while an older plan
  // is in flight. The final UI must represent the final selection only.
  await chooseProfile("重叠验收");
  const notice = page
    .getByRole("alert")
    .filter({ hasText: "图库与来源卡不得重叠" });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await page.getByRole("button", { name: "刷新来源" }).click();
    await notice.waitFor();
    if (!attempt) {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await language("en");
      await page.keyboard.press("Escape");
      await page
        .getByRole("alert")
        .filter({ hasText: "The library and source folders must not overlap" })
        .waitFor();
      await enButton("Settings").click();
      await language("zh-CN");
      await page.keyboard.press("Escape");
      verify(await notice.isVisible(), "扫描失败提示双向切换语言并保留错误");
    }
    await notice.getByRole("button", { name: "关闭提示" }).click();
    await notice.waitFor({ state: "hidden" });
  }
  verify(await importButton.isDisabled(), "扫描错误可关闭，重试出错能再次提示");
  await chooseProfile("备用验收");
  await ready();
  await inspectPlan(2, "Alternate");
  await chooseProfile("离线验收");
  await ready();
  await setChecked(card("B"), false);
  await ready();
  await inspectPlan(1);
  await setChecked(card("B"), true);
  await ready();
  await chooseProfile("备用验收");
  await page.waitForFunction(
    () => document.querySelector(".actionbar .primary")?.disabled,
  );
  verify(await importButton.isDisabled(), "目标切换时立即禁用旧计划");
  await chooseProfile("离线验收");
  await setChecked(card("B"), false);
  await setChecked(card("B"), true);
  await ready();
  await inspectPlan();
  const date = page
    .getByRole("checkbox", { name: /^选择 \d{4}-\d{2}-\d{2}$/ })
    .first();
  await setChecked(date, false);
  verify(await importButton.isDisabled(), "取消所有日期禁止导入");
  verify(
    await page.getByText("未选择日期", { exact: true }).isVisible(),
    "取消所有日期后提供恢复入口",
  );
  await page.getByRole("button", { name: "全选日期" }).click();
  await setChecked(date, false);
  await setChecked(date, true);
  await ready();
  await inspectPlan();

  for (const theme of ["dark", "light"]) {
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await page.getByTitle("切换主题", { exact: true }).click();
    await page.waitForFunction(
      (t) => document.documentElement.dataset.theme === t,
      theme,
    );
    const palette = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const transitions = document.documentElement.getAnimations();
      await Promise.all(transitions.map(a => a.finished));
      return transitions.map(a => a.transitionProperty);
    });
    if (theme === "light") verify(palette.includes("--canvas") ||
      await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "切换主题平滑过渡主画布颜色");
    const dimensions = await page.evaluate(() => {
      const rect = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      return {
        top: rect(".topbar"),
        sidebar: rect(".sidebar"),
        toolbar: rect(".gallery-toolbar"),
        footer: rect(".actionbar"),
        viewport: { width: innerWidth, height: innerHeight },
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    evidence.layouts[theme] = dimensions;
    for (const [actual, expected] of [
      [dimensions.top.height, 48],
      [dimensions.sidebar.width, 260],
      [dimensions.toolbar.height, 40],
      [dimensions.footer.height, 56],
    ])
      verify(Math.abs(actual - expected) <= 1, `${theme} 布局 ${expected}px`);
    verify(
      !dimensions.overflow &&
        dimensions.footer.y + dimensions.footer.height <=
          dimensions.viewport.height + 1,
      `${theme} 无横向溢出且底栏可见`,
    );
    const cardHeight = await page
      .locator(".source-card")
      .first()
      .evaluate((e) => e.getBoundingClientRect().height);
    const ratio = await page
      .locator(".thumb")
      .first()
      .evaluate((e) => e.offsetWidth / e.offsetHeight);
    verify(
      cardHeight === 64 && Math.abs(ratio - 1.5) < 0.02,
      theme + " 卡片64px、3:2 横幅缩略图",
    );
    const master = page.getByRole("switch", {
      name: "导完删除源文件",
      exact: true,
    });
    const gap = await page
      .locator(".actionbar")
      .evaluate(
        (e) =>
          e.querySelector(".primary").getBoundingClientRect().left -
          e.querySelector("button.shrink-0").getBoundingClientRect().right,
      );
    verify(gap >= 10 && gap <= 30, theme + " 删源开关在导入按钮左侧留有间隔");
    await setChecked(master, true);
    verify(
      (await checked(page.getByRole("switch", { name: "清理 Card-A" }))) &&
        (await checked(page.getByRole("switch", { name: "清理 Card-B" }))),
      "首次开启总开关选中所有已选来源",
    );
    if (theme === "dark") {
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector(".actionbar"))
            .backgroundColor === "rgba(245, 158, 11, 0.12)",
      );
      verify(
        (await page
          .locator(".actionbar")
          .evaluate((e) => getComputedStyle(e).color)) === "rgb(251, 191, 36)",
        "暗色清理栏琥珀色",
      );
    }
    await setChecked(master, false);
    await page.locator(".actionbar").evaluate(async (bar) => {
      await new Promise(requestAnimationFrame);
      await Promise.all(
        bar.getAnimations().map((animation) => animation.finished),
      );
    });
    if (screenshot) {
      const extension = extname(screenshot);
      const base = extension
        ? screenshot.slice(0, -extension.length)
        : screenshot;
      const path = theme === "dark" ? screenshot : base + ".light.png";
      mkdirSync(dirname(resolve(path)), { recursive: true });
      await page.screenshot({ scale: "css", path });
      evidence.screenshots.push({
        theme,
        path: resolve(path),
        ...dimensions.viewport,
      });
    }
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  async function switchWorkspace(name) {
    await tab(name).click();
    await page.getByRole("tab",{name,exact:true,selected:true}).waitFor();
  }
  async function checkViewerTheme(win, scenario) {
    const colors = await win.locator(".viewer-toolbar").evaluate(async bar => ({
      title: await window.__TAURI_INTERNALS__.invoke("plugin:window|theme", {label: "viewer"}),
      scheme: getComputedStyle(bar).colorScheme,
      background: getComputedStyle(bar).backgroundColor,
    }));
    verify(colors.title === "dark" && colors.scheme === "dark" &&
      colors.background === "rgb(18, 18, 21)", scenario + " · 预览标题栏与工具栏均为深色");
  }
  async function openPhoto(label) {
    const opened = context.waitForEvent("page", { timeout: 12000 });
    await button(label).click();
    const win = await opened;
    win.setDefaultTimeout(12000);
    win.on("pageerror", (e) => errors.push(e.message));
    await win.locator("main img").first().waitFor();
    await checkViewerTheme(win, label);
    return win;
  }
  const closePhoto = async (win) => {
    const closed = win.waitForEvent("close", { timeout: 8000 });
    await win.keyboard.press("Escape");
    await closed;
    verify(
      !page.isClosed() && (await tab("导入").isVisible()),
      "关闭独立查看窗口后主窗口仍可用",
    );
  };
  const importTile = page.locator(".import-media").first();
  await importTile.hover();
  const verifyWidths = async (root, label, count) => {
    const cdp = await context.newCDPSession(page);
    const samples = [];
    try {
      for (const width of [780, 1600, 1000]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {width, height:640, deviceScaleFactor:1, mobile:false});
        await page.waitForFunction(w => innerWidth === w, width);
        await delay(160);
        const sample = await root.evaluate(el => {
          const grid = el.querySelector(".virtual-media-grid");
          const cell = grid.firstElementChild.getBoundingClientRect();
          const slider = el.querySelector("input[type=range]");
          return {
            width: innerWidth, columns:getComputedStyle(grid).gridTemplateColumns.split(" ").length,
            position: [slider.min,slider.max,slider.value].join("/"),
            size:cell.width, height:cell.height, ratio:el.querySelector(".virtual-gallery").dataset.mode === "landscape" ? 1.5 : 1,
            overflow:el.scrollWidth > el.clientWidth + 1,
          };
        });
        if (count === 9 && width === 780) {
          verify(await root.evaluate(el => {
            const check = el.querySelector(".media-selection-check").getBoundingClientRect();
            const lock = el.querySelector(".media-lock-action").getBoundingClientRect();
            return check.width >= 24 && lock.width >= 24 && check.right <= lock.left;
          }), "最窄窗口每行 9 张时勾选与保护热区分离");
        }
        samples.push(sample);
      }
    } finally {
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      await cdp.detach();
      await delay(180);
    }
    evidence.gridWidths ??= {};
    evidence.gridWidths[label] = samples;
    verify(samples.every(x => x.columns === count && x.position === samples[0].position &&
      !x.overflow && Math.abs(x.size - x.height * x.ratio) < 1) &&
      samples[0].size < samples[2].size && samples[2].size < samples[1].size,
      label + " 780/1600/1000px 切换窗口宽度，固定每行 " + count + " 张、滑条不漂移");
  };
  const switchFit = async (root, fit, label) => {
    const photo = root.locator(".thumb img").first();
    await photo.waitFor();
    const before = await photo.elementHandle();
    await before.evaluate(img => img.decode());
    const top = await root.locator(".virtual-gallery").evaluate(el => el.scrollTop);
    await framing(root,fit ? "完整预览" : "方格填充");
    await delay(260);
    verify(await before.evaluate((img, {fit,top}) => {
      const rect = img.getBoundingClientRect();
      return img.isConnected && img.complete && Math.abs(rect.width-rect.height)<1 &&
        getComputedStyle(img).objectFit === (fit ? "contain" : "cover") &&
        img.closest(".virtual-gallery").scrollTop === top;
    }, {fit,top}), label + "切换时保留图片节点与滚动位置");
  };
  await verifyWidths(importGrid,"导入",5);
  await sizeControl.press("Home");
  await verifyWidths(importGrid,"密集",9);
  for (let i=0;i<4;i++) await sizeControl.press("ArrowRight");
  await switchFit(importGrid,true,"导入完整预览");
  await switchFit(importGrid,false,"导入方格填充");
  const initialWidth = (await importTile.boundingBox()).width;
  await sizeControl.press("End");
  await page.waitForFunction(w => document.querySelector(".import-media").getBoundingClientRect().width > w,initialWidth);
  verify((await importTile.boundingBox()).width > initialWidth, "拖动图片大小即时放大照片");
  await sizeControl.press("ArrowLeft");
  await sizeControl.press("ArrowLeft");
  await importTile.hover();
  verify(await importTile.evaluate(tile => {
    const rect = tile.getBoundingClientRect();
    const label = tile.querySelector(".media-body > span").getBoundingClientRect();
    return Math.abs(rect.bottom - label.bottom) <= 9;
  }), "导入悬停文件名紧贴下边缘");
  const pickMedia = async (name) => {
    const check = page.getByRole("checkbox", { name, exact: true });
    await check.locator("..").hover();
    await check.click();
  };
  const importHeight = await page.locator(".import-gallery .gallery-toolbar").evaluate(el=>el.offsetHeight);
  verify(importHeight === 40 && !await button("多选").count(), "导入主工具栏 40px，无多选模式");
  const pickBox = importTile.locator(".media-selection-check");
  await pickBox.click();
  verify(await page.locator(".import-batch").isVisible(), "左上角勾选显示批量操作");
  verify(await pickBox.evaluate(el => getComputedStyle(el,"::before").width === "16px" && el.offsetWidth>=24), "勾选框视觉尺寸与点击区域分离");
  const batchSource = page.locator("[data-batch-removal]");
  await page.keyboard.press("Delete");
  await batchSource.getByText("选择要删除文件的卡，其他卡保持不变。").waitFor();
  verify(await button("确认删除").isDisabled() && !await batchSource.locator('[aria-pressed=true]').count(),
    "Delete 只打开确认，双卡默认不选卡");
  await batchSource.getByRole("button", {name:/Card-B/}).click();
  await button("确认删除 2 个文件").waitFor();
  await batchSource.getByRole("button", {name:/Card-A/}).click();
  await button("确认删除 1 个文件").waitFor();
  verify(!await batchSource.getByText(/DSC00001.ARW/).count(), "切换来源后仅列出指定卡文件");
  await capture("source-batch");
  await button("取消").click();
  const selectedViewer = await openPhoto("查看 DSC00001");
  for (const theme of ["dark", "light"]) {
    await page.getByTitle("切换主题", { exact: true }).click();
    await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
    await checkViewerTheme(selectedViewer, "主窗口切换 " + theme);
  }
  await selectedViewer.bringToFront();
  await selectedViewer.getByRole("button", {name:"照片信息",exact:true}).click();
  await selectedViewer.locator(".viewer-info").waitFor({state:"hidden"});
  await selectedViewer.getByRole("button", {name:"亮度直方图",exact:true}).click();
  await selectedViewer.getByLabel("预览亮度直方图").waitFor();
  await closePhoto(selectedViewer);
  verify(await pickBox.getAttribute("aria-checked")==="true", "查看大图不改变导入选择");
  await pickBox.click();
  verify(!await page.locator(".import-batch").count() && await importButton.isEnabled(), "取消最后一项回到日期导入");
  await importTile.hover();
  await pickBox.click();
  await inspectPlan(2);
  await page.locator(".import-batch").getByRole("button", {name:"反选"}).click();
  verify(await importButton.isDisabled(), "空选不允许扩大为整卡导入");
  await page.keyboard.press("Control+a");
  verify(await importButton.isEnabled(), "Ctrl+A 恢复选中");
  await page.keyboard.press("Escape");
  verify(!(await page.locator(".import-batch").count()), "Esc 退出导入多选");
  const lockAction = importTile.locator(".media-lock-action");
  await page.mouse.move(0, 0);
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".media-lock-action")).opacity ===
      "0",
  );
  // Let the native window settle after the plan dialog returns focus.
  for (const x of [42, 52, 62]) {
    await importTile.hover({position:{x,y:42}});
    await page.waitForTimeout(220);
    if (await lockAction.evaluate(el => getComputedStyle(el).opacity === "1")) break;
  }
  verify(await lockAction.evaluate(el => getComputedStyle(el).opacity === "1"), "悬停显示保护按钮");
  verify(
    (await lockAction.locator("svg.lucide-lock-open").count()) === 1,
    "未保护照片悬停显示开锁图标",
  );
  await importTile.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除照片…" }).click();
  const sourceDialog = page.locator("[data-photo-removal]");
  await sourceDialog
    .getByText("选择一个要删除的文件，其他文件保留。")
    .waitFor();
  verify(
    (await button("确认删除").isDisabled()) &&
      (await sourceDialog.innerText()).includes("Card-A") &&
      (await sourceDialog.innerText()).includes("Card-B"),
    "双卡来源逐份选择，默认不删除任何一份",
  );
  await sourceDialog
    .getByRole("button", { name: /Card-A.*DSC00001.JPG/ })
    .click();
  verify(await button("确认删除").isEnabled(), "明确选中一份才可确认");
  await capture("remove-source");
  await button("取消").click();
  await importTile.hover();
  await lockAction.click();
  await page
    .getByRole("button", { name: /^保护 .*Card-A DSC00001\.JPG$/ })
    .click();
  await page
    .getByRole("button", { name: /^取消保护 .*Card-A DSC00001\.JPG$/ })
    .waitFor();
  verify(
    (statSync(join(work, "Card-A/DCIM/100MSDCF/DSC00001.JPG")).mode & 0o200) ===
      0,
    "锁定模拟卡单个源文件并读回已保护标志",
  );
  verify(
    (await lockAction.locator("svg.lucide-lock").count()) === 1,
    "已保护照片显示闭锁",
  );
  const lockDialog = page.getByRole("dialog");
  verify(
    (await lockDialog.locator('[data-lock-state="readonly"]').innerText()) ===
      "已保护" &&
      (await lockDialog
        .getByRole("button", { name: /^取消保护 / })
        .innerText()) === "取消保护",
    "源文件状态与取消保护动作分列",
  );
  if (screenshot)
    await page.screenshot({
      scale: "css",
      path: join(dirname(screenshot), shotPrefix + "locks.png"),
    });
  await page
    .getByRole("button", { name: /^取消保护 .*Card-A DSC00001\.JPG$/ })
    .click();
  await page
    .getByRole("button", { name: /^保护 .*Card-A DSC00001\.JPG$/ })
    .waitFor();
  verify(
    (statSync(join(work, "Card-A/DCIM/100MSDCF/DSC00001.JPG")).mode & 0o200) !==
      0,
    "取消保护后源文件可写",
  );
  await button("完成").click();
  const cardWindow = await openPhoto("查看 DSC00001");
  const viewerToggle = name => cardWindow.getByRole("button", {name,exact:true});
  verify(await viewerToggle("照片信息").getAttribute("aria-pressed") === "false" &&
    !await cardWindow.locator(".viewer-info").count() &&
    await viewerToggle("亮度直方图").getAttribute("aria-pressed") === "true",
    "关闭并重开独立大图，保留隐藏信息栏与显示直方图");
  await viewerToggle("亮度直方图").click();
  await viewerToggle("照片信息").click();
  await cardWindow.locator(".viewer-info").waitFor();
  const viewer = page.getByRole("dialog");
  await cardWindow.locator("main img").click({ button: "right" });
  await cardWindow.getByRole("menuitem", { name: "复制文件" }).waitFor();
  verify(
    await cardWindow.getByRole("menuitem", { name: "删除照片…" }).isVisible(),
    "机内大图右键提供删除",
  );
  await cardWindow.getByRole("menuitem", { name: "删除照片…" }).click();
  await cardWindow
    .locator("[data-photo-removal]")
    .getByText("选择一个要删除的文件，其他文件保留。")
    .waitFor();
  await cardWindow.keyboard.press("Escape");
  await cardWindow.locator("[data-photo-removal]").waitFor({ state: "hidden" });
  verify(!cardWindow.isClosed(), "Esc 只关闭删除确认框");
  await cardWindow.locator("main img").click({ button: "right" });
  await cardWindow.getByRole("menuitem", { name: "复制文件" }).waitFor();
  await cardWindow.keyboard.press("Escape");
  verify(
    !cardWindow.isClosed() &&
      !(await cardWindow.locator(".photo-menu").count()),
    "独立大图有右键菜单，Esc 先关闭菜单",
  );
  await cardWindow.getByText("顺时针 90°", { exact: true }).waitFor();
  await button("设置").click();
  await language("en");
  await cardWindow.getByText("90° clockwise", { exact: true }).waitFor();
  await assertTranslated(cardWindow.locator("main"), "独立查看器");
  if (screenshot)
    await cardWindow.screenshot({
      scale: "css",
      path: join(dirname(screenshot), shotPrefix + "viewer-en.png"),
    });
  await language("zh-CN");
  await page.keyboard.press("Escape");
  await cardWindow.getByText("顺时针 90°", { exact: true }).waitFor();
  const portrait = async (img) =>
    img.evaluate((e) => e.naturalWidth === 96 && e.naturalHeight === 160);
  verify(
    (await portrait(cardWindow.locator("main img"))) &&
      (await portrait(page.locator(".thumb img").first())),
    "EXIF 6 同时校正大图与缩略图",
  );
  const photo = cardWindow.locator("main img");
  const canvas = cardWindow.locator(".viewer-canvas");
  await photo.click();
  await cardWindow.getByRole("button",{name:"适应窗口",exact:true}).waitFor();
  await photo.click();
  await cardWindow.getByRole("button",{name:"放大",exact:true}).waitFor();
  verify(true,"单击放大，再单击还原");
  await photo.click();
  const bounds = await canvas.boundingBox();
  const x0=bounds.x+bounds.width/2, y0=bounds.y+bounds.height/2;
  const center = cardWindow.locator(".viewer-canvas-center");
  const beforeDrag=await center.evaluate(el=>el.style.top);
  await cardWindow.mouse.move(x0,y0);
  await cardWindow.mouse.down();
  await cardWindow.locator('.viewer-canvas[data-dragging="true"]').waitFor();
  await cardWindow.mouse.move(x0,y0+48,{steps:5});
  await cardWindow.mouse.up();
  verify(beforeDrag!==await center.evaluate(el=>el.style.top) && await canvas.getAttribute("data-dragging")==="false", "按住拖动移动大图，松开不缩小");
  verify(await cardWindow.locator(".viewer-toolbar button").last().getAttribute("aria-label")==="并排比较", "比较入口独立在最右侧");
  verify(
    await cardWindow.getByRole("button", { name: "适应窗口" }).isVisible(),
    "导入页可打开大图并缩放",
  );
  async function checkPixelGrid(win, panes) {
    const frame = win.locator(".viewer-canvas").first();
    const wheel = deltaY => frame.evaluate((canvas, deltaY) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new WheelEvent("wheel", {
        clientX: rect.x + rect.width/2, clientY: rect.y + rect.height/2,
        deltaY, cancelable:true,
      }));
    }, deltaY);
    for (let i=0; i<7 && await win.locator(".viewer-pixel-grid").count() < panes; i++) {
      await wheel(-400);
      await delay(70);
    }
    await win.locator(".viewer-pixel-grid").nth(panes-1).waitFor();
    verify(await win.locator(".viewer-canvas").evaluateAll(frames => frames.every(el => {
      const img=el.querySelector("img"), grid=el.querySelector(".viewer-pixel-grid");
      const style=getComputedStyle(grid);
      const step=parseFloat(style.backgroundSize);
      return img.src.startsWith("blob:") && getComputedStyle(img).imageRendering === "pixelated" &&
        style.pointerEvents === "none" && style.backgroundImage.includes("linear-gradient") &&
        Math.abs(step*devicePixelRatio - Math.round(step*devicePixelRatio)) < .01 &&
        step*devicePixelRatio >= 11.99 &&
        Math.abs(step - parseFloat(img.style.width)/img.naturalWidth)<.02;
    })), panes+" 画面最大倍率读取原尺寸、整数物理像素对齐网格");
    if (screenshot && panes===1)
      await win.screenshot({scale:"css",path:join(dirname(screenshot),shotPrefix+"pixels.png")});
    await wheel(45);
    await win.locator(".viewer-pixel-grid").first().waitFor({state:"detached"});
    verify(await win.locator(".viewer-canvas img").evaluateAll(images =>
      images.every(img => getComputedStyle(img).imageRendering === "auto")),
      panes+" 画面稍微缩小就隐藏网格并恢复正常采样");
    await win.getByRole("button",{name:"适应窗口",exact:true}).click();
  }
  await checkPixelGrid(cardWindow,1);
  await closePhoto(cardWindow);
  const delCard = (id) =>
    viewer.getByRole("checkbox", {
      name: new RegExp("清理 .*Card-" + id + "$"),
    });
  const deleteLast = button("清理上次已导文件");
  for (let round = 0; round < 4; round++) {
    await ready();
    const master = page.getByRole("switch", {
      name: "导完删除源文件",
      exact: true,
    });
    if (round > 0) {
      verify(
        (await importButton.innerText()) === "均已导入" &&
          (await importButton.isDisabled()),
        "已有文件全部跳过时禁用导入",
      );
    }
    if (round === 1) {
      const extra = join(work, "DSC00002.JPG");
      const bytes = (statSync(extra).size / 1024).toFixed(1) + " KB";
      renameSync(extra, join(work, "Card-B/DCIM/100MSDCF/DSC00002.JPG"));
      renameSync(
        join(work, "DSC00001.ARW"),
        join(work, "Card-A/DCIM/100MSDCF/DSC00001.ARW"),
      );
      await page.getByRole("button", { name: "刷新来源" }).click();
      const stats = page.locator(".toolbar-stats");
      await stats.getByText("1 新文件", { exact: true }).waitFor();
      verify(
        (await stats.getByText(bytes, { exact: true }).isVisible()) &&
          (await stats.getByText("2 已存在", { exact: true }).isVisible()) &&
          (await importButton.innerText()) === `导入 1 个文件 (${bytes})`,
        "混合计划导入数量和体积仅含新增文件，与顶部统计一致",
      );
      await setChecked(master, true);
      verify(
        (await importButton.innerText()) === `导入并清理 1 个文件 (${bytes})`,
        "开启清理后仍只显示新增文件数量和体积",
      );
      await importButton.click();
      await button("确认导入并清理").waitFor();
      await viewer.getByText("待删除文件 · 1", { exact: true }).waitFor();
      await viewer.getByRole("checkbox").click();
      verify(
        (await button("确认导入并清理").isVisible()) &&
          (await viewer
            .getByText("待删除文件 · 4", { exact: true })
            .isVisible()),
        "简短确认按钮和独立清理计数",
      );
      await button("返回").click();
      await setChecked(master, false);
    }
    await inspectPlan(round === 0 || round === 3 ? 2 : 3);
    if (round === 2) {
      await switchFit(importGrid,true,"导入切页前");
      const commonX = async root => root.locator(".library-view-options").evaluate(el => el.getBoundingClientRect().x);
      const importX = await commonX(importGrid);
      verify((await button("详细清单").boundingBox()).x < importX, "清单位于公共控件左侧");
      const originalThumb = await page
        .locator(".thumb img")
        .first()
        .elementHandle();
      await switchWorkspace("查看");
      await button("查看 DSC00002.JPG").waitFor();
      const library = page.getByRole("region", { name: "归档照片" });
      verify(Math.abs(await commonX(library) - importX) < 1 &&
        await library.locator(".virtual-gallery").getAttribute("data-mode") === "fit",
        "切换工作区后公共控件水平对齐，比例相同");
      await switchFit(library,false,"查看沿用导入页的完整预览设置");
      verify(
        (await library.locator(".media").count()) === 2,
        "图库默认合并同名 RAW 和 JPG",
      );
      await button("合并 RAW+JPG").click();
      verify(
        (await library.locator(".media").count()) === 3,
        "查看页列出图库中的三个照片文件",
      );
      const year = page.locator('.library-year-row[data-year="2025"]');
      verify(
        (await year.getAttribute("aria-expanded")) === "true" &&
          (await year.innerText()).includes("3"),
        "自动展开最新年份并按文件计数",
      );
      await year.click();
      verify(
        (await page.locator(".library-folder-row").count()) === 0,
        "按年折叠目录",
      );
      await year.click();
      await page.locator(".library-folder-row").first().click();
      verify(
        !(await page
          .getByRole("button", { name: "标签筛选", exact: true })
          .count()),
        "空标签筛选已隐藏",
      );
      const contextCard = button("查看 DSC00002.JPG");
      await contextCard.click({ button: "right" });
      const menu = page.locator(".photo-menu");
      await menu.getByRole("menuitem", { name: "复制文件" }).waitFor();
      verify(
        (await menu.getByRole("menuitem").count()) === 6 &&
          (await menu
            .getByRole("menuitem", { name: "移入回收站…" })
            .isVisible()),
        "图库右键含直接回收、定位、复制、默认应用、外部编辑与保护",
      );
      verify(
        (await menu.locator("svg.lucide-lock-open").count()) === 1,
        "图库未保护菜单显示打开的锁",
      );
      await capture("menu");
      await menu.getByRole("menuitem", { name: "移入回收站…" }).click();
      await sourceDialog
        .getByText("可以从 Windows 回收站还原这些文件。")
        .waitFor();
      verify(
        (await sourceDialog.innerText()).includes("DSC00002.JPG") &&
          (await button("移入回收站").isEnabled()),
        "未标废片也可预检回收，并核对文件名",
      );
      await capture("remove-library");
      await button("取消").click();
      await contextCard.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "保护", exact: true }).click();
      await library.getByLabel("已保护", { exact: true }).waitFor();
      await contextCard.click({ button: "right" });
      verify(
        (await menu.locator("svg.lucide-lock").count()) === 1,
        "图库保护后菜单显示闭锁",
      );
      await menu.getByRole("menuitem", { name: "移入回收站…" }).click();
      await sourceDialog.getByRole("alert").waitFor();
      verify(
        await button("移入回收站").isDisabled(),
        "保护中的图库照片禁止直接回收",
      );
      await button("取消").click();
      await contextCard.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "取消保护" }).click();
      await library
        .getByLabel("已保护", { exact: true })
        .waitFor({ state: "hidden" });
      verify(true, "图库右键保护和取消保护同步");
      const search = page.getByRole("searchbox", { name: "搜索文件名" });
      await search.fill("00002");
      verify(
        (await library.locator(".media").count()) === 1,
        "按目录和文件名筛选图库",
      );
      await search.fill("");
      await library.locator(".thumb img").nth(2).waitFor();
      if (screenshot)
        await page.screenshot({
          scale: "css",
          path: join(dirname(screenshot), shotPrefix + "library.png"),
        });
      const win = await openPhoto("查看 DSC00001.ARW");
      const tool = (name) => win.getByRole("button", { name, exact: true });
      await win.getByRole("img", { name: "DSC00001.ARW" }).waitFor();
      await tool("100% 原片").click();
      await win.locator('main img[src^="blob:"]').waitFor();
      await win
        .locator(".viewer-source-size")
        .filter({ hasText: /ARW 内嵌预览.*96 × 160/ })
        .waitFor();
      verify(true, "无法用系统解码的模拟 ARW 回退到内嵌 JPEG，标明来源和尺寸");
      await tool("适应窗口").click();
      const zoomReuse = async format => {
        const img = win.locator("main img").first();
        const element = await img.elementHandle();
        const source = await img.getAttribute("src");
        verify(source.startsWith("blob:") &&
          await win.locator(".viewer-stage-label").count() === 1 &&
          !(await win.locator(".viewer-stage-label").innerText()).includes("×"),
          format + " 适应窗口仍保留原图，底部只有一条简洁信息");
        await win.evaluate(() => {
          window.__changes = [];
          const img = document.querySelector("main img");
          const observer = new MutationObserver(records => {
            for (const record of records) window.__changes.push(record.attributeName);
          });
          observer.observe(img,{attributes:true,attributeFilter:["src"]});
        });
        for (let cycle=0;cycle<3;cycle++) {
          await tool("100% 原片").click();
          await win.locator('.viewer-original[aria-pressed="true"]').waitFor();
          await tool("适应窗口").click();
        }
        for (let cycle=0;cycle<3;cycle++) {
          const wheel = deltaY => win.locator(".viewer-canvas").evaluate((frame,deltaY) => {
            const rect = frame.getBoundingClientRect();
            frame.dispatchEvent(new WheelEvent("wheel",{deltaY, cancelable:true,
              clientX:rect.left + rect.width/2,clientY:rect.top + rect.height/2}));
          },deltaY);
          await wheel(-400);
          await wheel(-400);
          await win.locator(".viewer-pixel-grid").waitFor();
          for (let i=0;i<4 && await tool("适应窗口").count();i++) await wheel(400);
          await tool("放大").waitFor();
        }
        verify(await element.evaluate((img,src) => img.isConnected && img.complete &&
          img.getAttribute("src") === src && window.__changes.length === 0,source),
          format + " 连续三次 1:1 与三次滚轮放到顶再缩回不换节点、不换原片地址");
      };
      await zoomReuse("ARW");
      const checkSlide = async (direction, name) => {
        await win.getByRole("img",{name,exact:true}).waitFor();
        const slide = await win.evaluate(async () => {
          if (matchMedia("(prefers-reduced-motion: reduce)").matches) return { reduced:true };
          for (let i=0;i<24;i++) {
            await new Promise(requestAnimationFrame);
            const animations = document.getAnimations();
            const incoming = animations.find(a=>a.animationName==="slide-in");
            const outgoing = animations.find(a=>a.animationName==="slide-away");
            if (!incoming || !outgoing) continue;
            const {slide,pane} = document.documentElement.dataset;
            const start = incoming.effect.getKeyframes()[0].transform;
            const end = outgoing.effect.getKeyframes().at(-1).transform;
            await incoming.finished;
            return {slide,pane,start,end};
          }
          return {};
        });
        evidence.slides ??= [];
        evidence.slides.push(slide);
        verify(slide.reduced || slide.slide===direction && slide.pane==="left" &&
          slide.start.includes(direction==="next" ? "(100%" : "(-100%") &&
          slide.end.includes(direction==="next" ? "(-100%" : "(100%"),
          "切图前后画面同步滑动 " + direction);
      };
      const tagInput = win.getByLabel("标签", { exact: true });
      await tagInput.fill("临时标记");
      await tool("下一张").click();
      await checkSlide("next","DSC00001.JPG");
      await tool("上一张").click();
      await checkSlide("previous","DSC00001.ARW");
      await win.waitForFunction(
        () =>
          document.querySelector('[aria-label="标签"]')?.value === "临时标记",
      );
      verify(
        (await tagInput.inputValue()) === "临时标记",
        "翻图前自动保存标签",
      );
      await win.locator("main").click({ position: { x: 2, y: 2 } });
      await win.keyboard.press("ArrowRight");
      await win.getByRole("img", { name: "DSC00001.JPG" }).waitFor();
      await tool("下一张").click();
      await win.getByRole("img", { name: "DSC00002.JPG" }).waitFor();
      await tool("100% 原片").click();
      await win.locator('main img[src^="blob:"]').waitFor();
      await win
        .locator("main .viewer-stage-label")
        .getByText(/100%/)
        .or(win.locator("main .viewer-stage-label").filter({ hasText: /100%/ }))
        .first()
        .waitFor();
      verify(
        await win.locator("main img").evaluate((e) => e.naturalWidth > 0),
        "二进制原尺寸 JPEG 显示",
      );
      await tool("适应窗口").click();
      await zoomReuse("JPEG");
      await tool("亮度直方图").click();
      await win.getByLabel("预览亮度直方图").waitFor();
      await win.keyboard.press("f");
      await library.getByLabel("收藏", { exact: true }).waitFor();
      await win.keyboard.press("x");
      await library.getByLabel("废片", { exact: true }).waitFor();
      verify(
        (await library.locator(".media").count()) === 3,
        "F/X 修改标记，文件仍在",
      );
      await win.keyboard.press("x");
      await tool("向右旋转").click();
      await win.waitForFunction(
        () =>
          document.querySelector("main img").style.transform ===
          "rotate(90deg)",
      );
      await tool("4 星").click();
      await library.getByLabel("4 星", { exact: true }).waitFor();
      await win.getByLabel("标签", { exact: true }).fill("精选");
      await tagInput.press("Enter");
      await library.getByText("精选", { exact: true }).waitFor();
      await tool("保护").click();
      await tool("取消保护").waitFor();
      verify(
        (await win.locator('[data-lock-state="readonly"]').innerText()) ===
          "已保护" && (await tool("取消保护").innerText()) === "取消保护",
        "图库当前已保护状态和下一步动作分开",
      );
      verify(
        await library.getByLabel("已保护", { exact: true }).isVisible(),
        "图库锁状态跨窗口同步",
      );
      await tool("取消保护").click();
      await tool("保护").waitFor();
      if (screenshot)
        await win.screenshot({
          scale: "css",
          path: join(dirname(screenshot), shotPrefix + "viewer.png"),
        });
      await win.locator("main").click({ position: { x: 2, y: 2 } });
      await closePhoto(win);
      const cacheFolder = join(work, "settings/thumbnail-cache/thumbnails-v1");
      const fingerprints = () =>
        readdirSync(cacheFolder)
          .filter((name) => name.endsWith(".bin"))
          .sort()
          .map((name) => [name, statSync(join(cacheFolder, name)).mtimeMs]);
      const cached = fingerprints();
      const previous = await library
        .locator(".thumb img")
        .first()
        .elementHandle();
      await button("刷新图库").click();
      await page.waitForFunction(
        (old) =>
          !old.isConnected ||
          (old.complete &&
            !document.querySelector('[aria-label="正在刷新图库"]')),
        previous,
      );
      await library.locator(".thumb img").nth(2).waitFor();
      verify(
        cached.length >= 3 &&
          JSON.stringify(cached) === JSON.stringify(fingerprints()),
        "刷新图库重新加载三张缩略图，磁盘缓存文件和修改时间均未变化",
      );
      await library.getByText("精选", { exact: true }).waitFor();
      await search.fill("精选");
      verify(
        (await library.locator(".media").count()) === 1,
        "刷新后可用标签搜索",
      );
      await search.fill("");
      await button("星级筛选").click();
      await page.getByRole("menuitemradio", { name: "4 星及以上" }).click();
      verify(
        (await library.locator(".media").count()) === 1 &&
          (await library
            .locator(".thumb img")
            .first()
            .evaluate((img) => img.style.transform === "rotate(90deg)")),
        "图库持久保存旋转和星级，筛选结果正确",
      );
      verify(
        await library.isVisible(),
        "图库大图支持 ARW 内嵌预览、方向键与按钮切换",
      );
      await search.fill("精选");
      await button("列表视图").click();
      await switchWorkspace("导入");
      await switchWorkspace("查看");
      verify(await page.getByRole("tablist").count() === 1 &&
        await tab("查看").evaluate(el => document.activeElement === el),
        "连续切换工作区使用同一组页签并保留键盘焦点");
      verify(
        (await search.inputValue()) === "精选" &&
          (await button("星级筛选").innerText()).includes("4") &&
          (await library.locator(".media-grid.list .media").count()) === 1,
        "切页保留搜索、星级和列表模式",
      );
      await button("网格视图").click();
      await search.fill("");
      await button("星级筛选").click();
      await page.getByRole("menuitemradio", { name: "全部星级" }).click();
      verify(await library.locator(".library-toolbar").evaluate(el=>el.offsetHeight)===importHeight && !await button("多选").count(), "两页主工具栏同高，无多选模式");
      verify(await library.locator(".library-filterbar").evaluate(bar => {
        const search = bar.querySelector(".library-search").getBoundingClientRect();
        const filter = bar.querySelector(".library-filter-icon").getBoundingClientRect();
        return filter.width > 0 && filter.right < search.left && Math.abs(search.right - bar.getBoundingClientRect().right) < 2;
      }), "筛选保留图标，搜索靠右");
      await pickMedia("选择 DSC00001.ARW");
      const pickedWindow = await openPhoto("查看 DSC00001.JPG");
      await closePhoto(pickedWindow);
      verify(await library.locator(".is-selected").count()===1, "勾选 RAW 后点击 JPG 仍打开大图");
      await pickMedia("取消选择 DSC00001.ARW");
      verify(!await library.locator(".library-batch").count() && !await library.locator(".is-selected").count(), "图库取消最后一项收起批量栏");
      await pickMedia("选择 DSC00001.ARW");
      verify(!(await library.locator(".library-batch .library-hdr-action").count()), "单选 RAW 隐藏 HDR 操作");
      await pickMedia("选择 DSC00001.JPG");
      await button("删除所选").click();
      await viewer.getByText("将把 2 个文件移入 Windows 回收站。").waitFor();
      verify(await button("移入回收站").isEnabled(), "两张普通照片未标废片即可按所选回收");
      await button("取消").click();
      await button("批量星级").click();
      await page.getByRole("menuitem", { name: "3 星", exact: true }).click();
      await library.getByLabel("3 星", { exact: true }).nth(1).waitFor();
      await button("编辑标签").click();
      await page.getByLabel("批量标签", { exact: true }).fill("双格式");
      await button("应用标签").click();
      await library
        .locator(".photo-tag")
        .filter({ hasText: "双格式" })
        .nth(1)
        .waitFor();
      await button("批量标记").click();
      await page.getByRole("menuitem", { name: "收藏", exact: true }).click();
      await library.locator(".library-favorite").nth(1).waitFor();
      verify(
        (await library.locator(".is-selected").count()) === 2,
        "两张照片批量评分、标签、收藏",
      );
      verify(
        await page
          .locator(".library-toolbar")
          .evaluate(
            (e) => e.offsetHeight <= 40 && e.scrollWidth <= e.clientWidth + 1,
          ),
        "有标签多选时顶部只占一行",
      );
      await capture("floating");
      await page.keyboard.press("Delete");
      await viewer.getByText("含受保护或收藏文件，已保留 2 个文件。").waitFor();
      verify(await button("移入回收站").isDisabled(), "图库 Delete 自动跳过收藏项");
      await page.keyboard.press("Escape");
      verify(await library.locator(".is-selected").count() === 2, "取消批量回收保留勾选");

      verify(
        await page
          .locator(".library-batch")
          .evaluate((el) => el.getBoundingClientRect().top > innerHeight / 2),
        "批量操作悬浮在画廊底部",
      );
      const compared = await openPhoto("对比两张");
      await compared.locator(".viewer-comparison img").waitFor();
      const panels = compared.locator(".viewer-compare-stage");
      verify(!(await compared.locator(".viewer-info").count()) &&
        await panels.evaluateAll(items => items.length === 2 && Math.abs(items[0].clientWidth-items[1].clientWidth) < 2) &&
        (await panels.locator(".viewer-compare-footer").count()) === 2, "比较时左右等宽且各自带操作栏");
      const rateSide = (index,n) => panels.nth(index).getByRole("button", { name: n+" 星", exact: true });
      await rateSide(1,4).click();
      verify(await rateSide(1,4).getAttribute("aria-pressed") === "true" &&
        await rateSide(0,3).getAttribute("aria-pressed") === "true" &&
        await panels.nth(1).evaluate(el => el.classList.contains("viewer-compare-active")), "比较右侧可独立打星并获得焦点");
      await compared.keyboard.press("3");
      await compared.locator(".viewer-comparison [aria-label='3 星'][aria-pressed=true]").waitFor();
      await rateSide(0,5).click();
      verify(await rateSide(0,5).getAttribute("aria-pressed")==="true" &&
        await rateSide(1,3).getAttribute("aria-pressed")==="true","比较左侧可以独立修改且右侧键盘评分可恢复");
      await rateSide(0,3).click();
      const labels = compared.locator(".viewer-stage > .viewer-stage-label[title]");
      await compared.waitForFunction(() => [...document.querySelectorAll(".viewer-stage > .viewer-stage-label[title]")].filter(l => l.textContent.includes("%")).length === 2);
      const names = await labels.allTextContents();
      await compared.getByRole("button",{name:"放大",exact:true}).click();
      await compared.waitForFunction(before => [...document.querySelectorAll(".viewer-stage-label[title]")]
        .every((e,i) => e.textContent !== before[i]), names);
      await compared.getByRole("button",{name:"适应窗口",exact:true}).click();
      verify(true,"比较两侧缩放与适应窗口联动");
      verify(names.some(n => n.includes("DSC00001.JPG")) && names.some(n => n.includes("DSC00001.ARW")), "比较视图两侧都显示文件名和比例");
      verify(
        (await compared.locator(".viewer-stage img").count()) === 2,
        "并排查看两张选片",
      );
      if (screenshot)
        await compared.screenshot({
          scale: "css",
          path: join(dirname(screenshot), shotPrefix + "compare.png"),
        });
      await checkPixelGrid(compared,2);
      await closePhoto(compared);
      await button("取消选择").click();
      await button("标记筛选").click();
      await page
        .getByRole("menuitemradio", { name: "收藏", exact: true })
        .click();
      verify((await library.locator(".media").count()) === 2, "收藏筛选");
      await button("标记筛选").click();
      await page
        .getByRole("menuitemradio", { name: "全部标记", exact: true })
        .click();
      const reopened = await openPhoto("查看 DSC00001.JPG");
      await reopened.getByLabel("标签", { exact: true }).waitFor();
      await button("刷新图库").click();
      await page.waitForFunction(
        () => !document.querySelector('[aria-label="正在刷新图库"]'),
      );
      await reopened.getByLabel("标签", { exact: true }).fill("刷新后保存");
      await reopened.locator("main").click({ position: { x: 3, y: 3 } });
      await closePhoto(reopened);
      await library
        .locator(".photo-tag")
        .filter({ hasText: "刷新后保存" })
        .waitFor();
      verify(true, "独立窗口在主图库刷新后仍能保存");
      await switchWorkspace("导入");
      verify(
        await originalThumb.evaluate((img) => img.isConnected && img.complete),
        "切换查看页后保留导入页缩略图",
      );
      await deleteLast.click();
      await setChecked(delCard("B"), true);
      await viewer.locator("summary").first().click();
      const list = await viewer.innerText();
      if (screenshot)
        await page.screenshot({
          scale: "css",
          path: join(dirname(screenshot), shotPrefix + "delete.png"),
        });
      verify(
        list.includes("DSC00002.JPG") &&
          !list.includes("DSC00001") &&
          !list.includes("Card-A"),
        "补删只列出刚写入的一张，不包含此前跳过的照片",
      );
      await button("确认删除 1 个文件").click();
    } else if (round === 3) {
      await button("清理已导文件").click();
      verify(
        await button("确认删除 0 个文件").isDisabled(),
        "新补删不默认勾选卡槽",
      );
      await button("取消").click();
      await setChecked(master, true);
      const cleanA = page.getByRole("switch", {
        name: "清理 Card-A",
        exact: true,
      });
      const cleanB = page.getByRole("switch", {
        name: "清理 Card-B",
        exact: true,
      });
      verify(
        !(await checked(cleanA)) && (await checked(cleanB)),
        "上一轮只清理 B 后，再开总开关也不会回选 A",
      );
      await setChecked(cleanB, false);
      await setChecked(master, false);
      await setChecked(master, true);
      verify(!(await checked(cleanB)), "关闭再开启清理仍保留明确排除的备份卡");
      await setChecked(cleanA, false);
      verify(
        (await importButton.isDisabled()) &&
          (await importButton.innerText()) === "均已导入",
        "保留所有卡时禁用仅清理操作",
      );
      await setChecked(cleanA, true);
      verify(
        (await importButton.isEnabled()) &&
          (await importButton.innerText()) === "清理已导文件",
        "补删按钮明确只删除源副本",
      );
      verify(
        (await checked(cleanA)) && !(await checked(cleanB)),
        "手动保留B，仅清理A",
      );
    }
    if (round !== 2) await importButton.click();
    if (round === 3) {
      await page.getByRole("dialog").waitFor();
      const confirmation = page.getByRole("dialog");
      verify(
        (await confirmation.innerText()).includes("1 个已保护") &&
          !(await confirmation.innerText()).includes("Card-B"),
        "确认清理仅包含卡A的一个副本",
      );
      await button("确认删除 1 个文件").click();
    } else if (round < 2) {
      verify(
        (await page.getByRole("button", { name: "确认并开始" }).count()) === 0,
        `第${round + 1}轮关闭删除直接导入`,
      );
    }
    await page.getByRole("heading", { name: "已完成", exact: true }).waitFor();
    if (round === 0)
      verify(
        (await viewer.getByText("查看本次导入").isVisible()) &&
          !(await viewer.getByText("查看图库").count()),
        "导入结果只保留本次导入入口",
      );
    const report = page
      .getByRole("dialog")
      .locator("details")
      .filter({
        has: page.locator(":scope > summary", { hasText: "查看明细" }),
      });
    verify((await report.getAttribute("open")) === null, "结果明细默认折叠");
    await report.locator(":scope > summary").click();
    const section = report.locator("details").filter({
      has: page.locator("summary", { hasText: round >= 2 ? "已清理" : "写入" }),
    });
    await section.locator("summary").click();
    verify(
      (await section.innerText()).includes(
        round === 1 || round === 2 ? "DSC00002" : "DSC00001",
      ),
      "结果弹窗可直接查看本轮文件路径",
    );
    verify(
      (await viewer.innerText()).includes("已保护") === (round === 3),
      "只在实际跳过已保护文件时提示",
    );
    if (round === 3) {
      await button("管理受保护文件").click();
      await page
        .getByRole("button", { name: /^取消保护 .*Card-A DSC00001\.ARW$/ })
        .click();
      await page
        .getByRole("button", { name: /^保护 .*Card-A DSC00001\.ARW$/ })
        .waitFor();
      verify(
        existsSync(join(work, "Card-A/DCIM/100MSDCF/DSC00001.ARW")),
        "结果页取消保护已保护文件后未自动删除",
      );
      await button("仅删除刚取消保护的 1 个文件").click();
      verify(
        (await viewer.innerText()).includes("DSC00001.ARW") &&
          !(await viewer.innerText()).includes("Card-B"),
        "精确补删清单没有备份卡",
      );
      await button("确认删除 1 个文件").click();
      await page
        .getByRole("heading", { name: "已完成", exact: true })
        .waitFor();
      verify(
        !existsSync(join(work, "Card-A/DCIM/100MSDCF/DSC00001.ARW")) &&
          existsSync(join(work, "Card-B/DCIM/100MSDCF/DSC00001.ARW")),
        "取消保护后单独确认，仅删除指定卡上的 ARW",
      );
      await button("完成").click();
      await button("清理已导文件").click();
      verify(
        !(await checked(delCard("B"))) &&
          (await button("确认删除 0 个文件").isDisabled()),
        "补删后重新打开不误选 B 卡",
      );
      await button("取消").click();
    } else if (round === 0) {
      await viewer.getByRole("button", { name: "清理上次已导文件" }).click();
      await setChecked(delCard("A"), true);
      await setChecked(delCard("B"), false);
      verify(
        await button("确认删除 1 个文件").isEnabled(),
        "结果页可直接选择补删卡并取消",
      );
      await button("取消").click();
      await deleteLast.click();
      verify(
        !(await checked(delCard("B"))) && (await checked(delCard("A"))),
        "取消后保留补删的卡槽选择",
      );
      await button("取消").click();
    } else {
      await button("完成").click();
    }
    verify(
      (await button("详细清单").isEnabled()) &&
        (await page.getByLabel("正在扫描").count()) === 0,
      "返回即有可用清单，无需再次全卡扫描",
    );
  }
  await page.getByTitle("导入历史", { exact: true }).click();
  await page.getByRole("dialog").locator(".history-row").nth(4).waitFor();
  verify(
    (await page.getByRole("dialog").locator(".history-row").count()) === 5,
    "历史显示五轮真实结果",
  );
  await capture("history");
  const histSearch = page.getByLabel("搜索导入记录");
  await histSearch.fill("DSC00002");
  verify(
    (await page.locator(".history-row").count()) === 2,
    "按文件名找到写入和清理记录",
  );
  await histSearch.fill("");
  await button("仅看新导入").click();
  verify(
    (await page.locator(".history-row").count()) === 2,
    "仅列实际写入媒体的两批",
  );
  await button("仅看新导入").click();
  for (const row of await page
    .getByRole("dialog")
    .locator(".history-row")
    .all()) {
    await row.locator(":scope > summary").click();
    for (const summary of await row.locator("details > summary").all())
      await summary.click();
    verify(
      /DSC0000[12]/.test(await row.innerText()),
      "历史展开可检查真实文件路径",
    );
  }
  const batchButtons = page.locator(".batch-row");
  const key = await page
    .locator(".history-row")
    .last()
    .getAttribute("data-run");
  await button("查看本批").last().click();
  await page.locator(".library-card").first().waitFor();
  verify(
    (await batchButtons.count()) === 2 &&
      !(await button("查看 DSC00002.JPG").count()),
    "历史跳至同拍摄日的第一批，排除后来写入文件和纯清理记录",
  );
  verify(
    await page
      .locator(".library-toolbar")
      .evaluate(
        (e) => e.offsetHeight <= 40 && e.scrollWidth <= e.clientWidth + 1,
      ),
    "按批次查看时顶部只占一行",
  );
  await capture("photo-batch");
  await button("设置").click();
  await language("en");
  await page.keyboard.press("Escape");
  await button("Import history").click();
  await page.locator(".history-row summary").first().click();
  await page.locator(".history-row[open]").waitFor();
  await assertTranslated(page.getByRole("dialog"), "导入历史");
  await capture("history-en");
  await page.keyboard.press("Escape");
  await assertTranslated(page.locator(".library"), "图库");
  verify(
    await page
      .locator(".library-toolbar")
      .evaluate(
        (e) => e.offsetHeight <= 40 && e.scrollWidth <= e.clientWidth + 1,
      ),
    "英文图库工具栏不溢出",
  );
  await button("Settings").click();
  await language("zh-CN");
  await page.keyboard.press("Escape");
  for (const section of await page.locator(".library-section-toggle").all()) {
    await section.click();
    verify(await section.getAttribute("aria-expanded") === "false", "左栏可折叠");
    await section.click();
  }
  verify(!await button("查看记录").count() && await button("导入历史").isVisible(), "批次不重复显示历史入口");
  await sortBy("导入批次排序", "时间升序");
  verify(
    (await batchButtons.first().getAttribute("aria-pressed")) === "true",
    "批次按时间排序保留选中项",
  );
  await batchButtons.nth(1).click();
  await button("查看 DSC00002.JPG").waitFor();
  verify(
    (await page.locator(".library-card").count()) === 1,
    "第二批仅包含新写入的一个文件",
  );
  await sortBy("导入批次排序", "文件数最多");
  await chooseProfile("备用验收");
  await button("导入历史").click();
  await button("查看本批").first().click();
  await button("返回当前图库").waitFor();
  await button("查看 DSC00002.JPG").waitFor();
  verify(
    JSON.parse(readFileSync(settingsFile, "utf8")).active === "alternate",
    "跨预设查看历史不会改动实际导入目标",
  );
  await button("返回当前图库").click();
  await chooseProfile("大量照片");
  const archive = page.getByRole("region", { name: "归档照片" });
  await archive
    .locator(".toolbar-stats")
    .getByText("3000 项", { exact: true })
    .waitFor();
  await sortBy("文件夹排序", "名称升序");
  const folderRows = page.locator(".library .date-option[title]");
  verify(
    (await folderRows.first().getAttribute("title")) === "set-00",
    "按文件夹名称升序",
  );
  await sortBy("文件夹排序", "名称降序");
  verify(
    (await folderRows.first().getAttribute("title")) === "set-29",
    "按文件夹名称降序",
  );
  const scroll = archive.locator(".gallery-content");
  await scroll.locator(".thumb img").first().waitFor();
  const gridRange = archive.locator("input[type=range]");
  const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const observeMotion = async (id, label) => {
    const sample = await scroll.evaluate(async (el, id) => {
      const animations = () => el.getAnimations({subtree:true}).filter(a => a.id === id);
      let list = animations();
      const entrance = id === "folder-enter";
      if (entrance && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const deadline = performance.now() + 1500;
        while (list.length < 5 && performance.now() < deadline) {
          await new Promise(requestAnimationFrame);
          list = animations();
        }
      }
      if (!list.length) return null;
      const animation = list[0];
      await animation.ready;
      const frames = new Set();
      const target = animation.effect.target;
      let previous = 1.045;
      let centered = true;
      let inward = true;
      const photosReady = !entrance || list.every(a => {
        const img = a.effect.target.querySelector(".thumb img");
        return img?.complete && img.naturalWidth > 0;
      });
      while (animation.playState === "running" && frames.size < 90) {
        const transform = getComputedStyle(target).transform;
        frames.add(transform);
        if (entrance) {
          const m = new DOMMatrixReadOnly(transform === "none" ? undefined : transform);
          centered &&= m.e === 0 && m.f === 0 && m.b === 0 && m.c === 0 && m.a === m.d;
          inward &&= m.a <= previous + 0.00001 && m.a >= 1;
          previous = m.a;
        }
        await new Promise(requestAnimationFrame);
      }
      const delays = list.map(a=>a.effect.getTiming().delay);
      const keyframes = animation.effect.getKeyframes();
      const depth = entrance ? {
        centered, inward, photosReady,
        from:keyframes[0].transform, to:keyframes.at(-1).transform,
        opacity:keyframes.map(k=>Number(k.opacity)),
      } : undefined;
      return { nodes:list.length, frames:frames.size, delays, duration:animation.effect.getTiming().duration, depth };
    },id);
    evidence.movement ??= {};
    evidence.movement[label] = sample;
    verify(reduced ? !sample : sample?.frames > 1, label + "有连续中间帧或遵循减少动画");
  };
  await folderRows.nth(1).click();
  await observeMotion("folder-enter","文件夹逐张内收");
  const allFiles = page.locator(".library .sidebar").getByRole("button",{name:/全部文件/});
  await allFiles.click();
  await observeMotion("folder-enter","全部文件逐张内收");
  await folderRows.nth(1).click();
  await observeMotion("folder-enter","缓存命中时逐张内收");
  for (const label of ["文件夹逐张内收","全部文件逐张内收","缓存命中时逐张内收"]) {
    const wave = evidence.movement[label];
    verify(reduced || (wave.duration === 340 && wave.nodes < 100 &&
      Math.min(...wave.delays) >= 0 && Math.max(...wave.delays) <= 300),
      label + " 340ms 缓出，仅在可见区错峰至多 300ms");
    verify(reduced || (wave.depth.centered && wave.depth.inward && wave.depth.photosReady &&
      wave.depth.from === "scale(1.045)" && wave.depth.to === "scale(1)" &&
      wave.depth.opacity.join() === "0,1"), label + " 图片就绪后从中心等比内收并淡入，无位移或回弹");
    if (label === "缓存命中时逐张内收") {
      verify(reduced || (new Set(wave.delays.slice(0,5)).size === 5 &&
        Math.max(...wave.delays) >= 180), "已缓存照片首行五个起点，保留错峰");
    }
  }
  await allFiles.click();
  if (screenshot && !reduced) {
    await delay(180);
    await capture("stagger");
  }
  await delay(810);
  await gridRange.press("ArrowLeft");
  await observeMotion("grid-reflow","滑条平滑重排");
  await button("列表视图").click();
  await observeMotion("grid-reflow","网格转列表");
  await button("网格视图").click();
  await observeMotion("grid-reflow","列表转网格");
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight * .57; });
  await delay(150);
  const identity = await scroll.evaluate(el => {
    const {top,bottom} = el.getBoundingClientRect();
    return [...el.querySelectorAll(".media-open")].find(b => {
      const r = b.getBoundingClientRect();
      return r.top > top + 40 && r.bottom < bottom;
    }).getAttribute("aria-label");
  });
  for (const key of ["Home","End","Home","ArrowRight","ArrowRight"]) await gridRange.press(key);
  await delay(260);
  verify(await scroll.evaluate((el, label) => {
    const {top,bottom} = el.getBoundingClientRect();
    return !el.classList.contains("reflowing") &&
      [...el.querySelectorAll(".media-open")].some(b => {
        const r = b.getBoundingClientRect();
        return b.getAttribute("aria-label") === label && r.bottom > top && r.top < bottom;
      });
  },identity), "深滚动连续调节列数后原照片仍在可见区");
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await delay(120);
  const columnsAt = async key => {
    await gridRange.press(key);
    await page.waitForTimeout(90);
    return scroll.locator(".virtual-media-grid").first().evaluate(grid => {
      const cells = [...grid.children].map(item => item.getBoundingClientRect());
      const first = cells.filter(rect => rect.top === cells[0].top);
      return Math.abs(first.at(-1).right - grid.getBoundingClientRect().right) < 1 ? first.length : -1;
    });
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gridRange.press("End");
  verify(await scroll.evaluate(el =>
    !el.getAnimations({subtree:true}).some(a => a.id === "grid-reflow" || a.id === "grid-enter")),
    "系统开启减少动效时直接更新网格");
  await page.emulateMedia({ reducedMotion: null });
  const small = await columnsAt("Home"), large = await columnsAt("End");
  verify(small === 9 && large === 3,"图库缩放改变整行列数且首行右边缘铺满");
  await verifyWidths(archive,"图库",3);
  await gridRange.press("ArrowLeft");
  await gridRange.press("ArrowLeft");
  await scroll.evaluate(el => { el.scrollTop = 1300; });
  await delay(250);
  await switchFit(archive,true,"图库完整预览");
  const motion = await archive.evaluate(async el => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return { reduced: true };
    const choose = async (label) => {
      el.querySelector('[aria-label="缩略图比例"]').click();
      await frame();
      const item = [...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.textContent === label);
      item.click();
      await frame();
    };
    const img = el.querySelector(".thumb img");
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await choose("方格填充");
    const animation = img.getAnimations().find(a => a.id === "grid-fit");
    if (!animation) return { animated: false };
    await animation.ready;
    const samples = [];
    while (animation.playState === "running" && samples.length < 80) {
      samples.push(Number(getComputedStyle(img).scale));
      await frame();
    }
    await choose("完整预览");
    await Promise.all(img.getAnimations().map(a => a.finished));
    return { animated: samples.some(scale => scale > 1 && scale < 1.66),
      frames: samples.length, final: getComputedStyle(img).objectFit };
  });
  evidence.motion = motion;
  verify(motion.reduced || (motion.animated && motion.final === "contain"),
    "预览切换具有中间缩放帧，尊重系统减少动画设置");
  await capture("grid-fit");
  verify(await scroll.evaluate(el => {
    const images = [...el.querySelectorAll(".thumb img")].filter(img => img.naturalWidth);
    return images.some(img => img.naturalWidth > img.naturalHeight) &&
      images.some(img => img.naturalWidth < img.naturalHeight) &&
      images.every(img => getComputedStyle(img).objectFit === "contain");
  }), "3000 张混排图库，横竖照片均完整显示");
  await switchFit(archive,false,"图库方格填充");
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await delay(200);
  await framing(archive, "横幅 3:2");
  await delay(240);
  await scroll.locator(".media").first().hover();
  await page.waitForTimeout(260);
  await capture("grid");
  const gridGaps = await scroll.locator(".virtual-media-grid").first().evaluate(grid => {
    const boxes = [...grid.children].map(el => el.getBoundingClientRect());
    const next = boxes.find(el => el.top > boxes[0].bottom);
    return [boxes[1].left - boxes[0].right, next.top - boxes[0].bottom];
  });
  verify(gridGaps.every(gap => Math.abs(gap - 4) < .1), "真实布局测量网格横纵间距均为 4px");
  for (const view of ["网格视图", "列表视图"]) {
    await archive.getByRole("button", { name: view }).click();
    const sample = await scroll.evaluate(async (el) => {
      const frame = () =>
        new Promise((resolve) => requestAnimationFrame(resolve));
      let peak = 0;
      const intervals = [];
      for (let i = 0; i < 32; i++) {
        const start = performance.now();
        el.scrollTop = ((el.scrollHeight - el.clientHeight) * i) / 31;
        await frame();
        await frame();
        intervals.push(Math.round(performance.now() - start));
        peak = Math.max(peak, el.querySelectorAll(".media").length);
      }
      return {
        peak,
        steps: intervals.length,
        medianTwoFramesMs: intervals.sort((a, b) => a - b)[16],
      };
    });
    await scroll
      .locator('.media [aria-label="查看 IMG_0099.JPG"]')
      .last()
      .waitFor();
    await scroll
      .locator('.media [aria-label="查看 IMG_0099.JPG"] img')
      .last()
      .waitFor();
    verify(
      await scroll.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const last = Array.from(el.querySelectorAll(".media"))
          .at(-1)
          ?.getBoundingClientRect();
        return (
          last &&
          last.bottom <= box.bottom + 2 &&
          last.bottom > box.top &&
          el.scrollHeight - el.scrollTop - el.clientHeight < 3
        );
      }),
      view + "末张缩略图可见且未裁切",
    );
    evidence[view] = sample;
    verify(
      sample.peak > 0 && sample.peak < 150,
      "3000 文件" + view + "滚动到末尾，挂载峰值 " + sample.peak,
    );
  }
  const atEnd = await scroll.evaluate((e) => e.scrollTop);
  await switchWorkspace("导入");
  await switchWorkspace("查看");
  await page.waitForFunction(
    (top) =>
      Math.abs(
        document.querySelector('[aria-label="归档照片"] .gallery-content')
          .scrollTop - top,
      ) < 4,
    atEnd,
  );
  verify(atEnd > 10000, "3000 项滚动位置在切页后恢复");
  await chooseProfile("离线验收");
  await button("查看 DSC00002.JPG").waitFor();
  await switchWorkspace("导入");
  for (const [folder, name] of [
    ["PRIVATE/M4ROOT/CLIP", "C1001.MP4"],
    ["PRIVATE/AVCHD/BDMV/STREAM", "00002.MTS"],
    ["DCIM/100MSDCF", "DSC90003.MOV"],
    ["MP_ROOT/100ANV01", "MAH90004.MP4"],
  ]) {
    const dir = join(work, "Card-A", folder);
    mkdirSync(dir, { recursive: true });
    if (name === "C1001.MP4") {
      // Keep the camera clip intact but move the terminal moov box beyond two
      // transport chunks. An implementation serving just the first chunk fails.
      const clip = readFileSync(resolve("tests/fixtures/sunset.mp4"));
      const moov = clip.indexOf("moov") - 4;
      const free = Buffer.alloc(9 * 1024 * 1024);
      free.writeUInt32BE(free.length);
      free.write("free", 4);
      verify(moov > 0 && clip.indexOf("mdat") < moov, "视频样本末尾索引可用于跨块测试");
      writeFileSync(join(dir,name), Buffer.concat([clip.subarray(0,moov), free, clip.subarray(moov)]));
    } else if (name === "MAH90004.MP4")
      copyFileSync(resolve("tests/fixtures/sunset.mp4"), join(dir, name));
    else writeFileSync(join(dir, name), "video-fixture-" + name);
  }
  await button("刷新来源").click();
  await page.locator(".toolbar-stats").getByText("4 视频").waitFor();
  await sortBy("拍摄日期排序", "日期升序");
  verify(
    (
      await page.locator(".sidebar:visible .date-option").first().innerText()
    ).includes("2025-"),
    "日期升序先显示较早拍摄日期",
  );
  await sortBy("拍摄日期排序", "容量最大");
  verify(
    !(
      await page.locator(".sidebar:visible .date-option").first().innerText()
    ).includes("2025-"),
    "容量排序不影响实际导入",
  );
  await note.fill("  夜景?练习.  ");
  await ready();
  await setChecked(
    page.getByRole("checkbox", { name: "选择 2025-06-15", exact: true }),
    false,
  );
  await inspectPlan(4, " 夜景练习");
  const hasFrame = async (loc) => {
    const img = loc.locator('.thumb[data-video="true"] img').first();
    await img.waitFor();
    return img.evaluate(async (e) => {
      await e.decode();
      return e.naturalWidth === 320 && e.naturalHeight === 180;
    });
  };
  verify(
    await hasFrame(page.locator(".import-media").filter({ hasText: "C1001" })),
    "导入页解码 H.264 视频帧",
  );
  if (screenshot)
    await page.screenshot({
      scale: "css",
      path: join(dirname(screenshot), shotPrefix + "card-video.png"),
    });
  const checkPlayer = async (target, label) => {
    await target.click({button:"right"});
    await page.getByRole("menuitem",{name:"用其他程序打开…",exact:true}).waitFor();
    verify(await page.getByRole("menuitem",{name:"用默认程序打开",exact:true}).isVisible(),label+" 视频可选默认程序或 Windows 打开方式");
    await page.keyboard.press("Escape");
    await page.getByRole("menu",{name:"文件操作"}).waitFor({state:"hidden"});
    await target.click();
    const media = page.locator(".video-player-dialog video");
    await media.waitFor();
    await page.waitForFunction(() => document.querySelector(".video-player-dialog video")?.videoWidth > 0);
    const ok = await media.evaluate(async video => {
      video.pause();
      const done = new Promise(resolve => video.addEventListener("seeked", resolve, {once:true}));
      video.currentTime = video.duration * 0.45;
      await Promise.race([done, new Promise(resolve => setTimeout(resolve, 3000))]);
      const stage = video.parentElement.getBoundingClientRect();
      const rect = video.getBoundingClientRect();
      return video.controls && video.currentTime > 0 && !video.seeking && !video.error &&
        rect.bottom <= stage.bottom + 1 && rect.top >= stage.top - 1;
    });
    verify(ok, label+"内置视频解码与跳转");
    await media.hover();
    await page.waitForTimeout(240);
    await capture("player-"+label);
    await page.keyboard.press("Escape");
    await media.waitFor({state:"hidden"});
  };
  await checkPlayer(page.locator(".import-media").filter({hasText:"C1001"}).locator(".media-open"), "import");
  await importButton.click();
  await viewer.getByText(/视频 · 写入 4 个/).waitFor();
  verify(
    (await note.inputValue()) === "" &&
      readdirSync(join(work, "Library"), { recursive: true }).some(
        (x) => x.includes(" 夜景练习") && x.endsWith("C1001.MP4"),
      ),
    "备注用于实际导入，成功后自动清空",
  );
  verify(
    (await viewer.innerText()).includes("写入 4 个"),
    "四种视频路径均导入，结果列出视频",
  );
  await button("查看本次导入").click();
  await button("播放 C1001.MP4").waitFor();
  verify(
    (await hasFrame(button("播放 C1001.MP4"))) &&
      (await hasFrame(button("播放 MAH90004.MP4"))),
    "图库显示两张真实 MP4 帧缩略图",
  );
  verify(
    (await button("播放 00002.MTS").locator(".thumb svg").count()) === 1,
    "无法解码的样本沿用视频图标",
  );
  await checkPlayer(button("播放 C1001.MP4"), "library");
  await button("播放 00002.MTS").click();
  await page.locator(".video-player-dialog [role=alert]").waitFor();
  verify(await button("使用系统播放器打开").isVisible(),"不支持的视频可手动选择系统播放器");
  await page.keyboard.press("Escape");
  await archive.locator(".media").nth(3).waitFor();
  verify(
    (await archive.locator(".media").count()) === 4,
    "最近导入仅列出新视频",
  );
  if (screenshot)
    await page.screenshot({
      scale: "css",
      path: join(dirname(screenshot), shotPrefix + "videos.png"),
    });
  await button("格式筛选").click();
  await page.getByRole("menuitemradio", { name: "视频", exact: true }).click();
  verify((await archive.locator(".media").count()) === 4, "视频格式筛选");
  await button("设置").click();
  await viewer.getByText(/缩略图缓存/).waitFor();
  await viewer
    .locator("button:enabled")
    .filter({ hasText: "清空缓存" })
    .click();
  await page.waitForFunction(() =>
    document
      .querySelector('[role="dialog"]')
      ?.innerText.includes("0 B / 256 MB"),
  );
  verify(true, "可查看与清空磁盘缩略图缓存");
  await button("取消").click();
  await button("刷新图库").click();
  await button("播放 C1001.MP4").waitFor();
  // Simulate removal of the original preset in this temporary test configuration.
  const originalSettings = readFileSync(settingsFile, "utf8");
  const altered = JSON.parse(originalSettings);
  altered.active = "alternate";
  altered.profiles = altered.profiles.filter((p) => p.id !== "fixture");
  writeFileSync(settingsFile, JSON.stringify(altered));
  try {
    await page.reload();
    await page
      .locator(".profile-trigger")
      .filter({ hasText: "备用验收" })
      .waitFor();
    await button("导入历史").click();
    await button("重新关联").first().click();
    await page.getByRole("dialog", { name: "重新关联历史目录" }).waitFor();
    verify(
      (await page.locator("#archive-root").inputValue()) ===
        join(work, "Library"),
      "旧目录已移出预设时先确认原路径",
    );
    await button("保存设置").click();
    await button("播放 C1001.MP4").waitFor();
    const reloaded = JSON.parse(readFileSync(settingsFile, "utf8"));
    verify(
      (await batchButtons.count()) === 3 &&
        reloaded.active === "alternate" &&
        reloaded.profiles.length === 4,
      "重新关联恢复三批记录且保留导入预设",
    );
    await button("导入批次排序").click();
    verify(
      (await page
        .getByRole("menuitemradio", { name: "文件数最多", exact: true })
        .getAttribute("aria-checked")) === "true",
      "重新加载后保留批次排序",
    );
    await page.keyboard.press("Escape");
    const folder = join(work, "Library");
    const newClip = readdirSync(folder, { recursive: true }).find((x) =>
      x.endsWith("C1001.MP4"),
    );
    const clip = join(folder, newClip);
    renameSync(clip, clip + ".moved");
    try {
      await button("刷新图库").click();
      await button("播放 C1001.MP4").waitFor({state:"detached"});
      await button("播放 MAH90004.MP4").waitFor();
      verify(!await page.getByText(/个文件未找到|原位置找不到本批文件/).count() && !await button("查看记录").count(), "移走文件后图库静默更新");
      verify(
        !(await button("播放 C1001.MP4").count()),
        "批次只展示现有文件，不混入别批影像",
      );
    } finally {
      renameSync(clip + ".moved", clip);
    }
  } finally {
    writeFileSync(settingsFile, originalSettings);
  }
  // Isolate export and recycle previews from the six verified import records.
  const trialRoot = join(work, "Proofs");
  const shoot = join(trialRoot, "2026", "2026-06-08");
  mkdirSync(shoot, { recursive: true });
  mkdirSync(join(trialRoot, "2024-01-01"), { recursive: true });
  const originalBytes = readFileSync(
    join(work, "Card-B/DCIM/100MSDCF/DSC00001.JPG"),
  );
  writeFileSync(join(shoot, "PAIR.JPG"), originalBytes);
  writeFileSync(
    join(shoot, "PAIR.ARW"),
    Buffer.concat([Buffer.from("fixture"), originalBytes]),
  );
  writeFileSync(join(trialRoot, "2024-01-01", "older.JPG"), originalBytes);
  const trial = JSON.parse(originalSettings);
  trial.profiles.find((p) => p.id === trial.active).root = trialRoot;
  writeFileSync(settingsFile, JSON.stringify(trial));
  try {
    await page.reload();
    await switchWorkspace("查看");
    await button("查看 PAIR.JPG").waitFor();
    verify(
      (await page
        .locator('[data-year="2024"]')
        .getAttribute("aria-expanded")) === "false" &&
        (await page
          .locator('[data-year="2026"]')
          .getAttribute("aria-expanded")) === "true",
      "多个年代仅最新年份默认展开",
    );
    await pickMedia("选择 PAIR");
    const mark = async (name) => {
      await button("批量标记").click();
      await page.getByRole("menuitem", { name, exact: true }).click();
      await archive.getByLabel(name, { exact: true }).first().waitFor();
    };
    await mark("收藏");
    await button("取消选择").click();
    const flagFilter = async (name) => {
      await button("标记筛选").click();
      await page.getByRole("menuitemradio", { name, exact: true }).click();
    };
    await flagFilter("收藏");
    await button("导出小图").click();
    const quality = viewer.getByRole("spinbutton", { name: "JPG 质量" });
    const slide = viewer.getByRole("slider", { name: "JPG 质量" });
    verify(
      (await quality.inputValue()) === "85" &&
        (await slide.getAttribute("min")) === "50" &&
        (await slide.getAttribute("max")) === "100",
      "JPG 默认 85%，范围 50–100%",
    );
    const estimate = viewer.locator(
      '[data-testid="export-estimate"][data-bytes]',
    );
    const estimatedBytes = async () =>
      Number(await estimate.getAttribute("data-bytes"));
    const firstSize = await estimatedBytes();
    verify(
      firstSize > 0 && !existsSync(join(shoot, "Export")),
      "预估不创建导出文件夹",
    );
    const estimates = [];
    await viewer.evaluate(async dialog => {
      await Promise.all(dialog.getAnimations().map(animation => animation.finished));
    });
    const track = await slide.boundingBox();
    for (const stop of [70, 80, 85, 92]) {
      await page.mouse.click(
        track.x + 8 + ((track.width - 16) * (stop + 1 - 50)) / 50,
        track.y + track.height / 2,
      );
      verify(
        (await quality.inputValue()) === String(stop),
        "拖动质量吸附 " + stop,
      );
      estimates.push(await estimatedBytes());
    }
    verify(
      estimates[0] < estimates[3] && estimates[2] === firstSize,
      "拖动时预估体积跟随质量变化",
    );
    await slide.press("ArrowLeft");
    verify((await quality.inputValue()) === "91", "键盘微调不被吸附卡住");
    for (const [input, expected] of [
      ["1", "50"],
      ["105", "100"],
      ["87", "87"],
    ]) {
      await quality.fill(input);
      await quality.press("Enter");
      verify(
        (await slide.inputValue()) === expected &&
          (await quality.inputValue()) === expected,
        "输入质量 " + input + " 同步至 " + expected,
      );
    }
    await viewer.getByRole("button", { name: "1920 像素" }).click();
    verify(!(await checked(viewer.getByRole("switch"))), "小图默认保留 EXIF");
    await quality.fill("85");
    await quality.press("Enter");
    const expectedSize = await estimatedBytes();
    await capture("export");
    await button("开始导出").click();
    await page.locator(".app-toast").getByText("已导出 1 张照片。").waitFor();
    verify(!await viewer.count(), "导出成功自动关闭并显示提示");
    const out = join(shoot, "Export", "PAIR.jpg");
    const exported = readFileSync(out);
    verify(
      exported.readUInt16BE(0) === 0xffd8 &&
        exported.includes(Buffer.from("Exif")) &&
        exported.length === expectedSize &&
        (await button("打开文件夹").isEnabled()),
      "收藏 RAW+JPG 导出一张，保留 EXIF，小图实测与预估字节一致",
    );
    await page.locator(".app-toast button[aria-label=关闭提示]").click();
    await button("导出小图").click();
    await viewer.evaluate(async dialog => {
      await Promise.all(dialog.getAnimations().map(animation => animation.finished));
    });
    await viewer.getByRole("button", { name: "1920 像素" }).click();
    await viewer.getByRole("switch").click();
    verify(await checked(viewer.getByRole("switch")), "导出对比使用相同尺寸并已开启清除 EXIF");
    const strippedSize = await estimatedBytes();
    verify(strippedSize < expectedSize, "清除 EXIF 后预估相应减小");
    await button("开始导出").click();
    await page.locator(".app-toast").getByText("已导出 1 张照片。").waitFor();
    verify(!await viewer.count(), "导出成功自动关闭并显示提示");
    const stripped = readFileSync(join(shoot, "Export", "PAIR (2).jpg"));
    verify(
      stripped.length === strippedSize &&
        !stripped.includes(Buffer.from("Exif")) &&
        readFileSync(out).equals(exported),
      "手动清除 EXIF，不覆盖旧图",
    );
    await page.locator(".app-toast button[aria-label=关闭提示]").click();
    await flagFilter("全部标记");
    await pickMedia("选择 PAIR");
    await mark("废片");
    await button("查看 PAIR.JPG").click({button: "right"});
    await page.getByRole("menuitem", {name:"删除所选…"}).click();
    await viewer.getByText("将把 2 个文件移入 Windows 回收站。").waitFor();
    verify(await viewer.getByText("已合并的 RAW+JPG 会成对移入回收站。").isVisible(), "右键所选合并照片回收前核对实际文件数");
    await button("取消").click();
    await button("取消选择").click();
    await flagFilter("废片");
    await button("清理废片").click();
    await viewer.getByText("将把 2 个文件移入 Windows 回收站。").waitFor();
    verify(
      await button("移入回收站").isEnabled(),
      "成组废片预检与确认数为两个文件",
    );
    await capture("recycle");
    await button("取消").click();
    await button("查看 PAIR.JPG").click({ button: "right" });
    await page.getByRole("menuitem", { name: "保护", exact: true }).click();
    await archive.getByLabel("已保护", { exact: true }).waitFor();
    await button("清理废片").click();
    await viewer.getByText("已保护，跳过 2 个文件。").waitFor();
    verify(
      (await button("移入回收站").isDisabled()) &&
        readFileSync(join(shoot, "PAIR.JPG")).equals(originalBytes) &&
        existsSync(join(shoot, "PAIR.ARW")),
      "有保护的配对不可清理，取消操作保留原件",
    );
    await button("取消").click();
    await button("查看 PAIR.JPG").click({ button: "right" });
    await page.getByRole("menuitem", { name: "取消保护" }).click();
    await archive
      .getByLabel("已保护", { exact: true })
      .waitFor({ state: "hidden" });
    await pickMedia("选择 PAIR");
    await button("批量标记").click();
    await page.getByRole("menuitem", { name:"未标记", exact:true }).click();
    await archive.locator(".library-batch").waitFor({state:"hidden"});
    verify(!await archive.evaluate(el => el.classList.contains("is-selecting")), "移出当前筛选后自动清空不可见勾选");
  } finally {
    writeFileSync(settingsFile, originalSettings);
  }
  // One additional synthetic source file, never a real card or Windows trash.
  const sample = join(work, "Card-A", "DCIM", "100MSDCF", "RIGHT999.JPG");
  writeFileSync(sample, originalBytes);
  await page.reload();
  await switchWorkspace("导入");
  await button("查看 RIGHT999").click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除照片…" }).click();
  await sourceDialog.getByText(/RIGHT999.JPG/).waitFor();
  await button("确认删除").click();
  await sourceDialog.waitFor({ state: "hidden" });
  await button("查看 RIGHT999").waitFor({ state: "hidden" });
  const recovery = join(work, "settings", "Removed Photos");
  const recoveredFile = readdirSync(recovery)
    .map((d) => join(recovery, d, "RIGHT999.JPG"))
    .find((p) => existsSync(p));
  verify(
    !existsSync(sample) &&
      recoveredFile &&
      readFileSync(recoveredFile).equals(originalBytes),
    "临时来源删除后可从恢复文件夹找回，逐字节一致",
  );
  await page.getByText("已删除，可在设置中打开恢复文件夹。").waitFor();
  await page.locator(".app-toast").getByRole("button", {name:"撤销"}).click();
  await page.locator(".app-toast").getByText("已恢复 1 个文件").waitFor();
  await button("查看 RIGHT999").waitFor();
  verify(readFileSync(sample).equals(originalBytes), "单张删除撤销后原路径内容及缩略图恢复");
  renameSync(sample, join(work, "single-undo-result.JPG"));
  await button("设置").click();
  verify(await button("打开恢复文件夹").isVisible(), "设置页可回到恢复文件夹");
  await page.keyboard.press("Escape");
  const tempPair = ["BATCH001.JPG", "BATCH002.JPG"].map(name => join(work,"Card-A","DCIM","100MSDCF",name));
  const contents = tempPair.map((_, i) => Buffer.concat([originalBytes, Buffer.from("remove only fixture " + i)]));
  tempPair.forEach((path,i) => writeFileSync(path,contents[i]));
  await page.reload();
  await switchWorkspace("导入");
  for (const name of ["BATCH001","BATCH002"]) await pickMedia("选择 " + name);
  await button("删除所选").click();
  await button("确认删除 2 个文件").click();
  await batchSource.waitFor({state:"hidden"});
  await button("查看 BATCH002").waitFor({state:"hidden"});
  verify(tempPair.every((path, i) => !existsSync(path) && readdirSync(recovery).some(dir => {
    const saved = join(recovery, dir, "BATCH00" + (i+1) + ".JPG");
    return existsSync(saved) && readFileSync(saved).equals(contents[i]);
  })), "临时来源两张照片删除并逐字节读回恢复文件");
  verify(!await page.locator(".import-batch").count() &&
    readFileSync(join(work,"Card-B/DCIM/100MSDCF/DSC00001.JPG")).equals(originalBytes),
    "批量删除后收起浮条，未选备份卡内容未变");
  const undoButton = page.locator(".app-toast").getByRole("button", {name:"撤销"});
  await undoButton.click();
  await page.locator(".app-toast").getByText("已恢复 2 个文件").waitFor();
  await button("查看 BATCH002").waitFor();
  verify(tempPair.every((path,i) => readFileSync(path).equals(contents[i])), "两张一起撤销，原路径逐字节一致");
  for (const name of ["BATCH001","BATCH002"]) await pickMedia("选择 " + name);
  await button("删除所选").click();
  await button("确认删除 2 个文件").click();
  await undoButton.waitFor();
  const replacement = Buffer.from("new file created while undo was offered");
  writeFileSync(tempPair[0],replacement,{flag:"wx"});
  await undoButton.click();
  await page.locator(".app-toast").getByText(/未覆盖/).waitFor();
  verify(readFileSync(tempPair[0]).equals(replacement) && readFileSync(tempPair[1]).equals(contents[1]),
    "撤销不覆盖同名新文件，其余文件正常恢复");
  tempPair.forEach((path,i) => renameSync(path,join(work,"undo-"+i+".JPG")));
  if (errors.length) throw Error(errors.join("\n"));
  evidence.success = true;
} catch (e) {
  evidence.failure = String(e);
  if (page && !page.isClosed()) await page.screenshot({path:resolve(".build/failure110.png")}).catch(()=>{});
  console.error(e.stack);
  if (browser) {
    for (const other of browser.contexts()[0].pages()) {
      if (other !== page && !other.isClosed()) await other.keyboard.press("Escape").catch(() => {});
    }
  }
  if (page)
    console.error(
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-2400),
    );
  throw e;
} finally {
  writeFileSync(
    join(work, "desktop-result.json"),
    JSON.stringify(evidence, null, 2),
  );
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
}

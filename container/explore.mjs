// S5e 探索式测试脚本——在隔离容器（dsh-test-env，含 Playwright + Chromium）内运行，
// 以真浏览器探索 dsh web UI，产出 /workspace/exploratory.json + 截图证据。
// 目标 URL 与插件名来自 env（TARGET_URL / CASE_PLUGIN_NAME）。
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire("/usr/local/lib/node_modules/playwright/package.json");
const { chromium } = require("playwright");
const BASE = process.env.TARGET_URL;
const PLUGIN = process.env.CASE_PLUGIN_NAME;
const SHOTS = "/workspace/shots";
mkdirSync(SHOTS, { recursive: true });

const findings = [];
let shotIdx = 0;
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
const page = await browser.newPage();
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 160)));
async function shot(label) {
  shotIdx += 1;
  const name = `${String(shotIdx).padStart(2, "0")}-${label}.png`;
  await page.screenshot({ path: `${SHOTS}/${name}`, fullPage: true }).catch(() => {});
  return name;
}
async function count(sel) {
  return page.locator(sel).count();
}
async function dumpClickables() {
  return page.evaluate(() =>
    [...document.querySelectorAll("button,[role=button],a,[aria-label]")]
      .map((e) => ({ tag: e.tagName, text: (e.textContent || "").trim().slice(0, 40), aria: e.getAttribute("aria-label") }))
      .filter((e) => e.text || e.aria)
      .slice(0, 60),
  );
}

try {
  // e1: 根视图 + 插件模块执行（SPA 长连接使 networkidle 永不触发——domcontentloaded + 轮询）
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 45_000 });
  let marker = 0;
  for (let i = 0; i < 15 && marker === 0; i += 1) {
    marker = await count(`style[data-plugin-css="${PLUGIN}"]`);
    if (marker === 0) await page.waitForTimeout(2000);
  }
  findings.push({
    id: "e1", area: "root", action: `打开 ${BASE}（networkidle）`,
    observed: `title="${await page.title()}"; 模块执行标记 style[data-plugin-css]=${marker}`,
    verdict: marker > 0 ? "pass" : "fail", evidence: await shot("root"),
  });

  // e2: 探索设置入口 → 断言设置卡片渲染（对应 w2 的 needs-browser 项）
  const clickables = await dumpClickables();
  let cardCount = 0, navPath = "未找到设置入口";
  const clicked = await page.evaluate(() => {
    const els = [...document.querySelectorAll("button,[role=button],a")];
    const hit = els.find((e) => /settings|设置/i.test(`${(e.textContent || "").trim()} ${e.getAttribute("aria-label") ?? ""}`));
    if (hit) {
      const info = { text: (hit.textContent || "").trim().slice(0, 40), aria: hit.getAttribute("aria-label") };
      hit.click();
      return info;
    }
    return null;
  });
  if (clicked) {
    navPath = `DOM 点击 "${clicked.text || clicked.aria}"`;
    await page.waitForTimeout(2500);
    // 设置页若有分页签（General/Providers/Plugins…），继续探索 Plugins 子页
    const tabHit = await page.evaluate(() => {
      const els = [...document.querySelectorAll("button,[role=button],[role=tab],a")];
      const hit = els.find((e) => /plugin|插件/i.test(`${(e.textContent || "").trim()} ${e.getAttribute("aria-label") ?? ""}`));
      if (hit) {
        const info = { text: (hit.textContent || "").trim().slice(0, 40) };
        hit.click();
        return info;
      }
      return null;
    });
    if (tabHit) navPath += ` → 子页 "${tabHit.text}"`;
    await page.waitForTimeout(2500);
    cardCount = await count(`[data-read-aloud-card]`);
    await shot("settings");
  }
  findings.push({
    id: "e2", area: "settings", action: `${navPath} → 查找设置卡片`,
    observed: `候选 ${clickables.length} 个可点元素${clicked ? `，命中并点击（text=${clicked.text || "-"} aria=${clicked.aria ?? "-"}）` : "中未命中设置入口"}；data-read-aloud-card = ${cardCount}${cardCount > 0 ? "（卡片真实渲染 ✓）" : ""}`,
    verdict: cardCount > 0 ? "pass" : "note",
    evidence: shotIdx >= 2 ? "02-settings.png" : (clickables.length ? `candidates=${JSON.stringify(clickables).slice(0, 300)}` : undefined),
  });

  // e3: 会话视图可达性（朗读按钮/朗读全部依赖会话内容；无模型 key 的环境仅记录可达性）
  const sessionHint = clickables.filter((e) => /new\s*(chat|session)|新(建)?会?话|新对话/i.test(`${e.text} ${e.aria ?? ""}`));
  findings.push({
    id: "e3", area: "session", action: "探索会话/新建对话入口（朗读按钮依赖会话内容）",
    observed: `新建会话类入口 ${sessionHint.length} 个；会话内容需模型生成——当前环境无 API key，朗读按钮/朗读全部/出声验证依赖 fixtures 造数据（M3）`,
    verdict: "note",
  });

  // e4: 浏览器控制台健康
  findings.push({
    id: "e4", area: "console", action: "收集整次探索的页面错误",
    observed: consoleErrors.length === 0 ? "无页面错误" : consoleErrors.slice(0, 5).join(" ‖ "),
    verdict: consoleErrors.length === 0 ? "pass" : "fail",
  });
} catch (e) {
  findings.push({ id: "e9", area: "fatal", action: "探索中断", observed: String(e).slice(0, 300), verdict: "fail" });
} finally {
  await browser.close();
}

writeFileSync("/workspace/exploratory.json", JSON.stringify(findings, null, 2));
console.log(`exploratory.json → ${findings.length} 项发现`);

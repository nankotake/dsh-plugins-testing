// 容器内执行器（③ Execute）——整条流水线里唯一接触插件运行时的地方。
// 运行约定（见 docs/design.md §4.3）：
//   cwd=/workspace，DSH_HOME=/workspace/dsh-home（隔离），无 DEEPSEEK_API_KEY。
//   测试代码在 /workspace/container/，依赖在 /workspace/node_modules（宿主预装 playwright，挂载只读）。
// 产出 /workspace/results.json（RunResults）。
import { spawn } from "node:child_process";
import { readFile, writeFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";

const PLUGIN = process.env.CASE_PLUGIN;            // 例：github:nankotake/dsh-read-aloud
const NPM_NAME = process.env.CASE_NPM_NAME;        // 例：dsh-read-aloud
const PLUGIN_NAME = process.env.CASE_PLUGIN_NAME;  // 例：dsh-read-aloud
const PROFILE = process.env.CASE_PROFILE || "web";
const OUT = process.env.OUT || "/workspace/results.json";
const DSH_HOME = "/workspace/dsh-home";

/** @type {import('./src/types.ts').Result[]} 采用宿主 types 的结构，容器内用普通对象 */
const results = [];
const startedAt = new Date().toISOString();

function check(layer, claimId, name, status, evidence, notes) {
  results.push({ layer, claimId, name, status, evidence, notes });
  console.log(`[${status.toUpperCase()}] ${layer}/${name}`);
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, DSH_HOME },
      stdio: ["ignore", "pipe", "pipe"],
      detached: opts.detached ?? false,
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => {
      try { opts.detached ? process.kill(-child.pid, "SIGKILL") : child.kill("SIGKILL"); } catch {}
      resolve({ code: -1, stdout, stderr: stderr + "\n[timeout]" });
    }, opts.timeoutMs ?? 120_000);
    child.stdout.on("data", (d) => { stdout += d; if (opts.onStdout) opts.onStdout(stdout); });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

// ── A. 安装路径矩阵（L1）─────────────────────────────────────────────────────
async function stageInstall() {
  // A1: npm registry 探测（README 首选路径）
  const npmView = await run("npm", ["view", NPM_NAME, "version"], { timeoutMs: 60_000 });
  const npmOk = npmView.code === 0;
  check("install", "c7", "install:npm-registry", npmOk ? "pass" : "fail", [
    { type: "registry-query", detail: npmOk ? `npm view 命中 ${npmView.stdout.trim()}` : `npm view E404：${(npmView.stderr || npmView.stdout).trim().split("\n")[0]}` },
  ], npmOk ? null : "README 首选安装路径不可用：包未发布到 npm。修复指路：npm publish 或修改 README 安装章节。");

  // A2: GitHub 路径安装（幂等：runs 目录里已装过则复用）
  const installed = await stat(`${DSH_HOME}/profiles/${PROFILE}/node_modules/${PLUGIN_NAME}`)
    .then(() => true).catch(() => false);
  if (installed) {
    check("install", "c7", "install:github", "pass", [
      { type: "fs-diff", detail: "复用本次 run 目录中已安装的 profile（loop 重跑）" },
    ]);
  } else {
    const add = await run("dsh", ["plugin", "--profile", PROFILE, "add", PLUGIN], { timeoutMs: 420_000 });
    check("install", "c7", "install:github", add.code === 0 ? "pass" : "error", [
      { type: "stderr", detail: add.code === 0 ? (add.stdout.trim().split("\n").slice(-2).join(" | ")) : (add.stderr || add.stdout).trim().slice(-400) },
    ]);
  }

  // A3: bundle 对账——profile 层清单应自动包含插件
  try {
    const pkg = JSON.parse(await readFile(`${DSH_HOME}/profiles/${PROFILE}/package.json`, "utf8"));
    const bundles = pkg?.dsh?.profile?.bundles ?? [];
    const inLayer = bundles.includes(PLUGIN_NAME);
    check("install", "c7", "install:bundle-reconciled", inLayer ? "pass" : "fail", [
      { type: "fs-diff", detail: `dsh.profile.bundles = ${JSON.stringify(bundles)}` },
    ]);
  } catch (e) {
    check("install", "c7", "install:bundle-reconciled", "error", [{ type: "stderr", detail: String(e) }]);
  }
}

// ── B. 组合树（L2）───────────────────────────────────────────────────────────
let dshPort = null;
let dshChild = null;

async function stageCompose() {
  const dump = await run("dsh", ["--profile", PROFILE, "--dump-config"], { timeoutMs: 120_000 });
  const ok = dump.code === 0 && dump.stdout.includes(`# == ${PLUGIN_NAME}`);
  check("load", null, "load:composition", ok ? "pass" : "fail", [
    { type: "stderr", detail: ok ? `组合树含 '# == ${PLUGIN_NAME}' 层` : `dump-config code=${dump.code}，未找到插件层` },
  ]);
}

// ── C. 真实启动（L2）─────────────────────────────────────────────────────────
async function stageBoot() {
  dshChild = spawn("dsh", ["web", "--port", "0", "--no-open"], {
    env: { ...process.env, DSH_HOME },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let out = "";
  const port = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 90_000);
    const onData = (d) => {
      out += d;
      const m = out.match(/dsh web: http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    };
    dshChild.stdout.on("data", onData);
    dshChild.stderr.on("data", onData);
    dshChild.on("close", () => { clearTimeout(timer); resolve(null); });
  });
  dshPort = port;
  check("load", null, "boot:web", port ? "pass" : "fail", [
    { type: "stderr", detail: port ? `dsh web 启动于 127.0.0.1:${port}，零报错` : `90s 内未观测到监听地址；输出尾部：${out.trim().slice(-300)}` },
  ]);
  if (!port) return false;

  const res = await fetch(`http://127.0.0.1:${port}/`);
  const html = await res.text();
  check("load", null, "boot:http-root", res.status === 200 ? "pass" : "fail", [
    { type: "net-log", detail: `GET / → ${res.status}，${html.length} bytes` },
  ]);

  // UI 插件外部观测原语：从宿主自身 HTML 提取客户端模块 URL
  const re = new RegExp(`[^"'\\s]*${PLUGIN_NAME}/client\\.js[^"'\\s]*`);
  const moduleUrl = html.match(re)?.[0];
  check("load", null, "load:client-module-referenced", moduleUrl ? "pass" : "fail", [
    { type: "net-log", detail: moduleUrl ? `首页 HTML 引用 ${moduleUrl}` : "首页 HTML 未引用插件客户端模块" },
  ]);
  globalThis.__moduleUrl = moduleUrl;
  return true;
}

// ── D. Playwright 浏览器断言（L3，needs-browser 项的确定性化）────────────────
async function stageBrowser() {
  if (!dshPort) {
    check("behavior", "c1", "web:module-executes", "skipped", [{ type: "stderr", detail: "服务未启动，跳过浏览器断言" }]);
    return;
  }
  let playwright;
  try {
    const require = createRequire("/workspace/container/runner.mjs");
    playwright = require("playwright");
  } catch (e) {
    check("behavior", "c1", "web:module-executes", "error", [{ type: "stderr", detail: `playwright 加载失败：${e}` }]);
    return;
  }
  const browser = await playwright.chromium.launch({ args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${dshPort}/`;
    const consoleLogs = [];
    const moduleRequests = [];
    page.on("console", (m) => consoleLogs.push(`[${m.type()}] ${m.text()}`.slice(0, 200)));
    page.on("pageerror", (e) => consoleLogs.push(`[pageerror] ${String(e)}`.slice(0, 200)));
    page.on("request", (r) => { if (r.url().includes(PLUGIN_NAME)) moduleRequests.push(r.url()); });
    await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 }).catch(() => {});

    // D1: 客户端模块在浏览器内真实执行——轮询 client.js 在 factory 里注入的 <style data-plugin-css>
    let found = false;
    for (let i = 0; i < 15 && !found; i += 1) {
      found = await page.evaluate((n) => !!document.querySelector(`style[data-plugin-css="${n}"]`), PLUGIN_NAME);
      if (!found) await page.waitForTimeout(2000);
    }
    const diag = `请求轨迹:${moduleRequests.length ? moduleRequests.join(" , ") : "无"}；控制台:${consoleLogs.length ? consoleLogs.slice(0, 5).join(" ‖ ") : "无错误"}；title=${await page.title()}`;
    check("behavior", "c1", "web:module-executes", found ? "pass" : "fail", [
      { type: "net-log", detail: found
        ? `Chromium 观测到 style[data-plugin-css="${PLUGIN_NAME}"]——client.js 的 apply() 已在浏览器执行（slot 注册同体执行）`
        : `30s 轮询未观测到插件注入的 style 标签。${diag}` },
    ]);

    // D2: 分发完整性——页面实际拉到的 client.js 与安装包逐字节一致
    if (globalThis.__moduleUrl) {
      const served = await page.evaluate(async (u) => {
        const r = await fetch(u);
        const buf = await r.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = ""; for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
        return { status: r.status, contentType: r.headers.get("content-type") ?? "", bin };
      }, globalThis.__moduleUrl);
      const installedPath = `${DSH_HOME}/profiles/${PROFILE}/node_modules/${PLUGIN_NAME}/lib/client.js`;
      let identical = false, size = 0;
      try {
        const local = await readFile(installedPath);
        size = local.length;
        const servedBuf = Buffer.from(served.bin, "binary");
        identical = served.status === 200 && servedBuf.equals(local);
      } catch { /* 安装不存在时由 install 层报告 */ }
      check("behavior", "c1", "web:client-byte-identity", identical ? "pass" : "fail", [
        { type: "net-log", detail: `GET ${globalThis.__moduleUrl} → ${served.status} ${served.contentType}；与安装包 lib/client.js（${size}B）${identical ? "逐字节一致" : "不一致"}` },
      ]);
    }
  } finally {
    await browser.close();
  }
}

// ── 收尾 ─────────────────────────────────────────────────────────────────────
try {
  await stageInstall();
  await stageCompose();
  const booted = await stageBoot();
  await stageBrowser();
} finally {
  if (dshChild?.pid) {
    try { process.kill(-dshChild.pid, "SIGKILL"); } catch { try { dshChild.kill("SIGKILL"); } catch {} }
  }
}

const out = {
  meta: {
    plugin: PLUGIN,
    pluginName: PLUGIN_NAME,
    channel: "linux-container",
    dshVersion: process.env.DSH_VERSION_PIN || "container-latest",
    node: process.version,
    startedAt,
    finishedAt: new Date().toISOString(),
  },
  results,
};
await writeFile(OUT, JSON.stringify(out, null, 2));
console.log(`\nresults → ${OUT}（${results.filter(r => r.status === "pass").length} pass / ${results.filter(r => r.status === "fail").length} fail）`);

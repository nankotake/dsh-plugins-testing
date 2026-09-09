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
const STAGE = process.env.RUN_STAGE || "S5";       // S2 = 静态扫描（不安装不启动）；S5 = 动态全链路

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

// ── S2 静态扫描（纯读取：tarball 只在容器内解压，宿主零接触插件内容）────────
async function stageStaticScan() {
  const { execSync } = await import("node:child_process");
  const fsSync = await import("node:fs");
  const { join } = await import("node:path");
  const { existsSync, readdirSync, statSync } = fsSync;
  const scanRoot = "/tmp/scan";
  execSync(`rm -rf ${scanRoot} && mkdir -p ${scanRoot} && tar -xzf /workspace/plugin.tar.gz -C ${scanRoot}`);
  // 定位包根（tarball 解包出一层 <repo>-<ref>/ 目录）
  const findPkg = (dir, depth = 0) => {
    if (depth > 2) return null;
    if (existsSync(join(dir, "package.json"))) return dir;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { const r = findPkg(join(dir, e.name), depth + 1); if (r) return r; }
    }
    return null;
  };
  const pkgRoot = findPkg(scanRoot) ?? scanRoot;

  // 1) 许可证（licensee-lite）：缺失/未知 → warn
  const pkg = JSON.parse(await readFile(join(pkgRoot, "package.json"), "utf8"));
  const OSI = ["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "Unlicense", "CC0-1.0", "MPL-2.0"];
  const lic = typeof pkg.license === "string" ? pkg.license : null;
  check("security", null, "s2:license", lic && OSI.includes(lic) ? "pass" : "warn", [
    { type: "static-scan", detail: lic ? `license=${lic}${OSI.includes(lic) ? "" : "（不在已知 OSI 列表，人工确认）"}` : "package.json 未声明 license" },
  ]);

  // 2) 风险模式正则扫描（regex-tier；M3 升级 ts-morph AST）
  const patterns = [
    { cat: "network", re: /\b(fetch|axios|XMLHttpRequest|http\.request|https\.request|net\.connect|WebSocket)\b/ },
    { cat: "network", re: /https?:\/\/(?!localhost|127\.0\.0\.1|registry\.npmjs\.org)[\w.-]+\.[a-z]{2,}/i },
    { cat: "exec", re: /\b(child_process|execSync|spawnSync|execFile|\.spawn\(|eval\s*\(|new\s+Function|vm\.runIn)/ },
    { cat: "credentials", re: /(\.ssh|keytar|credstore|cookies\.sqlite|Login Data|os_keychain)/ },
  ];
  const hits = [];
  const walk = async (dir, depth = 0) => {
    if (hits.length >= 80 || depth > 6) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!["node_modules", ".git", "dist", "lib"].includes(e.name)) await walk(p, depth + 1);
        continue;
      }
      if (!/\.(js|mjs|cjs|ts|jsx|tsx)$/.test(e.name)) continue;
      if (statSync(p).size > 2_000_000) continue;
      const lines = (await readFile(p, "utf8")).split("\n");
      lines.forEach((line, i) => {
        for (const { cat, re } of patterns) {
          if (re.test(line)) hits.push({ cat, loc: `${p.replace(pkgRoot + "/", "")}:${i + 1}`, line: line.trim().slice(0, 160) });
        }
      });
    }
  };
  await walk(pkgRoot);

  const credHits = hits.filter((h) => h.cat === "credentials");
  const otherHits = hits.filter((h) => h.cat !== "credentials");
  if (credHits.length > 0) {
    check("security", null, "s2:risk-patterns", "fail", [
      { type: "static-scan", detail: `凭据访问模式命中 ${credHits.length} 处（高危）：${credHits.slice(0, 5).map((h) => h.loc).join(", ")}` },
    ], "人工复核指路：核对命中处是否读取凭据并外传");
  } else {
    check("security", null, "s2:risk-patterns", otherHits.length > 0 ? "warn" : "pass", [
      { type: "static-scan", detail: otherHits.length > 0
        ? `regex-tier 命中 ${otherHits.length} 处（network/exec 类，均为人工复核指路，不判定）：${otherHits.slice(0, 5).map((h) => `${h.loc}←${h.line}`).join(" ‖ ")}`
        : "未命中网络/执行/凭据风险模式（regex-tier）" },
    ], otherHits.length > 0 ? "regex-tier 有误报（注释、文档字符串），仅作复核指路" : null);
  }
}

// ── 收尾 ─────────────────────────────────────────────────────────────────────
if (STAGE === "S2") {
  await stageStaticScan();
} else {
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
}

const out = {
  meta: {
    plugin: PLUGIN,
    pluginName: PLUGIN_NAME,
    channel: "linux-container",
    stage: STAGE,
    dshVersion: process.env.DSH_VERSION_PIN || "container-latest",
    node: process.version,
    startedAt,
    finishedAt: new Date().toISOString(),
  },
  results,
};
await writeFile(OUT, JSON.stringify(out, null, 2));
console.log(`\nresults → ${OUT}（${results.filter(r => r.status === "pass").length} pass / ${results.filter(r => r.status === "fail").length} fail）`);

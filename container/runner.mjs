// 容器内执行器（③/S5）——模板分发器：断言从 meta 推导，插件无关。
// 运行约定（docs/design.md §4.3/§4.5）：
//   cwd=/workspace，DSH_HOME=/workspace/dsh-home（隔离），meta 快照在 /workspace/meta/。
//   RUN_STAGE=S2 → 静态扫描（不安装不启动）；S5（默认）→ 安装/启动/浏览器/单元全链路。
// 产出 /workspace/<stage>.results.json（RunResults 形状）。
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile, writeFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";

const PLUGIN = process.env.CASE_PLUGIN;
const NPM_NAME = process.env.CASE_NPM_NAME;
const PLUGIN_NAME = process.env.CASE_PLUGIN_NAME;
const PROFILE = process.env.CASE_PROFILE || "web";
const DSH_HOME = "/workspace/dsh-home";
const STAGE = process.env.RUN_STAGE || "S5";

/** @type {Array} 结果池（RunResults.results 形状） */
const results = [];
const startedAt = new Date().toISOString();

function check(layer, claimId, name, status, evidence, notes, extra) {
  results.push({ layer, claimId, name, status, evidence, notes, ...(extra ?? {}) });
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

function pluginPkgPath() {
  return `${DSH_HOME}/profiles/${PROFILE}/node_modules/${PLUGIN_NAME}`;
}

// ═══════════════════════ S2：静态扫描 ═══════════════════════
async function stageStaticScan() {
  const { execSync } = await import("node:child_process");
  const path = await import("node:path");
  const { join } = path;
  const scanRoot = "/tmp/scan";
  execSync(`rm -rf ${scanRoot} && mkdir -p ${scanRoot} && tar -xzf /workspace/plugin.tar.gz -C ${scanRoot}`);
  const findPkg = (dir, depth = 0) => {
    if (depth > 2) return null;
    if (existsSync(join(dir, "package.json"))) return dir;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { const r = findPkg(join(dir, e.name), depth + 1); if (r) return r; }
    }
    return null;
  };
  const pkgRoot = findPkg(scanRoot) ?? scanRoot;

  const pkg = JSON.parse(await readFile(join(pkgRoot, "package.json"), "utf8"));
  const OSI = ["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "Unlicense", "CC0-1.0", "MPL-2.0"];
  const lic = typeof pkg.license === "string" ? pkg.license : null;
  check("security", null, "s2:license", lic && OSI.includes(lic) ? "pass" : "warn", [
    { type: "static-scan", detail: lic ? `license=${lic}${OSI.includes(lic) ? "" : "（不在已知 OSI 列表，人工确认）"}` : "package.json 未声明 license" },
  ]);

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

// ═══════════════════════ S5：安装（meta 驱动的期望对账）═══════════════════════
async function stageInstall(tc) {
  for (const c of tc.install ?? []) {
    const name = `install:${c.channel}`;
    if (c.channel === "npm") {
      const probe = await run("npm", ["view", NPM_NAME, "version"], { timeoutMs: 60_000 });
      const actualPass = probe.code === 0;
      if (c.expect === "fail") {
        // 期望失败：兑现 → warn（claim 被现实证伪的发现）；未兑现 → warn（meta 过期）
        check("install", c.claimId ?? null, name, "warn", [
          { type: "registry-query", detail: actualPass ? `期望失败但实际可用（${probe.stdout.trim()}）——meta 过期，loop 应更新` : `预期失败兑现：${(probe.stderr || probe.stdout).trim().split("\n")[0]}` },
        ], c.notes ?? (actualPass ? "meta 过期：请更新 testcases.meta" : "README 首选安装路径不可用：包未发布。修复指路：npm publish 或修改 README"));
      } else {
        check("install", c.claimId ?? null, name, actualPass ? "pass" : "fail", [
          { type: "registry-query", detail: actualPass ? `npm view 命中 ${probe.stdout.trim()}` : `npm view 未命中：${(probe.stderr || probe.stdout).trim().split("\n")[0]}` },
        ]);
      }
      continue;
    }
    if (c.channel === "git") {
      const installed = await stat(pluginPkgPath()).then(() => true).catch(() => false);
      if (!installed) {
        const add = await run("dsh", ["plugin", "--profile", PROFILE, "add", PLUGIN], { timeoutMs: 420_000 });
        check("install", c.claimId ?? null, name, add.code === 0 ? "pass" : "fail", [
          { type: "stderr", detail: add.code === 0 ? add.stdout.trim().split("\n").slice(-2).join(" | ") : (add.stderr || add.stdout).trim().slice(-400) },
        ]);
      } else {
        check("install", c.claimId ?? null, name, "pass", [
          { type: "fs-diff", detail: "复用 run 目录中已安装的 profile（幂等重跑）" },
        ]);
      }
      // bundle 对账
      try {
        const pkg = JSON.parse(await readFile(`${pluginPkgPath()}/../../package.json`, "utf8"));
        const inLayer = (pkg?.dsh?.profile?.bundles ?? []).includes(PLUGIN_NAME);
        check("install", c.claimId ?? null, "install:bundle-reconciled", inLayer ? "pass" : "fail", [
          { type: "fs-diff", detail: `dsh.profile.bundles = ${JSON.stringify(pkg?.dsh?.profile?.bundles ?? [])}` },
        ]);
      } catch (e) {
        check("install", c.claimId ?? null, "install:bundle-reconciled", "error", [{ type: "stderr", detail: String(e) }]);
      }
      continue;
    }
    check("install", c.claimId ?? null, name, "skipped", [{ type: "stderr", detail: "file 通道需要本地路径参数（v0 未支持）" }]);
  }
}

// ═══════════════════════ S5：组合与启动（通用）════════════════════════════════
let dshPort = null;
let dshChild = null;

async function stageCompose() {
  const dump = await run("dsh", ["--profile", PROFILE, "--dump-config"], { timeoutMs: 120_000 });
  const ok = dump.code === 0 && dump.stdout.includes(`# == ${PLUGIN_NAME}`);
  check("load", null, "load:composition", ok ? "pass" : "fail", [
    { type: "stderr", detail: ok ? `组合树含 '# == ${PLUGIN_NAME}' 层` : `dump-config code=${dump.code}，未找到插件层` },
  ]);
}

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
  globalThis.__html = html;
  return true;
}

// ═══════════════════════ S5：web 用例模板分发 ═════════════════════════════════
async function withPage(fn) {
  const require = createRequire("/workspace/container/runner.mjs");
  const playwright = require("playwright");
  const browser = await playwright.chromium.launch({ args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    const consoleLogs = [];
    page.on("console", (m) => consoleLogs.push(`[${m.type()}] ${m.text()}`.slice(0, 200)));
    page.on("pageerror", (e) => consoleLogs.push(`[pageerror] ${String(e)}`.slice(0, 200)));
    await page.goto(`http://127.0.0.1:${dshPort}/`, { waitUntil: "networkidle", timeout: 45_000 }).catch(() => {});
    return await fn(page, consoleLogs);
  } finally {
    await browser.close();
  }
}

const WEB_TEMPLATES = {
  "byte-identity": async (tc) => {
    const moduleFile = tc.target?.module || "client.js";
    const moduleUrl = (globalThis.__html || "").match(new RegExp(`[^"'\\s]*${PLUGIN_NAME}/${moduleFile.replace(".", "\\.")}[^"'\\s]*`))?.[0];
    if (!moduleUrl) {
      check("behavior", tc.claimId ?? null, `web:${tc.id}`, "fail", [{ type: "net-log", detail: "首页 HTML 未引用插件客户端模块" }]);
      return;
    }
    await withPage(async (page) => {
      const served = await page.evaluate(async (u) => {
        const r = await fetch(u);
        const buf = new Uint8Array(await r.arrayBuffer());
        let bin = ""; for (let i = 0; i < buf.length; i += 1) bin += String.fromCharCode(buf[i]);
        return { status: r.status, contentType: r.headers.get("content-type") ?? "", bin };
      }, moduleUrl);
      const localPath = `${pluginPkgPath()}/${(globalThis.__profileMeta?.entry?.client ?? `lib/${moduleFile}`)}`;
      let identical = false, size = 0;
      try {
        const local = await readFile(localPath);
        size = local.length;
        identical = served.status === 200 && Buffer.from(served.bin, "binary").equals(local);
      } catch { /* 安装缺失时由 install 层报告 */ }
      check("behavior", tc.claimId ?? null, `web:${tc.id}`, identical ? "pass" : "fail", [
        { type: "net-log", detail: `GET ${moduleUrl} → ${served.status} ${served.contentType}；与安装包 ${localPath.split("/").pop()}（${size}B）${identical ? "逐字节一致" : "不一致"}` },
      ]);
    });
  },
  "slot-render": async (tc) => {
    const marker = tc.target?.marker;
    if (!marker) {
      check("behavior", tc.claimId ?? null, `web:${tc.id}`, "skipped", [{ type: "net-log", detail: "用例未声明 marker" }]);
      return;
    }
    if (tc.target?.view && tc.target.view !== "root") {
      // 视图导航支持未落地（settings/会话视图）——诚实进 needs-browser 清单
      check("behavior", tc.claimId ?? null, `web:${tc.id}`, "skipped", [
        { type: "net-log", detail: `标记 ${marker} 需要视图 "${tc.target.view}"，视图导航未支持——列入 needs-browser 清单` },
      ], "人工复核指路：浏览器内打开对应视图核对标记渲染");
      return;
    }
    await withPage(async (page) => {
      let found = false;
      for (let i = 0; i < 15 && !found; i += 1) {
        found = await page.evaluate((sel) => !!document.querySelector(sel), marker);
        if (!found) await page.waitForTimeout(2000);
      }
      check("behavior", tc.claimId ?? null, `web:${tc.id}`, found ? "pass" : "fail", [
        { type: "net-log", detail: found ? `Chromium 观测到标记 ${marker} —— 客户端模块已在浏览器执行` : `30s 轮询未观测到标记 ${marker}` },
      ]);
    });
  },
  "rpc": async (tc) => {
    check("behavior", tc.claimId ?? null, `web:${tc.id}`, "skipped", [
      { type: "net-log", detail: "RPC 调用需要浏览器内连接上下文（trust fence），模板未支持——列入 needs-browser 清单" },
    ], "人工复核指路：浏览器会话内实际调用后核对返回");
  },
  "interaction": async (tc) => {
    check("behavior", tc.claimId ?? null, `web:${tc.id}`, "skipped", [
      { type: "net-log", detail: "交互用例需要会话 fixtures 造数据（M3）——列入 needs-browser 清单" },
    ]);
  },
};

// ═══════════════════════ S5：unit 用例模板分发 ════════════════════════════════
const UNIT_TEMPLATES = {
  "pure-function": async (tc) => unitByImport(tc),
  "schema-boundary": async (tc) => unitByImport(tc),
  "tool-call": async (tc) => {
    check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [
      { type: "stderr", detail: "tool 调用需要 HarnessClient 组合驱动（模板未支持）——列入 needs-browser 清单" },
    ]);
  },
  "hook-trigger": async (tc) => {
    check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [
      { type: "stderr", detail: "hook 触发需要组合上下文（模板未支持）——列入 needs-browser 清单" },
    ]);
  },
};

/** unit 模板公共路径：从安装后的包里 import 目标模块；不可达 → skipped + 可测性发现。 */
async function unitByImport(tc) {
  const [file, fnName] = String(tc.target).split("#");
  const entry = globalThis.__profileMeta?.entry ?? {};
  const isClient = file === entry.client;
  const modPath = `${pluginPkgPath()}/${file}`;
  if (isClient) {
    check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [
      { type: "stderr", detail: `client 侧模块（${file}）是浏览器 IIFE（window.__ModuleLoader__.load），无 Node 导出面——列入 needs-browser 清单` },
    ], "可测性发现：内部纯函数（如 chunkText）未导出，宿主侧无法直接单测；指路：插件可拆出可导出的纯函数模块", { finding: "testability" });
    return;
  }
  try {
    const { pathToFileURL } = await import("node:url");
    const mod = await import(pathToFileURL(modPath).href);
    if (!fnName || typeof mod[fnName] !== "function") {
      check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [
        { type: "stderr", detail: `模块可导入但未导出 ${fnName ?? "目标函数"}——可测性发现：内部逻辑未导出` },
      ], "人工复核指路：插件可导出该纯函数/Schema 以支持直接单测", { finding: "testability" });
      return;
    }
    // 有导出面：执行期望对账（expect 由 meta 声明，格式 v0 仅支持 { 校验失败: true } 的 schema-boundary）
    if (tc.kind === "schema-boundary" && tc.expect && typeof tc.input === "object") {
      try {
        mod[fnName].parse ? mod[fnName].parse(tc.input) : mod[fnName](tc.input);
        check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "fail", [{ type: "stderr", detail: `期望校验失败但通过了：input=${JSON.stringify(tc.input)}` }]);
      } catch {
        check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "pass", [{ type: "stderr", detail: `schema 拒绝了越界输入（oracleSource: ${tc.oracleSource}）` }]);
      }
      return;
    }
    check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [
      { type: "stderr", detail: `函数可达，但该 kind 的执行模板未实现（${tc.kind}）` },
    ]);
  } catch (e) {
    check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [
      { type: "stderr", detail: `导入失败（peer 依赖解析或环境限制）：${String(e).slice(0, 200)}` },
    ], "人工复核指路：确认插件依赖是否安装完整");
  }
}

// ═══════════════════════ 主流程 ═══════════════════════════════════════════════
if (!existsSync("/workspace/meta/profile.meta.json")) {
  console.error("[fatal] /workspace/meta/profile.meta.json 不存在——S5 模板由 meta 驱动（gate 应已保证）");
  process.exit(3);
}
const profileMeta = JSON.parse(await readFile("/workspace/meta/profile.meta.json", "utf8"));
const testcasesMeta = existsSync("/workspace/meta/testcases.meta.json")
  ? JSON.parse(await readFile("/workspace/meta/testcases.meta.json", "utf8"))
  : { install: [], web: [], unit: [], env: {} };
globalThis.__profileMeta = profileMeta;

if (STAGE === "S2") {
  await stageStaticScan();
} else {
  await stageInstall(testcasesMeta);
  await stageCompose();
  const booted = await stageBoot();
  if (booted) {
    for (const tc of testcasesMeta.web ?? []) {
      const tpl = WEB_TEMPLATES[tc.kind];
      if (!tpl) { check("behavior", tc.claimId ?? null, `web:${tc.id}`, "skipped", [{ type: "net-log", detail: `未知 kind ${tc.kind}` }]); continue; }
      await tpl(tc);
    }
  }
  for (const tc of testcasesMeta.unit ?? []) {
    const tpl = UNIT_TEMPLATES[tc.kind];
    if (!tpl) { check("behavior", tc.claimId ?? null, `unit:${tc.id}`, "skipped", [{ type: "stderr", detail: `未知 kind ${tc.kind}` }]); continue; }
    await tpl(tc);
  }
  if (dshChild?.pid) {
    try { process.kill(-dshChild.pid, "SIGKILL"); } catch { try { dshChild.kill("SIGKILL"); } catch {} }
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
await writeFile(process.env.OUT || "/workspace/results.json", JSON.stringify(out, null, 2));
console.log(`\nresults → ${process.env.OUT || "/workspace/results.json"}（${results.filter(r => r.status === "pass").length} pass / ${results.filter(r => r.status === "fail").length} fail / ${results.filter(r => r.status === "warn").length} warn / ${results.filter(r => r.status === "skipped").length} skipped）`);

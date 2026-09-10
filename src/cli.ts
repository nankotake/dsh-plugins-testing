// 宿主编排器——永不执行插件代码（D8）：只驱动 docker、复制产物、渲染报告。
// 六步流水线经 step 命令驱动，gate 见 src/workflow.ts（§4.7）。
// 用法：
//   node src/cli.ts test    <caseDir> [runId]      全新 run（gate S1/S3 → S2 → S4 → S5 → S6）
//   node src/cli.ts step    <S1..S6> --run <runDir> 单步驱动（供 skill 的 agent / CI 分步调用）
//   node src/cli.ts loop    <runDir> [attribution]  消费归因、打回重跑（S5→S6）
//   node src/cli.ts report  <runDir> [attribution]  仅重渲染
//   node src/cli.ts validate <caseDir>              meta schema 校验（gate 本体）
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, cpSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderReport } from "./render.ts";
import { printGateResult, snapshotMeta, validateCase, validateExploratory } from "./validate.ts";
import { loadState, saveState, mark, requireGate, type StepId } from "./workflow.ts";
import { decideEnv } from "./s4.ts";

const ROOT = resolve(import.meta.dirname, "..");
const IMAGE = "dsh-test-env:latest";

function sh(cmd: string, args: string[], opts: { silent?: boolean } = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    shell: false,
    env: { ...process.env, MSYS_NO_PATHCONV: "1" },
  });
  if (r.status !== 0 && !opts.silent) {
    console.error(`[cmd failed] ${cmd} ${args.join(" ")}\n${r.stderr}${r.stdout}`);
  }
  return r;
}

function readJson(p: string): any {
  return JSON.parse(readFileSync(p, "utf8"));
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function dockerAlive(): boolean {
  return sh("docker", ["info", "--format", "{{.OSType}}"], { silent: true }).status === 0;
}

/** daemon 探活 + Windows 上自动拉起 Docker Desktop（空闲会退出的环境必需）。 */
function ensureDockerDaemon(): void {
  if (dockerAlive()) return;
  console.log("[docker] daemon 未运行，尝试启动 Docker Desktop…");
  if (process.platform === "win32") {
    spawnSync("cmd", ["/c", "start", "", "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"], { shell: false, stdio: "ignore" });
  }
  for (let i = 0; i < 36; i += 1) {
    sleepSync(5000);
    if (dockerAlive()) {
      console.log(`[docker] 引擎就绪（~${(i + 1) * 5}s）`);
      return;
    }
  }
  console.error("[docker] 等待 180s 后 daemon 仍不可用——D8：动态用例将失败，绝不落宿主");
}

function ensureDeps(): void {
  const flag = join(ROOT, ".deps", "node_modules", "playwright", "package.json");
  if (existsSync(flag)) return;
  const { playwright } = readJson(join(ROOT, "docker", "versions.json"));
  console.log(`[deps] 安装 playwright@${playwright}（跳过浏览器下载，浏览器烘焙在镜像里）`);
  const r = sh("npm", ["i", "--prefix", join(ROOT, ".deps"), `playwright@${playwright}`], { silent: true });
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout);
    throw new Error("playwright 依赖安装失败");
  }
}

function ensureImage(): void {
  ensureDockerDaemon();
  const has = sh("docker", ["image", "inspect", IMAGE], { silent: true });
  if (has.status === 0) {
    console.log("[image] dsh-test-env 已存在，跳过构建");
    return;
  }
  console.log("[image] 构建 dsh-test-env（首次较慢：基础镜像 + Chromium 走国内源）");
  const r = sh("docker", ["build", "-t", IMAGE, join(ROOT, "docker")]);
  if (r.status !== 0) throw new Error("镜像构建失败");
}

function dockerRun(runDir: string, c: any, stage: "S2" | "S5"): number {
  ensureDockerDaemon();
  const out = stage === "S2" ? "/workspace/s2.results.json" : "/workspace/results.json";
  const args = [
    "run", "--rm",
    "-v", `${join(runDir).replace(/\\/g, "/")}:/workspace`,
    "-v", `${join(ROOT, "container").replace(/\\/g, "/")}:/workspace/container:ro`,
    "-v", `${join(ROOT, ".deps", "node_modules").replace(/\\/g, "/")}:/workspace/node_modules:ro`,
    "-e", `CASE_PLUGIN=${c.plugin}`,
    "-e", `CASE_NPM_NAME=${c.npmName}`,
    "-e", `CASE_PLUGIN_NAME=${c.pluginName}`,
    "-e", `CASE_PROFILE=${c.profile}`,
    "-e", `DSH_VERSION_PIN=${c.dshVersion ?? "0.1.1-rc.2"}`,
    "-e", `RUN_STAGE=${stage}`,
    "-e", `OUT=${out}`,
    IMAGE,
    "node", "/workspace/container/runner.mjs",
  ];
  console.log(`[docker] 执行通道 stage=${stage}`);
  const r = spawnSync("docker", args, { encoding: "utf8", stdio: "inherit", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  return r.status ?? -1;
}

/** S2 前置：把插件源码以 tarball 形式拉到 run 目录（git→codeload；npm→npm pack；file 暂不支持）。宿主只下载不解压。 */
function downloadPluginSource(c: any, runDir: string): string | null {
  const out = join(runDir, "plugin.tar.gz");
  if (existsSync(out)) return out; // loop 重跑复用
  if (typeof c.plugin === "string" && c.plugin.startsWith("github:")) {
    const repo = c.plugin.slice("github:".length);
    console.log(`[S2] 拉取源码 tarball：codeload ${repo}@main`);
    const r = sh("curl", ["-sL", "--max-time", "120", `https://codeload.github.com/${repo}/tar.gz/refs/heads/main`, "-o", out], { silent: true });
    if (r.status === 0 && existsSync(out)) return out;
    return null;
  }
  if (c.npmName) {
    console.log(`[S2] npm pack ${c.npmName}`);
    const r = sh("npm", ["pack", c.npmName, "--pack-destination", runDir], { silent: true });
    if (r.status !== 0) return null;
    const tgz = readdirSync(runDir).find((f) => f.endsWith(".tgz"));
    if (!tgz) return null;
    cpSync(join(runDir, tgz), out);
    return out;
  }
  return null;
}

function cmdStep(step: StepId, runDir: string): number {
  const c = readJson(join(runDir, "case.snapshot.json"));
  const st = loadState(runDir, c.pluginName);
  try {
    requireGate(st, step);
  } catch (e) {
    console.error(`[gate] ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  let code = 0;
  const ok = (artifact: string) => mark(st, step, { status: "done", artifact, at: new Date().toISOString() });
  const fail = (note: string) => { mark(st, step, { status: "failed", note, at: new Date().toISOString() }); code = 2; };

  switch (step) {
    case "S1":
    case "S3": {
      // meta 供应步：npm 形态下由调用方预先放入 meta/；此处重新校验
      const g = validateCase(join(runDir, "meta"));
      printGateResult(join(runDir, "meta"), g);
      if (g.ok) ok(step === "S1" ? "meta/profile.meta.json" : "meta/testcases.meta.json");
      else fail("meta 校验失败");
      break;
    }
    case "S2": {
      const tarball = downloadPluginSource(c, runDir);
      if (!tarball) { fail("无法获取源码 tarball（S2 支持 github:/npm 通道，file 通道暂缓）"); break; }
      code = dockerRun(runDir, c, "S2");
      if (code === 0 && existsSync(join(runDir, "s2.results.json"))) ok("s2.results.json");
      else fail("容器静态扫描失败");
      break;
    }
    case "S4": {
      const tc = readJson(join(runDir, "meta", "testcases.meta.json"));
      const env = decideEnv(tc, { sandboxEnabled: false }); // Sandbox 通道 M3 前置 false
      writeFileSync(join(runDir, "env.json"), JSON.stringify(env, null, 2));
      ok("env.json");
      console.log(`[S4] 环境决策 → env.json（linux: ${env.linux.enabled ? "可用" : env.linux.skipReason}；windows: ${env.windows.enabled ? "可用" : env.windows.skipReason}）`);
      break;
    }
    case "S5": {
      code = dockerRun(runDir, c, "S5");
      if (code === 0 && existsSync(join(runDir, "results.json"))) ok("results.json");
      else fail("容器动态执行失败");
      break;
    }
    case "S5e": {
      // 探索式测试：AI 步骤——agent 在隔离环境内以真浏览器探索 UI，产出 exploratory.json（schema gate）
      const g = validateExploratory(runDir);
      printGateResult(runDir, g);
      if (g.ok) ok("exploratory.json");
      else fail("exploratory.json 缺失或校验失败——S5e 需要 agent 先完成隔离环境内的真浏览器探索");
      break;
    }
    case "S6": {
      ok("report.md"); // 先标记再渲染，报告内的 pipeline 轨迹才能反映 S6 完成
      saveState(runDir, st);
      try {
        renderReport(join(ROOT, "cases", c.pluginName), runDir);
      } catch (e) {
        fail(`报告渲染失败：${e instanceof Error ? e.message : String(e)}`);
      }
      break;
    }
  }
  saveState(runDir, st);
  return code;
}

function cmdTest(caseDir: string, runId?: string): number {
  const c = readJson(join(caseDir, "case.json"));
  const id = runId ?? `m2-${c.pluginName}-${new Date().toISOString().slice(0, 10)}`;
  const runDir = join(ROOT, "runs", id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "case.snapshot.json"), JSON.stringify(readJson(join(caseDir, "case.json")), null, 2));

  // S1 + S3：meta 供应 + gate（AI 步骤在 npm 形态下由调用方提供）
  const gate = snapshotMeta(caseDir, runDir);
  printGateResult(caseDir, gate);
  if (!gate.ok) return 2;
  const st = loadState(runDir, id);
  mark(st, "S1", { status: "done", artifact: "meta/profile.meta.json", at: new Date().toISOString() });
  mark(st, "S3", { status: "done", artifact: "meta/testcases.meta.json", at: new Date().toISOString() });
  saveState(runDir, st);

  ensureDeps();
  ensureImage();
  for (const s of ["S2", "S4", "S5", "S6"] as const) {
    const code = cmdStep(s, runDir);
    if (code !== 0) return code;
  }
  return 0;
}

function cmdLoop(runDir: string, attribution?: string): number {
  if (attribution) {
    const loopsDir = join(runDir, "loops");
    if (!existsSync(loopsDir)) mkdirSync(loopsDir, { recursive: true });
    cpSync(attribution, join(loopsDir, `attribution-${Date.now()}.json`));
    console.log(`[loop] 归因已留痕（D11）：${attribution}`);
  }
  ensureDeps();
  ensureImage();
  let code = cmdStep("S5", runDir);
  if (code !== 0) return code;
  return cmdStep("S6", runDir);
}

function cmdReport(runDir: string, attribution?: string): number {
  renderReport(join(ROOT, "cases", readJson(join(runDir, "case.snapshot.json")).pluginName), runDir, attribution);
  return 0;
}

const [, , cmd, a, b] = process.argv;
if (cmd === "test") process.exit(cmdTest(resolve(a), b));
else if (cmd === "loop") process.exit(cmdLoop(resolve(a), b));
else if (cmd === "report") process.exit(cmdReport(resolve(a), b));
else if (cmd === "validate") {
  const r = validateCase(resolve(a));
  printGateResult(resolve(a), r);
  process.exit(r.ok ? 0 : 1);
} else if (cmd === "step") {
  const step = a as StepId;
  const runIdx = process.argv.indexOf("--run");
  if (runIdx === -1 || !process.argv[runIdx + 1]) {
    console.error("用法：node src/cli.ts step <S1..S6> --run <runDir>");
    process.exit(2);
  }
  process.exit(cmdStep(step, resolve(process.argv[runIdx + 1])));
} else {
  console.error("用法：node src/cli.ts test|step|loop|report|validate <路径> [参数]");
  process.exit(2);
}

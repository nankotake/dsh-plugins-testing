// 宿主编排器——永不执行插件代码（D8）：只驱动 docker、复制产物、渲染报告。
// 用法：
//   node src/cli.ts test  <caseDir> [runId]        全新 run（④ 简单收敛：失败后人工归因改测试，再跑 loop）
//   node src/cli.ts loop  <runDir> [attribution]   复用 run 目录重跑（归因留痕，D11）
//   node src/cli.ts report <runDir> [attribution]  只重渲染报告
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderReport } from "./render.ts";
import { printGateResult, snapshotMeta, validateCase } from "./validate.ts";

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
  const has = sh("docker", ["image", "inspect", IMAGE], { silent: true });
  if (has.status === 0) {
    console.log("[image] dsh-test-env 已存在，跳过构建");
    return;
  }
  console.log("[image] 构建 dsh-test-env（首次较慢：基础镜像 + Chromium 走国内源）");
  const r = sh("docker", ["build", "-t", IMAGE, join(ROOT, "docker")]);
  if (r.status !== 0) throw new Error("镜像构建失败");
}

function runContainer(runDir: string, c: any): number {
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
    IMAGE,
    "node", "/workspace/container/runner.mjs",
  ];
  console.log(`[docker] 启动执行通道（linux-container）`);
  const r = spawnSync("docker", args, { encoding: "utf8", stdio: "inherit", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  return r.status ?? -1;
}

function cmdTest(caseDir: string, runId?: string): number {
  const c = readJson(join(caseDir, "case.json"));
  const id = runId ?? `m2-${c.pluginName}-${new Date().toISOString().slice(0, 10)}`;
  const runDir = join(ROOT, "runs", id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "case.snapshot.json"), JSON.stringify(readJson(join(caseDir, "case.json")), null, 2));

  // gate：S1/S3 meta 未过校验，流水线不启动（§4.7）
  const gate = snapshotMeta(caseDir, runDir);
  printGateResult(caseDir, gate);
  if (!gate.ok) return 2;

  ensureDeps();
  ensureImage();
  const code = runContainer(runDir, c);
  renderReport(caseDir, runDir);
  return code === 0 ? 0 : 1;
}

function cmdLoop(runDir: string, attribution?: string): number {
  const metaDir = join(runDir, "meta");
  if (existsSync(join(metaDir, "profile.meta.json"))) {
    const gate = validateCase(metaDir);
    printGateResult(metaDir, gate);
    if (!gate.ok) return 2;
  } else {
    console.warn("[gate] run 目录无 meta 快照（旧格式 run），跳过 gate");
  }
  const c = readJson(join(runDir, "case.snapshot.json"));
  if (attribution) {
    if (!existsSync(join(runDir, "loops"))) mkdirSync(join(runDir, "loops"));
    cpSync(attribution, join(runDir, "loops", `attribution-${Date.now()}.json`));
    console.log(`[loop] 归因已留痕（D11）：${attribution}`);
  }
  ensureDeps();
  ensureImage();
  const code = runContainer(runDir, c);
  renderReport(join(ROOT, "cases", c.pluginName), runDir);
  return code === 0 ? 0 : 1;
}

function cmdReport(runDir: string, attribution?: string): number {
  const c = readJson(join(runDir, "case.snapshot.json"));
  renderReport(join(ROOT, "cases", c.pluginName), runDir, attribution);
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
} else {
  console.error("用法：node src/cli.ts test|loop|report|validate <路径> [参数]");
  process.exit(2);
}

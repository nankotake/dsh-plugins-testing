// meta gate（§4.7）：S1/S3 产物的 schema 校验 + 跨文件一致性检查。
// AI 产 meta、代码验——本模块是两个交付物（npm CLI / skill）共用的 gate 实体。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires -- ajv 为 CJS 包
const Ajv = require("ajv");

const SCHEMA_DIR = join(import.meta.dirname, "..", "schemas");

export interface GateResult {
  ok: boolean;
  errors: string[];
}

function loadJson(path: string): { ok: true; data: any } | { ok: false; error: string } {
  try {
    return { ok: true, data: JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    return { ok: false, error: `${path}: JSON 解析失败 —— ${e instanceof Error ? e.message : String(e)}` };
  }
}

function validateAgainstSchema(name: string, data: any, schemaPath: string, errors: string[]): boolean {
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const validate = new Ajv({ allErrors: true }).compile(schema);
  if (validate(data)) return true;
  for (const e of validate.errors ?? []) {
    errors.push(`${name}: ${e.instancePath || "/"} ${e.message}`);
  }
  return false;
}

/** 校验 case 目录下的两个 meta 文件 + 跨文件一致性（S1→S3 的 claimId 引用）。 */
export function validateCase(caseDir: string): GateResult {
  const errors: string[] = [];
  const profilePath = join(caseDir, "profile.meta.json");
  const testcasesPath = join(caseDir, "testcases.meta.json");

  if (!existsSync(profilePath)) errors.push(`缺少 ${profilePath}`);
  if (!existsSync(testcasesPath)) errors.push(`缺少 ${testcasesPath}`);
  if (errors.length > 0) return { ok: false, errors };

  const profile = loadJson(profilePath);
  if (!profile.ok) return { ok: false, errors: [profile.error] };
  const testcases = loadJson(testcasesPath);
  if (!testcases.ok) return { ok: false, errors: [testcases.error] };

  validateAgainstSchema("profile.meta", profile.data, join(SCHEMA_DIR, "profile.meta.schema.json"), errors);
  validateAgainstSchema("testcases.meta", testcases.data, join(SCHEMA_DIR, "testcases.meta.schema.json"), errors);
  if (errors.length > 0) return { ok: false, errors };

  // 跨文件检查 1：声明 id 不重复
  const claimIds = (profile.data.claims ?? []).map((c: any) => c.id);
  const dup = claimIds.filter((id: string, i: number) => claimIds.indexOf(id) !== i);
  if (dup.length > 0) errors.push(`profile.meta: 声明 id 重复 —— ${dup.join(", ")}`);

  // 跨文件检查 2：testcases 的 claimId 必须引用 profile.meta 中存在的声明
  const known = new Set(claimIds);
  const refs: { id: string; claimId: string }[] = [];
  for (const section of ["install", "web", "unit"] as const) {
    for (const tc of testcases.data[section] ?? []) {
      if (tc.claimId && !known.has(tc.claimId)) refs.push({ id: tc.id, claimId: tc.claimId });
    }
  }
  if (refs.length > 0) {
    errors.push(`testcases.meta: 以下用例的 claimId 在 profile.meta.claims 中不存在 —— ${refs.map((r) => `${r.id}→${r.claimId}`).join(", ")}`);
  }

  return { ok: errors.length === 0, errors };
}

/** S5e gate：校验 agent 产出的探索式测试发现（exploratory.json）。 */
export function validateExploratory(runDir: string): GateResult {
  const p = join(runDir, "exploratory.json");
  if (!existsSync(p)) return { ok: false, errors: [`缺少 ${p} —— S5e 需要 agent 先在隔离环境内以真浏览器完成探索并产出该文件`] };
  const data = loadJson(p);
  if (!data.ok) return { ok: false, errors: [data.error] };
  const errors: string[] = [];
  validateAgainstSchema("exploratory", data.data, join(SCHEMA_DIR, "exploratory.schema.json"), errors);
  return { ok: errors.length === 0, errors };
}

/** CLI 可读输出。 */
export function printGateResult(caseDir: string, r: GateResult): void {
  if (r.ok) {
    console.log(`[gate] ${caseDir} —— 校验通过`);
    return;
  }
  console.error(`[gate] ${caseDir} —— 校验失败（${r.errors.length} 项）：`);
  for (const e of r.errors) console.error(`  - ${e}`);
}

/** 把通过 gate 的 meta 快照进 run 目录（S5 只消费 run 内快照）。 */
export function snapshotMeta(caseDir: string, runDir: string): { ok: boolean; errors: string[] } {
  const r = validateCase(caseDir);
  if (!r.ok) return r;
  const metaDir = join(runDir, "meta");
  if (!existsSync(metaDir)) {
    // lazy import 避免 cli 之外引入 node:fs 的多余面
    const { mkdirSync, copyFileSync } = require("node:fs") as typeof import("node:fs");
    mkdirSync(metaDir, { recursive: true });
    copyFileSync(join(caseDir, "profile.meta.json"), join(metaDir, "profile.meta.json"));
    copyFileSync(join(caseDir, "testcases.meta.json"), join(metaDir, "testcases.meta.json"));
  }
  return { ok: true, errors: [] };
}

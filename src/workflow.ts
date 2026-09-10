// run.json 状态机（§4.7 workflow gate）：顺序强制、产物留痕、幂等续跑。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type StepId = "S1" | "S2" | "S3" | "S4" | "S5" | "S5e" | "S6";
export const STEP_ORDER: StepId[] = ["S1", "S2", "S3", "S4", "S5", "S5e", "S6"];

export type StepStatus = "pending" | "done" | "failed" | "skipped";
export interface StepState {
  status: StepStatus;
  artifact?: string;
  at?: string;
  note?: string;
}
export interface RunState {
  runId: string;
  steps: Record<StepId, StepState>;
}

function now(): string {
  return new Date().toISOString();
}
function done(artifact: string): StepState {
  return { status: "done", artifact, at: now() };
}

/** 读取状态；不存在时初始化（兼容 legacy run：按现存产物推断）；新增步骤向后合并为 pending。 */
export function loadState(runDir: string, runId: string): RunState {
  const p = join(runDir, "run.json");
  if (existsSync(p)) {
    const st = JSON.parse(readFileSync(p, "utf8")) as RunState;
    for (const s of STEP_ORDER) if (!st.steps[s]) st.steps[s] = { status: "pending" };
    return st;
  }
  const st: RunState = {
    runId,
    steps: Object.fromEntries(STEP_ORDER.map((s) => [s, { status: "pending" }])) as Record<StepId, StepState>,
  };
  if (existsSync(join(runDir, "meta", "profile.meta.json"))) {
    st.steps.S1 = done("meta/profile.meta.json");
    st.steps.S3 = done("meta/testcases.meta.json");
  }
  if (existsSync(join(runDir, "results.json"))) {
    st.steps.S2 = { status: "skipped", note: "legacy run：S2 引入前执行" };
    st.steps.S4 = { status: "skipped", note: "legacy run：S4 引入前执行" };
    st.steps.S5 = done("results.json");
    st.steps.S6 = done("report.md");
  }
  return st;
}

export function saveState(runDir: string, st: RunState): void {
  writeFileSync(join(runDir, "run.json"), JSON.stringify(st, null, 2));
}

export function mark(st: RunState, step: StepId, patch: Partial<StepState>): void {
  st.steps[step] = { ...st.steps[step], ...patch };
}

/** gate：S(n) 启动前，S1..S(n-1) 必须全部 done（skipped 视为已处理放行）。 */
export function requireGate(st: RunState, step: StepId): void {
  const idx = STEP_ORDER.indexOf(step);
  for (let i = 0; i < idx; i += 1) {
    const prev = st.steps[STEP_ORDER[i]];
    if (prev.status !== "done" && prev.status !== "skipped") {
      throw new Error(
        `gate 未通过：${step} 的前置步骤 ${STEP_ORDER[i]} 状态为 ${prev.status}${prev.note ? `（${prev.note}）` : ""} —— 顺序不可跳越（§4.7）`,
      );
    }
  }
}

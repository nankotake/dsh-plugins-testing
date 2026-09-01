/** 测试结果的机器可读形态（对应 docs/design.md §6）。 */
export type Status = "pass" | "fail" | "warn" | "error" | "skipped";

export interface Evidence {
  type: "registry-query" | "fs-diff" | "net-log" | "session-event" | "stderr" | "static-scan";
  detail: string;
}

export interface Claim {
  id: string;
  text: string;
  source: string;
}

export interface Result {
  layer: "install" | "load" | "behavior" | "security" | "compat";
  claimId: string | null;
  name: string;
  status: Status;
  evidence: Evidence[];
  notes?: string;
}

export interface CaseMeta {
  pluginName: string;
  plugin: string;
  npmName: string;
  profile: string;
  kind: string;
}

export interface LoopTrace {
  round: number;
  attribution: "test-bug" | "plugin-defect" | "env-issue";
  change: string;
  evidence?: string;
}

export interface RunResults {
  meta: {
    plugin: string;
    pluginName: string;
    channel: "linux-container" | "windows-sandbox";
    dshVersion: string;
    node: string;
    startedAt: string;
    finishedAt: string;
  };
  results: Result[];
}

export interface Report {
  meta: Record<string, unknown>;
  claims: Claim[];
  results: Result[];
  testSuites: { kind: string; path: string; passed: number; failed: number }[];
  loop: { iterations: number; trace: LoopTrace[] };
  summary: Record<Status, number>;
  verdict: "pass" | "fail" | "needs-human-review";
  verdictReason?: string;
  limitations?: string[];
}

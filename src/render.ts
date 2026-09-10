// 报告渲染（④ 出口）：case 输入（profile/claims）+ 容器 results + loop 归因 → report.json / report.md
// verdict 规则见 docs/design.md §6（M2 简化实现：L1 单路径失败不上调整体、L2 error→fail、security fail→fail）。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Result, Status } from "./types.ts";

const STATUS_ORDER: Status[] = ["pass", "fail", "warn", "error", "skipped"];

export function renderReport(caseDir: string, runDir: string, attributionPath?: string): void {
  const c = JSON.parse(readFileSync(join(caseDir, "case.json"), "utf8"));
  const profilePath = join(caseDir, "profile.meta.json");
  const profile = existsSync(profilePath) ? JSON.parse(readFileSync(profilePath, "utf8")) : null;
  const claims = profile?.claims ?? [];
  const s5 = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8"));
  const s2Path = join(runDir, "s2.results.json");
  const s2 = existsSync(s2Path) ? JSON.parse(readFileSync(s2Path, "utf8")) : null;
  const results = { ...s5, results: [...(s2?.results ?? []), ...s5.results] };
  const runStatePath = join(runDir, "run.json");
  const pipeline = existsSync(runStatePath)
    ? Object.entries(JSON.parse(readFileSync(runStatePath, "utf8")).steps).map(([step, s]: [string, any]) => ({
        step, status: s.status, artifact: s.artifact ?? null, ...(s.note ? { note: s.note } : {}),
      }))
    : [];
  const exploratoryPath = join(runDir, "exploratory.json");
  const exploratory = existsSync(exploratoryPath) ? JSON.parse(readFileSync(exploratoryPath, "utf8")) : null;
  const testabilityFindings = (results.results as any[]).filter((r) => r.finding === "testability");

  let attribution = null;
  const attrFile = attributionPath ?? (existsSync(join(runDir, "attribution.json")) ? join(runDir, "attribution.json") : null);
  if (attrFile) attribution = JSON.parse(readFileSync(attrFile, "utf8"));

  const summary: Record<Status, number> = { pass: 0, fail: 0, warn: 0, error: 0, skipped: 0 };
  for (const r of results.results as Result[]) summary[r.status] += 1;

  // verdict 规则（§6）
  const install = (results.results as Result[]).filter((r) => r.layer === "install");
  const installAllFailed = install.length > 0 && install.every((r) => r.status === "fail" || r.status === "error");
  const loadFailed = (results.results as Result[]).some((r) => r.layer === "load" && (r.status === "fail" || r.status === "error"));
  const securityFailed = (results.results as Result[]).some((r) => r.layer === "security" && r.status === "fail");
  let verdict: "pass" | "fail" | "needs-human-review";
  let verdictReason: string;
  if (installAllFailed || loadFailed || securityFailed) {
    verdict = "fail";
    verdictReason = installAllFailed ? "所有安装路径均失败" : loadFailed ? "加载失败" : "安全审计命中高危模式";
  } else if (summary.fail > 0 || summary.warn > 0 || summary.error > 0) {
    verdict = "needs-human-review";
    verdictReason = "存在 claim 级失败或待浏览器验证项（verdict 上限规则，§6 L1）";
  } else {
    verdict = "pass";
    verdictReason = "全部检查通过";
  }

  const report = {
    meta: {
      plugin: results.meta.plugin,
      pluginName: results.meta.pluginName,
      resolvedVersion: c.resolvedVersion ?? null,
      dshVersion: results.meta.dshVersion,
      platform: "linux-x64 (docker) / win32-x64 (orchestrator)",
      node: results.meta.node,
      channel: results.meta.channel,
      timestamp: results.meta.finishedAt,
      agentVersion: c.agentVersion ?? "m2-pipeline",
    },
    pipeline,
    claims,
    results: results.results,
    testSuites: [
      {
        kind: "engine-runner",
        path: "container/runner.mjs",
        passed: summary.pass,
        failed: summary.fail + summary.error,
      },
    ],
    loop: {
      iterations: attribution?.iterations ?? (attribution ? 1 : 0),
      trace: attribution?.trace ?? [],
    },
    exploratory,
    testabilityFindings: testabilityFindings.length > 0
      ? testabilityFindings.map((r: any) => ({ name: r.name, detail: r.evidence?.[0]?.detail, notes: r.notes }))
      : [],
    summary,
    verdict,
    verdictReason,
    limitations: [
      ...(c.limitations ?? []),
      "动态执行在 linux-container 通道完成（D8）；Windows leg 依 D9 走 Sandbox 通道，本 run 未覆盖",
    ],
    capabilityProfile: profile,
  };

  writeFileSync(join(runDir, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(runDir, "report.md"), renderMd(report));
  console.log(`\n[report] ${join(runDir, "report.md")}\n  verdict: ${verdict}（${verdictReason}）`);
}

function renderMd(r: any): string {
  const lines: string[] = [];
  lines.push(`# 测试报告：${r.meta.pluginName}`);
  lines.push("");
  lines.push(`- 结论：**${r.verdict}**（${r.verdictReason}）`);
  lines.push(`- 摘要：${Object.entries(r.summary).map(([k, v]) => `${k} ${v}`).join(" / ")}`);
  lines.push(`- 执行通道：${r.meta.channel} · dsh ${r.meta.dshVersion} · ${r.meta.timestamp}`);
  lines.push(`- 循环：${r.loop.iterations} 轮迭代`);
  lines.push("");
  lines.push(`## 结果明细`);
  lines.push("");
  lines.push(`| 层 | 检查 | 状态 | 证据摘要 |`);
  lines.push(`|---|------|------|----------|`);
  for (const x of r.results) {
    const ev = (x.evidence ?? []).map((e: any) => e.detail).join("；").replace(/\|/g, "\\|").slice(0, 180);
    lines.push(`| ${x.layer} | ${x.name} | ${x.status} | ${ev} |`);
  }
  if (r.loop.trace?.length) {
    lines.push("");
    lines.push(`## Loop 轨迹`);
    for (const t of r.loop.trace) lines.push(`- 第 ${t.round} 轮：[${t.attribution}] ${t.change}`);
  }
  if (r.exploratory?.length) {
    lines.push("");
    lines.push(`## 探索式测试发现（S5e，隔离环境内真浏览器）`);
    lines.push("");
    lines.push(`| 区域 | 动作 | 观测 | 判定 |`);
    lines.push(`|------|------|------|------|`);
    for (const e of r.exploratory) {
      lines.push(`| ${e.area} | ${e.action.replace(/\|/g, "\\|")} | ${e.observed.replace(/\|/g, "\\|").slice(0, 160)}${e.evidence ? `（${e.evidence}）` : ""} | ${e.verdict} |`);
    }
  }
  if (r.testabilityFindings?.length) {
    lines.push("");
    lines.push(`## 可测性发现（给插件作者的改进建议）`);
    for (const t of r.testabilityFindings) {
      lines.push(`- **${t.name}**：${t.detail ?? ""}${t.notes ? ` —— ${t.notes}` : ""}`);
    }
  }
  lines.push("");
  lines.push(`> 机器可读版：report.json；声明的 source 引用与逐条证据见 JSON。`);
  return lines.join("\n");
}

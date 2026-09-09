// S4 环境管理：决策表（§4.4）——纯函数 + 通道探测，宿主不在选项里（D8）。
import { spawnSync } from "node:child_process";

export interface EnvDecision {
  linux: { type: string; image: string; runBrowser: boolean; enabled: boolean; skipReason?: string };
  windows: { type: string; enabled: boolean; skipReason?: string };
}

export function decideEnv(testcases: any, opts: { sandboxEnabled?: boolean } = {}): EnvDecision {
  const probe = spawnSync("docker", ["info", "--format", "{{.OSType}}"], { encoding: "utf8" });
  const dockerOk = probe.status === 0 && (probe.stdout || "").includes("linux");

  const needsBrowser = testcases?.env?.needsBrowser === true;
  const osMatrix: string[] = Array.isArray(testcases?.env?.osMatrix) ? testcases.env.osMatrix : ["linux"];

  const linux = {
    type: "docker",
    image: "dsh-test-env",
    runBrowser: needsBrowser,
    enabled: dockerOk,
    ...(dockerOk ? {} : { skipReason: "Docker daemon 不可用（D8：不降级到宿主，动态用例记 skipped）" }),
  };

  const wantsWindows = osMatrix.includes("windows");
  const sandboxReady = opts.sandboxEnabled === true; // M3 建成前置
  const windows = {
    type: "sandbox",
    enabled: wantsWindows && sandboxReady,
    ...(!wantsWindows
      ? { skipReason: "用例未声明 windows 平台分支（profile.meta.platformBranches）" }
      : sandboxReady
        ? {}
        : { skipReason: "Sandbox 通道未就绪（M3）" }),
  };

  return { linux, windows };
}

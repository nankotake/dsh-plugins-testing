# dsh 插件测试工具——共同基座

- 版本：v1.0（本文档是双交付物的共享基座，被 [npm-package.md](npm-package.md) 与 [skill.md](skill.md) 引用）
- 日期：2026-09-01
- 生态调研：[research-ecosystem.md](research-ecosystem.md)

## 0. 双交付物导览

同一个六步流水线，两种交付形态，一个仓库：

| 交付物 | 文档 | 是什么 | 给谁用 |
|--------|------|--------|--------|
| **npm 包**（引擎 + 全部 gate） | [npm-package.md](npm-package.md) | 确定性 CLI：S2/S4/S5 全自动执行，S1/S3 的 meta 由调用方提供并过 schema 校验，verdict 由规则引擎计算 | 生态维护者（awesome list 准入）、CI、插件作者；AI 为可选外挂（OpenAI 兼容 URL/key，见其 §8） |
| **skill**（司机手册 + AI 步骤规范） | [skill.md](skill.md) | SKILL.md + meta schema + 范例，让 dsh/兼容 harness 里的 agent 驱动 npm 包完成全流程，agent 承担 S1/S3/S6 | 装了 dsh 的普通用户；一句话全自动 |

分工铁律（两个形态共用）：**LLM 产 meta 与归因（S1/S3/S6），确定性工具产事实（S2/S4/S5），规则引擎产判定；LLM 永不直接产生 pass/fail**。gate 全部在 npm 包的代码里，skill 只是驱动者。

## 1. 六步流水线（双形态共享）

```
 插件输入 (npm/git/本地)
   ▼
 S1 理解（AI）────────── README/代码理解 → profile.meta（能力画像 + 声明）
   ▼
 S2 静态扫描（代码）──── 触发 lint/audit/licensee/AST 风险规则 → 结果直接入池
   ▼
 S3 用例生成（AI）───── testcases.meta：安装用例 + web 用例 + 单元用例（oracle 带来源）
   ▼
 S4 环境管理（代码）─── 按安装方式/系统类型/用例需求选执行环境 → env.json
   ▼
 S5 测试代码生成+执行（代码）── meta → Playwright/vitest 测试文件 → 通道内执行
   ▼
 S6 准出/打回（AI）──── 结果评审：PASS 出报告 / 打回 S1|S3|S4 带归因
   ▼
 测试报告 report.json / report.md
```

- **S1 理解**：以官方扩展点语义为参照系（`ctx.tools.register`、slots、settings namespace、`connection.rpc`、hook 协议）读代码，产出能力画像 + 声明清单（每条带 source 行号）。
- **S2 静态扫描**：oxlint/eslint 安全规则集、`npm audit` / osv-scanner、licensee、ts-morph 风险模式（网络出口、`child_process`/eval、凭据访问、hook 静默放行、Config schema 不一致）。纯代码触发。
- **S3 用例生成**：三类用例——`install`（通道 × 期望）、`web`（slot 渲染/交互/RPC/字节一致性）、`unit`（tool 调用/hook 触发/纯函数/schema 边界）。结构性用例可由代码从 profile.meta 推导补全；AI 负责语义 oracle 与组合场景。
- **S4 环境管理**：决策表输入 = 安装方式 + `needsBrowser` + `platformBranches` + 通道可用性；输出 env.json。**宿主不在选项里**（见不变量 ①）。
- **S5 生成+执行**：meta → 测试模板 → `runs/<run-id>/tests/`（可复跑可审查）→ 通道内执行；正交仪器全程开（网络阻断代理、文件快照 diff、hook 观测、宿主污染检查）。
- **S6 准出/打回**：准出 = 全 pass ∨ 失败已归因 plugin-defect（必须引用 oracleSource）∨ 迭代上限（默认 3 轮）；打回路由 = test-bug→S3、env-issue→S4、理解错误→S1。

## 2. 共享不变量

1. **宿主零执行（D8）**：插件代码一律不在宿主执行；动态执行只有 Linux 容器与 Windows Sandbox 两个通道，通道不可用记 skipped，无降级无回退。宿主污染检查（对真实 `~/.dsh` 与敏感目录快照 diff）是不变量断言，任何写入即全局 fail。
2. **meta 是 AI→代码的唯一接口（D10）**：S1/S3 的 AI 输出固定格式 meta 文件（schema 校验为 gate），测试文件是 meta 的派生物（S5 生成，落盘可审查）。
3. **oracleSource 护栏（D11）**：testcases.meta 每条断言必须带来源（README 行号/代码行号）；无来源的失败不得归因 plugin-defect，只能降级 needs-human-review。
4. **打回纪律（D11）**：loop 只打回对应步骤，永不修改被测插件；断言只许收紧或修正错误、禁止弱化；每次打回留痕。
5. **证据原则（D3）**：每个用例必须声明证据来源（registry 查询 / fs diff / 代理日志 / session 事件 / 字节 diff），不接受"agent 说它做完了"。取证从宿主自身产物出发（首页 HTML、组合树 dump、pnpm-lock），不猜内部路径。
6. **真实入口路径**：npm 发布版的 dsh bin + 真实 Loader 组合（loader-smoke 方式），不手搭测试 ctx。
7. **无 key 可复现**：模型边界用 llm-replay / llm-mock-server；会话内容用 fixtures 造。

## 3. meta 契约（v0 草案）

### profile.meta（S1 产出）

```jsonc
{
  "plugin": "github:nankotake/dsh-read-aloud",
  "entry": { "host": "lib/index.js", "client": "lib/client.js" },
  "capabilities": {
    "tools": [{ "name": "...", "schema": {} }],
    "hooks": [{ "event": "...", "target": "..." }],
    "skills": [{ "name": "...", "path": "..." }],
    "mcp": [{ "server": "..." }],
    "ui": { "slots": [{ "name": "settings.plugin.item", "id": null, "key": "dsh-read-aloud" }] },
    "rpc": [{ "path": "/read-aloud", "endpoints": ["synthesize"], "authority": "loopback" }]
  },
  "surfaces": { "network": [], "childProcess": [], "fs": [], "credentials": [] },
  "claims": [{ "id": "c1", "text": "...", "source": "README.md#L9" }],
  "platformBranches": ["win32", "darwin", "linux"]
}
```

### testcases.meta（S3 产出）

```jsonc
{
  "install": [{ "id": "i1", "channel": "npm|git|file", "expect": "pass|fail", "claimId": "c7" }],
  "web": [{
    "id": "w1", "kind": "slot-render|interaction|rpc|byte-identity",
    "target": { "slot": "...", "marker": "data-xxx" },
    "steps": [], "assert": {}, "claimId": "c3", "oracleSource": "README.md#L44"
  }],
  "unit": [{
    "id": "u1", "kind": "tool-call|hook-trigger|pure-function|schema-boundary",
    "target": "lib/index.js#synthesize", "input": {}, "expect": {},
    "claimId": "c6", "oracleSource": "lib/index.js#L57"
  }],
  "env": { "needsBrowser": true, "osMatrix": ["linux"] }
}
```

### env.json（S4 产出）

```jsonc
{
  "linux": { "type": "docker", "image": "dsh-test-env", "runBrowser": true },
  "windows": { "type": "sandbox", "enabled": false, "skipReason": "Sandbox 未启用" }
}
```

## 4. 报告 schema（v0）

```jsonc
{
  "meta": { "plugin": "...", "resolvedVersion": "...", "dshVersion": "...", "platform": "...", "channel": "linux-container|windows-sandbox", "timestamp": "...", "agentVersion": "..." },
  "claims": [{ "id": "c1", "text": "...", "source": "README.md#L12" }],
  "pipeline": [{ "step": "S1", "status": "done", "artifact": "profile.meta", "at": "..." }],
  "results": [{
    "layer": "install|load|behavior|security|compat",
    "claimId": "c1", "name": "...", "status": "pass|fail|warn|error|skipped",
    "evidence": [{ "type": "registry-query|fs-diff|net-log|session-event|stderr|static-scan", "detail": "..." }],
    "notes": "人工复核指路，如 src/hook.ts:42"
  }],
  "testSuites": [{ "kind": "playwright|unit|composition|static-rules", "path": "...", "passed": 3, "failed": 1 }],
  "loop": { "iterations": 2, "trace": [{ "round": 1, "attribution": "test-bug|plugin-defect|env-issue", "change": "...", "evidence": "..." }] },
  "summary": { "pass": 3, "fail": 1, "warn": 2 },
  "verdict": "pass|fail|needs-human-review",
  "verdictReason": "...",
  "limitations": []
}
```

verdict 规则：S1/L2 类 error → fail；所有安装路径均失败 → fail；静态+动态命中高危模式（凭据外传、hook 静默放行 shell）→ fail；依赖高危 CVE → fail；单条安装路径失败 → claim fail + verdict 上限 needs-human-review；声明无对应可执行用例 → warn，不允许默认 pass。

## 5. 执行环境与实测知识（m2-001 三轮 loop 沉淀）

| # | 知识 | 落点 |
|---|------|------|
| 1 | docker.io 直连不通；基础镜像与 Chromium 走国内源（daocloud/1ms 实测可用） | Dockerfile FROM / `PLAYWRIGHT_DOWNLOAD_HOST` |
| 2 | npmmirror 未收录 playwright 1.49 起的 chromium-headless-shell 分卷 → 浏览器 pin 1.47 线（build 1140） | docker/versions.json |
| 3 | 容器内 pnpm ≥11.22 默认拦截构建脚本，profile 初始化会失败 → pin pnpm@11.21.0 | Dockerfile |
| 4 | `dsh web` 是 profile 名语义（= `--profile web`），不接受 `--profile` 覆盖；UI 插件装进名为 `web` 的 profile 后 `dsh web` 启动 | S5 约定 |
| 5 | pnpm 将 `github:` 解析为 codeload tarball；resolved commit 从 profile 的 pnpm-lock.yaml 读取 | 版本 pin |
| 6 | 插件 client.js 的 style 注入晚于 domcontentloaded → 断言用 networkidle + 轮询，并采集控制台/请求轨迹作诊断 | Playwright 用例 |
| 7 | Git Bash 会改写 `-e VAR=/path` 参数（诊断容器问题须 `MSYS_NO_PATHCONV=1`；Node spawnSync 无此问题） | 运维注意 |
| 8 | 首页 HTML 提取 `/plugins/<name>/client.js?rev=…` 再与安装包逐字节 diff，是 UI 插件最可靠的分发完整性断言 | S5 原语 |

## 6. 形态研究结论（详见两份产品文档）

- **npm 包**：对齐 dsh 官方发布范式——`bin: { "<cmd>": "lib/cli.js" }`、`files` 收窄、`engines: "node": "^22.19.0 || >=24.0.0"`、scope 命名。见 [npm-package.md](npm-package.md)。
- **skill**：dsh 原生规范 = 目录式 SKILL.md + YAML frontmatter（`name`/`description` 必需，`description` 写"Use when …"触发条件；可选 `user-invocable` 默认 true、`disable-model-invocation` 默认 false）；发现路径含项目级 `{projectRoot}/.dsh/skills/`。见 [skill.md](skill.md)。

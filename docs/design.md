# DSH 插件测试 Agent 设计方案

- 版本：v0.8（草案）
- 日期：2026-09-01
- 状态：待评审
- 依赖调研：[docs/research-ecosystem.md](research-ecosystem.md)

## 1. 背景与动机

DeepSeek Harness（`dsh`）是 DeepSeek 官方开源的 agent harness，架构为 "everything-is-a-plugin"（基于 Cordis 框架）。插件生态现状（详见调研文档）：

1. **插件即 npm 包**：包在 `package.json` 声明 `dsh.bundle.patch` 字段即可被 `dsh plugin add` 安装，安装过程是 pnpm 转发，**无签名、无审核、无沙箱**，插件代码以用户完整权限运行。
2. **没有官方市场**：事实上的货架是 GitHub `dsh-plugin` 话题（约 12,900 个仓库），社区精选列表 awesome-dsh-plugin 明确声明"收录 ≠ 安全评审"；第三方市场插件 dsh-market 只做分发不做验收。

**结论：生态缺一个自动化的"插件验收"环节。** 本项目做一个 DSH 插件测试 Agent，对任意插件包自动完成安装验证、加载验证、行为一致性与安全审计，产出结构化报告。

## 2. 目标与非目标

### 目标

对输入的一个 DSH 插件（npm 包名 / git 仓库 / 本地路径），自动化产出一份可复现的测试报告，覆盖：

| #  | 维度                    | 回答的问题                                                    |
| -- | ----------------------- | ------------------------------------------------------------- |
| L1 | 可安装性 Install        | README 声明的每条安装路径（npm / git / 本地）在干净 profile 里逐一能否成功？ |
| L2 | 可加载性 Load           | 真实 Loader 组合能否启动？服务接线是否报错？                  |
| L3 | 行为一致性 Behavior     | 插件的实际行为与它宣称的能力是否一致？                        |
| L4 | 安全与代码审计 Security | 风险模式（凭据外传、越权 hook、注入）、依赖漏洞、许可证合规？ |
| L5 | 兼容性 Compat           | 对 dsh 版本、平台（Windows/macOS/Linux）的兼容面如何？        |

### 非目标

- 不做插件分发/市场产品（那是 dsh-market 的事）。
- 不替代人工代码审计——本 Agent 是**初筛**，给出"需要人工看哪里"的指路。
- 不测试 DSH 核心本身。

## 3. 设计原则

沿用 dsh 官方测试哲学（`deepseek-harness/docs/testing.md`），这是我们最大的方法论资产：

1. **Verify the world, not the self-report**：所有断言通过外部观测（重读文件系统、检查网络出口、检查注册表状态）完成，绝不采信插件自己的输出文本作为通过依据。**取证从宿主自身产物出发**（首页 HTML、组合树 dump、pnpm-lock），不猜内部路径——PoC-001 中 4 个猜测的模块端点全部 404，真实路径 `/plugins/<name>/client.js` 是从首页 HTML 提取的。
2. **真实入口路径**：用真实 `dsh` bin + 真实 Loader 组合启动插件（等价于官方 `loader-smoke` 的做法），不手搭测试 ctx。
3. **无 key 可复现优先**：默认用 `llm-replay` / `llm-mock-server` 驱动模型边界，保证报告可复现、CI 可跑；真实模型冒烟作为可选的附加层。
4. **插件代码从不在宿主执行（硬不变量，无降级）**：动态执行只发生在 Linux 容器或 Windows Sandbox 内；静态审计、观测与报告渲染才在宿主。必须假设插件是恶意的（见 §8 风险）。

## 4. 总体架构

六步流水线 + 打回式收敛。AI 与代码的分工由接口钉死：**AI 只在 S1/S3/S6 三步工作，产出固定格式的 meta 文件；S2/S4/S5 全部确定性代码执行**。每一步是 workflow 的一个 gate：上一步产物落盘并通过 schema 校验，下一步才允许启动（"每一步都执行到"由编排器保证，不靠 agent 自觉）。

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

### 4.1 S1 理解（AI）→ profile.meta

- AI 读 README + 源码，以官方扩展点语义为参照系（`ctx.tools.register`、slots、settings namespace、`connection.rpc`、hook 协议）。
- 产出 `profile.meta`（固定格式，v0 草案）：`entry`（host/client 入口）、`capabilities`（tools〔含 schema〕/hooks/skills/mcp/ui.slots/rpc）、`surfaces`（network/childProcess/fs/credentials 调用面）、`claims[]`（每条带 source 行号）、`platformBranches`。
- gate：schema 校验 + claims 逐条带 source；校验失败打回重做。M2 形态：由开发侧 agent 人工产出 meta，CLI 执行同一 schema 校验——gate 已生效。

### 4.2 S2 静态扫描（代码触发 lint）

- 纯代码触发，不经过 AI：oxlint/eslint 安全规则集、`npm audit` / osv-scanner、licensee、ts-morph 风险模式（网络出口、`child_process`/eval、凭据文件访问、hook 静默放行、Config schema 不一致）。
- 结果直接进结果池；一般缺陷只出"人工复核指路"，不参与判定。

### 4.3 S3 用例生成（AI）→ testcases.meta

三类用例，AI 产 meta（数据），不直接产测试代码：

| 类别 | 内容 | oracle 来源 |
| --- | --- | --- |
| `install` | 通道（npm/git/file）× 期望结果 | README 安装章节 |
| `web` | slot 渲染、交互、RPC 链路、分发字节一致性 | README 行号 / 源码行号 |
| `unit` | tool 调用、hook 触发、纯函数、schema 边界 | 源码行号 / schemastery schema |

- **oracleSource 强制**：每条断言必须带来源（README 行号或代码行号）——无来源的断言不允许进入 meta（S3 gate）。这是幻觉 oracle 的护栏。
- 结构性用例（存在性/可调用/不崩/schema 边界）可由代码从 profile.meta 直接推导补全（模板库），AI 负责语义 oracle 与组合场景。

### 4.4 S4 环境管理（代码）

- 决策表输入：安装方式（npm/git/file → 是否需要构建原生依赖）、用例需求（`needsBrowser`）、`platformBranches`（osMatrix）、通道可用性。
- 决策表输出 `env.json`：linux → docker 镜像（`dsh-test-env`）；windows → Sandbox（不可用记 skipped）；**宿主不在选项里（D8 硬约束，决策表无此分支）**。
- 环境不可用 → 用例记 skipped，不降级、不回退。

### 4.5 S5 测试代码生成 + 执行（代码）

- **生成**：testcases.meta 的用例 kind → 测试模板（Playwright spec / vitest 单元）→ 测试文件落盘 `runs/<run-id>/tests/`（可复跑、可审查）。meta 是 AI→代码的唯一接口，测试文件是 meta 的派生物。
- **执行**：env.json 指定通道内运行；沿用已验证约定——`npm view` 秒级探测、profile 名语义（UI 插件装进名为 `web` 的 profile）、`--port 0 --no-open`、pnpm-lock 读 resolved commit、`node_modules` 挂载深度、pnpm pin 11.21（见 §10 M2 行）。
- **正交仪器**全程开（独立于测试结论）：网络阻断代理（记录外联目标）、文件快照 diff、hook 观测、宿主污染检查（不变量断言，任何写入即全局 fail）。
- 模型边界默认无 key：llm-replay / llm-mock-server；会话内容用 fixtures 造数据。

### 4.6 S6 准出/打回（AI）→ 报告

- 评审输入：S5 results + testcases.meta + S1 claims + S2 静态结果。
- **准出**：全部用例 pass ∨ 失败已归因 plugin-defect（**必须引用 oracleSource 证据**）∨ 达迭代上限（默认 3 轮）。
- **打回路由**：test-bug → S3（改 testcases.meta 重生成重跑）；env-issue → S4；理解错误（声明抽错/画像失实）→ S1。
- **护栏**：无 oracleSource 的失败不得归因 plugin-defect——降级 needs-human-review。
- loop 只迭代测试与 meta，**永不修改被测插件**；断言只许收紧或修正错误、禁止弱化，每次打回在 loop 轨迹留痕。
- verdict 由规则引擎计算（§6），AI 的归因是带 trace 的建议，不直接产生 pass/fail。

### 4.7 Workflow 执行保证（gate 机制）

- `run.json`：步骤状态机（pending/running/done/blocked/failed）+ 每步产物文件与 hash + 时间戳。
- **顺序强制**：S(n) 启动前必须校验 S(n-1) 产物存在且过 schema——步骤不可跳过、不可乱序。
- **幂等续跑**：每步产物落盘，打回只重跑受影响步骤及其下游（loop 回 S3 不重做 S1/S2）。
- 渐进自动化：M2 的 AI 步骤 = 人工产出 meta + CLI 校验 gate；后续 LLM 接管"谁写 meta"，gate 不变。

## 5. 关键技术决策

| #  | 决策                                                                                                                                                                                             | 理由                                                                                                                               |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| D1 | 复用官方`packages/test-support/*` 六件套（loader-smoke、llm-mock-server、llm-replay、session-snapshot 等）                                                                                     | 它们就是官方"测一个真实组合"的答案，自己重写等于对抗 Loader 的所有细节                                                             |
| D2 | 用 TypeScript 实现，跑在 dsh 的 Node 运行时约定上                                                                                                                                                | 与 SDK/test-support 同语言，类型直接对上                                                                                           |
| D3 | 每个用例必须声明"证据来源"（registry 查询 / fs diff / 代理日志 / session 事件），不接受"agent 说它做完了"                                                                                        | 官方 testing.md 的核心原则，防作弊式通过                                                                                           |
| D4 | 版本 pin：每个 run 记录`dsh` 版本、pnpm 版本、Node 版本、插件解析到的确切版本（resolved commit 从 profile 的 pnpm-lock.yaml 读取）；报告按 (插件, dsh版本) 二元组组织                                                                               | dsh 处于 developer preview，破坏性变更是常态                                                                                       |
| D5 | 高度关注系统兼容性                                                                                                                                                                               | 生态里 WSL/Windows 兼容是重灾区（awesome list 有专门分类）                                                                         |
| D6 | 恶意插件假设：动态执行一律在可丢弃环境（M2 起动态执行只发生在 Linux 容器或 Windows Sandbox 内——容器隔离前置，见 D9；宿主不执行插件代码，无降级路径）                                                                                                   | 测试机上有真实凭据，这是硬约束（见 §8）                                                                                           |
| D7 | 静态代码审计以自研 TS AST 规则为主体；依赖漏洞用`npm audit` / osv-scanner，许可证用 licensee，一般缺陷用 oxlint/eslint（仅提示）；不引入 Sonar 类通用重型 SAST，Semgrep 留待 M4 容器化阶段评估 | DSH 扩展模型是通用规则库里不存在的概念，规则必须自研；被测对象是小体量插件包，重型平台投入产出比不成立；Semgrep 原生不支持 Windows |
| D8 | 执行环境不变量：插件代码一律**不在宿主执行**，动态执行只有两个通道——Linux 容器（批量默认，M2 起）与 Windows Sandbox（Windows leg）；通道不可用时对应检查记 skipped，**无宿主降级、无回退路径**；报告 meta 记录本次 run 的执行通道；宿主污染检查（对真实 `~/.dsh` 与敏感目录快照 diff）保留为不变量断言，任何写入即全局 fail | PoC-001 历史上以 DSH_HOME 隔离在宿主跑通过，属本决策前的一次性行为；测试机为 Administrator 账户，实践证明软隔离只能当临时措施，不能当制度 |
| D9 | 隔离与平台验证正交：Linux 容器承担安全隔离与 Linux leg（M2 起，不等 M3）；Windows 语义验证（PowerShell、node-pty、路径等）默认在 **Windows Sandbox** 内执行（一次性内核级隔离环境，2026-09-01 已启用、待重启生效），Sandbox 不可用则记 skipped——宿主直跑被 D8 禁止，CI 用 windows runner；**Windows 容器 spike 砍掉**——Sandbox 以真实客户端 Windows 语义覆盖其用途，且无 build 匹配与引擎互斥问题 | Linux 容器内没有 Windows 语义（实测 node:24-alpine 无 PowerShell）；Sandbox 冷启动 30–60s，只做低流量 Windows leg，不承载生态批量测试；批量隔离仍靠 Linux 容器并发 |
| D10 | meta 是 AI→代码的唯一接口：S1/S3 的 AI 输出固定格式 meta 文件（schema 校验为 gate），S5 由代码从 meta 生成测试文件（落盘 `runs/<run-id>/tests/`，可复跑可审查）；分工铁律——**LLM 产 meta 与归因，确定性工具产事实，规则引擎产判定，LLM 永不直接产生 pass/fail** | 判定可复现与防作弊（D3）；AI 输出是可 schema 校验的数据与可审查的归因，不是结论本身；测试文件是 meta 的派生物，双层可审查 |
| D11 | 打回式收敛纪律：loop 只打回对应步骤（test-bug→S3、env-issue→S4、理解错误→S1），**永不修改被测插件**；断言只许收紧或修正错误、禁止弱化，每次打回留痕；准出 = 全 pass ∨ 失败已归因 plugin-defect（**必须引用 oracleSource**）∨ 迭代上限（默认 3 轮）；无 oracleSource 的失败不得归因 plugin-defect | 防止"为绿而绿"的测试漂移与对被测物的越界改动；oracleSource 护栏阻断幻觉 oracle 被误判为插件缺陷；上限防振荡，未归因失败诚实升级为 needs-human-review |

## 6. 报告格式（草案）

```jsonc
// report.json 顶层 schema（v0）
{
  "meta": {
    "plugin": "npm:@scope/dsh-xxx | git+https://... | file:...",
    "resolvedVersion": "1.2.3",
    "dshVersion": "0.x.y",
    "platform": "win32-x64",
    "timestamp": "2026-08-31T12:00:00Z",
    "agentVersion": "0.1.0"
  },
  "claims": [                       // Planner 抽取的声明
    { "id": "c1", "text": "提供 /todo 工具", "source": "README.md#L12" }
  ],
  "results": [
    {
      "layer": "install | load | behavior | security | compat",
      "claimId": "c1",              // 可为空（纯技术性检查）
      "status": "pass | fail | warn | error | skipped",
      "evidence": [ { "type": "registry-query | fs-diff | net-log | session-event | stderr | static-scan", "detail": "..." } ],
      "notes": "人工复核指路，如 src/hook.ts:42"
    }
  ],
  "pipeline": [                     // workflow gate 轨迹（§4.7）
    { "step": "S1", "status": "done", "artifact": "profile.meta", "at": "..." }
  ],
  "testSuites": [                   // S5 生成的测试代码 + 执行结果
    { "kind": "playwright | unit | composition | static-rules", "path": "runs/<id>/tests/...", "passed": 3, "failed": 1 }
  ],
  "loop": {                         // ④ 收敛循环轨迹
    "iterations": 2,
    "trace": [ { "round": 1, "attribution": "test-bug | plugin-defect | env-issue", "change": "修正对 dsh API 的误解", "evidence": "..." } ]
  },
  "summary": { "pass": 3, "fail": 1, "warn": 2 },
  "verdict": "pass | fail | needs-human-review"
}
```

判定规则要点：

- L1：README 声明的**所有**安装路径均失败 → verdict = fail；仅部分路径失败 → 对应 claim 记 fail，verdict 上限 needs-human-review（PoC-001：npm 404 但 GitHub 路径可用，不因单路径判死）。
- L2 任何 error → verdict = fail（加载不了没有讨论空间）。
- 静态+动态任一命中高危模式（凭据外传、hook 静默放行 shell）→ verdict = fail，即使行为声明全部 pass。
- 依赖存在高危已知漏洞（CVE）→ verdict = fail；许可证冲突 → warn；一般代码缺陷不参与判定，仅进"人工复核指路"。
- 声明无法验证（没有可执行的对应用例）→ warn + needs-human-review，**不允许默认 pass**。

## 7. 仓库规划

```
docs/            设计、调研、决策记录
src/
  workflow/      run.json 状态机 + gate 校验（顺序强制、幂等续跑，§4.7）
  s1-comprehend/ profile.meta schema 校验（AI 产、代码验）
  s2-static/     lint/audit/licensee/AST 风险规则触发
  s3-author/     testcases.meta schema 校验 + 结构性用例推导（模板库）
  s4-env/        环境决策表 → env.json
  s5-execute/    meta → 测试文件生成 + 容器/Sandbox 执行 + 正交仪器
  s6-review/     准出/打回评审辅助 + 归因轨迹
  report/        report.json/md 渲染
fixtures/        测试夹具插件（含故意的"坏插件"，用于自测规则与打回）
runs/<run-id>/   持久化产物：meta/、tests/、logs/、results.json、report.*
```

## 8. 风险与开放问题

1. **测试 Agent 自身被恶意插件攻击**（最高优先级）。本地动态执行期凭据暴露面必须压到零：临时 HOME、网络默认阻断、敏感目录挂空。M3 起迁入容器/VM（Windows 上优先考虑 WSL2 + 网络命名空间，或 Dev Container）。PoC-001 确认现状隔离仅为 D8 的 L1，且测试机为 Administrator 账户——**容器化（M2）之前不进行任何新的动态执行（PoC-001 属决策前历史）；之后，动态执行仅在 Linux 容器或 Windows Sandbox 内，宿主执行插件代码为禁止项（D8 不变量，无降级）**。
2. **dsh 破坏性变更**：developer preview 阶段 Loader/SDK 接口会漂移。对策：版本矩阵跑在 CI 上，上游发版时 fixtures 全量回归，报告里显式标注适配的 dsh 版本区间。
3. **声明抽取的可靠性**：README 宣传与真实能力可能严重不符（这正是要测的东西），Planner 抽取本身也可能幻觉。对策：每条 claim 必须带 source 引用；抽取与判定分离，判定只看证据。
4. **"行为一致"判定的颗粒度**：UI 类插件（生态里最大类）难以程序化断言视觉行为。M1 先覆盖非 UI 插件（tools/hooks/skills/MCP），UI 插件降级为"加载 + 声明的注册项存在性"检查，视觉验证后续接浏览器截图比对。浏览器阶段造会话内容用 session fixtures / llm-replay 保持无 key——PoC-001 确认无 API key 不阻塞 L1–L3 降级检查，但会话里没有 assistant 消息时单条按钮无从渲染，造数据是视觉验证的前置。

## 9. 里程碑

| 里程碑      | 内容                                                                 | 验收                      |
| ----------- | -------------------------------------------------------------------- | ------------------------- |
| M0 调研     | 生态 + 源码调研，本方案                                              | 已完成                    |
| M1 PoC      | 手选真实插件手动跑通 L1→L3 全链路                                  | **已完成**（2026-09-01，dsh-read-aloud，见 [runs/poc-001-dsh-read-aloud/report.md](../runs/poc-001-dsh-read-aloud/report.md)） |
| M2 自动化   | S4/S5/S6 骨架已跑通（m2-001，linux-container 通道）；S1/S3 meta 格式与 gate 校验落地；LLM 接管 S1/S3；批量跑 3~5 个真实插件 | 一条命令出报告；陌生插件仅在容器内动态执行 |
| M3 安全审计 | S2 静态规则库补全 + 网络/文件仪器 + 恶意 fixtures 自测；S4 扩展 Windows Sandbox 通道（.wsb + bootstrap） | 对已知坏插件给出 fail     |
| M4 规模化   | dsh 版本矩阵（三 leg：Linux 容器、Windows Sandbox、CI windows runner）、对接 awesome list 收录流程 | CI 定时跑生态抽样         |

## 10. 实测反哺记录

设计规则不凭空定，每条修订对应一次实测证据：

| 来源 | 发现 | 落点 |
|------|------|------|
| PoC-001 | npm 安装路径 404 但插件经 GitHub 可装可跑——"L1 任何 error → fail"会误伤 | §6 判定规则细化、§2 L1 改为路径矩阵 |
| PoC-001 | `dsh web` 不接受 `--profile` 覆盖，web 是 profile 名语义 | §4.2 Runner profile 语义约定 |
| PoC-001 | pnpm 将 `github:` 解析为 codeload tarball，lockfile 含确切 commit | §4.2 版本 pin 落地、D4 |
| PoC-001 | 4 个猜测的模块端点 404，真实路径从首页 HTML 提取；客户端模块可逐字节 diff | §3 原则 1 取证方式、§4.3 外部观测原语 |
| PoC-001 | settings 命名空间无落盘痕迹（懒写入），浏览器侧证据缺失 | §4.3 needs-browser 清单、§8.4 |
| PoC-001 | 全程以宿主完整权限 + Administrator 账户运行插件代码 | D8 隔离等级阶梯、§8.1 |
| PoC-001 | 无 API key 不阻塞 UI 插件 L1–L3 降级检查 | §8.4 造数据前置说明，原则 3 得到验证 |
| 用户决策 + Docker 实测 2026-09-01 | 容器隔离前置（不等 M3）；Linux 容器可隔离但不能验证 Windows 语义；Windows 容器受 Containers 功能未启、build 26200 无匹配镜像、引擎互斥三重约束；docker.io 直连不通需走国内镜像源 | D6/D8 修订、新增 D9、M2 容器化、M4 调整 |
| 用户决策 + Sandbox 启用 2026-09-01 | Windows Sandbox 获批启用（重启后生效）——Windows leg 主线改为 Sandbox，宿主直跑降级（软隔离清单），Windows 容器 spike 砍掉 | D9 修订、§4.2 软隔离清单、M3/M4 调整 |
| 用户决策 2026-09-01（二次） | 宿主直跑从"降级方案"改为**禁止项**：插件代码一律不在宿主执行，无回退路径，通道不可用记 skipped | D6/D8/D9 修订、原则 4 升级为硬不变量、§4.2/§8.1 更新 |
| 用户定义四阶段模型 2026-09-01 | 理解 → 用例生成 → 执行 → 收敛循环后出报告：测试代码升级为一等产物（Playwright + 按插件性质的单元测试），执行结果与用例迭代收敛才出报告——取代单程 Planner→Runner→Auditor | §4 重构为四阶段、新增 D10/D11、§6/§7/§9 更新 |
| 用户重定义管线 2026-09-01（二次） | 六步流水线（S1 理解 / S2 静态扫描 / S3 用例生成 / S4 环境管理 / S5 生成执行 / S6 准出打回）：AI 钉死在 S1/S3/S6 且产出固定格式 meta 文件；S2/S4/S5 全代码化（S4 环境决策确认可代码化）；workflow gate 保证每步执行到 | §4 重构为六步、D10/D11 修订（meta 接口 + oracleSource 护栏）、§6/§7/§9 更新 |
| M2 首跑（m2-001） | 三轮收敛的实测知识：①容器内 pnpm ≥11.22 默认拦截构建脚本，须 pin 11.21；②npmmirror 未收录 playwright 1.49 起的 chromium-headless-shell 分卷，浏览器 pin 1.47 线；③client.js 的 style 注入晚于 domcontentloaded，断言须 networkidle+轮询；④Git Bash 会改写 `-e VAR=/path` 参数，诊断容器问题须 MSYS_NO_PATHCONV=1 | docker/Dockerfile 注释、docker/versions.json、container/runner.mjs、runs/m2-001/attribution.json |

## 11. 参考

- 上游仓库：https://github.com/deepseek-ai/deepseek-harness （本仓库 `deepseek-harness/` 目录为本地参考快照，已 gitignore）
- 官方测试哲学：`deepseek-harness/docs/testing.md`
- 插件开发权威参考：`deepseek-harness/docs/cookbook/extension-cookbook.md`
- CLI 插件安装实现：`deepseek-harness/apps/cli/src/plugin.ts`
- 生态调研：[docs/research-ecosystem.md](research-ecosystem.md)

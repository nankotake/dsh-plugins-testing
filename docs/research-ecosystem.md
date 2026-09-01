# DSH 插件生态调研记录

- 日期：2026-08-31
- 性质：设计方案（[design.md](design.md)）的事实依据存档，数据为调研时点快照。

## 1. DeepSeek Harness（dsh）本体

- 仓库：https://github.com/deepseek-ai/deepseek-harness ，"Everything is a Plugin."
- 2026-08-13 创建，developer preview，TypeScript，MIT，~205k star / ~24k fork。
- 基于 vendored Cordis 框架（服务 + ctx + cordis.yml 组合文件），服务可用性驱动插件激活，支持 `patchReload: live` 热重载。
- 运行：`npx @deepseek-ai/dsh web`（Web UI 默认 http://127.0.0.1:3080），另有 headless / SDK / ACP 模式。
- monorepo 60+ packages；apps 为 `cli`、`web`。官方文档：https://deepseek-harness.github.io/deepseek-harness/

## 2. 插件机制（与 Claude Code 式 manifest 体系不同）

- **插件 = npm 包**（ESM），导出 `name` / `inject`（依赖的 ctx 服务键）/ `Config`（schemastery schema）/ `apply(ctx, config)`。示例：`packages/todo/tool-todo/src/index.ts`。
- 包在 `package.json` 声明 **`dsh.bundle.patch`** → 指向 `cordis.patch.yml` → 成为可安装 bundle 层。
- 能力形态：tools、hooks（waterfall 拦截）、skills（SKILL.md）、MCP、Web UI 扩展、LLM provider adapter、agent preset。
- **安装 = pnpm 转发**：`dsh plugin --profile <name> add <包>`（支持 npm / git / file:），实现见 `apps/cli/src/plugin.ts`。无签名、无审核、无沙箱，安全校验仅 pnpm build-script allowlist 提示。
- 插件可见性：`packages/host/plugin-inventory` 把 Loader 树暴露给客户端。
- （PoC-001 实测补充）`dsh web` 等启动命令是 **profile 名语义**（`web` 即 `--profile web`），不接受 `--profile` 覆盖；自定义 profile 的插件要装进同名 profile 再启动。
- （PoC-001 实测补充）pnpm 将 `github:owner/repo` 解析为 **codeload tarball**（不走 git clone），lockfile 记录确切 commit 与完整性摘要。

## 3. 市场格局（无官方市场，社区自治）

| 角色 | 项目 | 规模/说明 |
|------|------|----------|
| 事实货架 | GitHub topic `dsh-plugin` | ~12,903 仓库（含大量蹭话题者） |
| 人工精选 | awesome-dsh-plugin/awesome-dsh-plugin | ~13.8k star，站点 awesome-dsh-plugin.com；收录标准仅"装得上/描述属实/分类对/在维护"，**明确不做安全评审**；页首警告插件以用户权限运行 |
| 市场插件 | dsh-market/dsh-market | 装进 DSH 设置页的插件浏览器（搜索/一键装/升级/主题），多个第三方桌面客户端内置 |
| Agent 找插件 | awesome-dsh-plugin/dsh-find-plugin | 让 agent 自己检索推荐插件 |
| 聚合分发 | zhu1090093659/dsh-web | "创意工坊"聚合生态 |

插件类别（awesome list 分 24 类）：UI 增强（最大类）、memory、vision、browser & web、skills、workflow、git & review、通知、安全 & 权限、Windows/WSL 互操作等。

## 4. 生态质量问题（测试 Agent 的需求论据）

- 描述夸大无校验（人工核对不可规模化）。
- 已出现越狱类插件（如 "破甲" dsh-infinite-gen-3）。
- 出现自动从对话收集密钥/手机号/地址的插件（如 chicheng-quickinput，明示"auto-collected from conversations"）。
- WSL/Windows 兼容是重灾区（独立分类存在即为信号）。

## 5. 官方测试基建（可直接复用的地基）

`packages/test-support/` 六件套：

| 包 | 作用 |
|---|------|
| `loader-smoke` | 隔离临时目录 + 真实 bin + cordis.yml 走真实 Loader 组合；`runFixtureTurn` 驱动一轮任务返回最终文本与 token 用量 |
| `agent-loop-testkit` | agent loop 测试具 |
| `llm-mock-server` | 可脚本化 OpenAI 兼容 mock/故障服务器 |
| `llm-replay` | 无 key 回放录制的模型流 |
| `session-snapshot` | 录制 session.jsonl 作为预期结果回放比对 |
| `client-runtime` | 客户端运行时 |

其他资产：

- **SDK**（`packages/sdk/`）：JSON-RPC 协议 + TS/Python client；`HarnessClient.prompt()` spawn `dsh --profile` 子进程并订阅 session 事件。
- **测试哲学**（`docs/testing.md`）："verify the world, not the self-report"；产品级插件必须真实组合测试（手搭 `ctx.plugin(...)` 不算数）；测发布产物（plain node 跑 `lib/bin.js`）；e2e 自持资源；with-key 冒烟是最高价值测试。
- fixture 插件示例：`apps/cli/tests/fixtures/dsh-badge/`。

## 6. 调研结论

官方不审核、awesome list 只查描述属实、dsh-market 只管分发——**"装得上、加载得动、行为与声明一致、无危险副作用"的自动化验收在生态里完全空缺**，是 DSH 插件测试 Agent 的定位。

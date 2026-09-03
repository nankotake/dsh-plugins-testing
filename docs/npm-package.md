# npm 包形态：dsh-plugin-tester CLI

- 版本：v1.0
- 基座：[design.md](design.md)（六步流水线、共享不变量、meta 契约、报告 schema、实测知识——本文不再重复）

## 1. 定位

**确定性引擎 + 全部 gate**。npm 包是六步流水线中所有代码步骤（S2/S4/S5）的执行器和所有 gate（meta schema 校验、步骤顺序强制、verdict 规则）的载体。

- **AI 是可选外挂，不是依赖**：S1/S3 的 meta（profile.meta / testcases.meta）可以三种方式提供——人工编写、包内置 LLM 接入自动生成（OpenAI 兼容 URL/key 配置，见 §8）、或 skill 形态下的 agent 生成（见 [skill.md](skill.md)）。CLI 只负责 schema 校验（gate）；未配置 LLM 时所有核心功能照常。
- **目标用户**：生态维护者（awesome list 收录准入流水线）、CI 定时批量跑、插件作者自测。共同诉求是**可复现、无人值守**。
- **运行要求**：Node ≥ 22.19（或 ≥ 24）；Docker（动态执行硬依赖——无 Docker 时仅 S2 静态扫描可用，动态用例按 D8 记 skipped，绝不落宿主）。

## 2. 六步在 CLI 中的形态

| 步骤 | 执行者 | CLI 中的体现 |
|------|--------|--------------|
| S1 理解 | 调用方提供 | `profile.meta` 落盘 case 目录 → `validate` 做 schema gate |
| S2 静态扫描 | **CLI 全自动** | lint/audit/licensee/AST 规则触发，结果入池 |
| S3 用例生成 | 调用方提供 | `testcases.meta` → `validate` gate；结构性用例可由 CLI 从 profile.meta 推导补全（模板库） |
| S4 环境管理 | **CLI 全自动** | 决策表 → env.json |
| S5 生成+执行 | **CLI 全自动** | meta → 测试文件 → docker 容器内执行 + 正交仪器 |
| S6 准出/打回 | 规则引擎自动 verdict；归因由调用方提供（attribution 文件） | `loop` 命令消费归因、重跑、渲染报告 |

## 3. CLI 命令面（v0 设计）

```sh
dsh-plugin-tester init <caseDir>            # 脚手架：meta schema + 空案例 + 示例
dsh-plugin-tester validate <caseDir|runDir> # meta schema 校验（gate，可独立调用）
dsh-plugin-tester run <caseDir> [--run-id]  # 全自动：S2→S5 一条命令，产出 report
dsh-plugin-tester loop <runDir> [--attribution f.json]  # 消费归因、打回重跑、重渲染
dsh-plugin-tester report <runDir>           # 仅重渲染
dsh-plugin-tester step <S2|S4|S5> --run <runDir>  # 步进模式：单步驱动（gate 强制顺序），
                                                  # 供 skill 的 agent 或 CI 分步调用
```

- 步进模式的 gate：`step S(n)` 启动前校验 S(n-1) 产物存在且过 schema——**步骤不可跳过、不可乱序**（workflow 状态机 `run.json`）。
- `run` = `step S2 → S4 → S5 → report` 的编排糖。

## 4. 包结构与发布（对齐 dsh 官方范式）

实测结论（见 design.md §6）：dsh 官方发布包 `@deepseek-ai/dsh` 的范式是 `bin` 指向打包产物、`files` 收窄、engines 双版本线。本包对齐：

```jsonc
{
  "name": "dsh-plugin-tester",          // 或 scope 化 "@dsh-tester/cli"
  "version": "0.1.0",
  "type": "module",
  "bin": { "dsh-plugin-tester": "lib/cli.js" },
  "files": ["lib/", "schemas/", "templates/"],   // schemas = 两个 meta 的 JSON Schema；templates = 用例模板库
  "engines": { "node": "^22.19.0 || >=24.0.0" }, // 对齐 dsh 官方
  "dependencies": { "ts-morph": "...", "playwright-core": "...", "licensee-ish": "..." },
  "peerDependencies": { "playwright": "^1.47.2" } // 浏览器二进制由镜像提供，宿主仅协议层
}
```

- **Docker 依赖的处理**：不作为 npm 依赖（不可能），作为运行时前置检查——`run/step` 启动时 `docker info` 探测，失败则动态用例记 skipped 并在报告 limitations 写明。
- **镜像策略**：`docker/` 目录随包发布（Dockerfile + versions.json），首次运行 `docker build`（用户侧走自己的镜像源配置；包内默认源可被配置覆盖）。

## 5. 配置

优先级：CLI 参数 > 环境变量 > `.dsh-plugin-tester.json`（cwd）> 内置默认。

| 配置 | 默认 | 说明 |
|------|------|------|
| `registryMirror` | 官方 | npm registry 镜像（容器内 npm） |
| `baseImageMirror` | daocloud | 基础镜像源（国内网络实测必需） |
| `playwrightDownloadHost` | npmmirror | Chromium 下载源 |
| `dshVersion` | latest | 被测 dsh 版本（版本矩阵的维度） |
| `channels` | `["linux-container"]` | 通道开关（windows-sandbox 就绪后加入） |
| `maxLoopRounds` | 3 | 迭代上限 |
| `pnpmVersion` | 11.21.0 | 见 design.md §5 实测知识 3 |
| `llm.baseUrl` / `llm.apiKey` / `llm.model` | 未配置 | 可选 LLM 接入（OpenAI 兼容），见 §8 |

## 6. CI 集成

```yaml
# .github/workflows/dsh-plugin-test.yml
- run: npx dsh-plugin-tester init cases/my-plugin
- run: |  # S1/S3：外部 LLM 或人工产出 meta（CI 里典型做法：LLM 生成 + 人审 PR）
    <生成 profile.meta / testcases.meta>
- run: npx dsh-plugin-tester run cases/my-plugin --run-id ci-${{ github.run_id }}
- uses: actions/upload-artifact@v4
  with: { path: runs/ci-*/report.md }
```

- Linux runner 直接可用；Windows leg 等 Sandbox 通道（M3）。
- 报告 artifacts 按 (插件, dsh版本) 二元组归档（D4）。

## 7. 自测（工具测自己）

`fixtures/` 中的"坏插件"是 CLI 的回归资产：

- 故意含凭据外传/hook 静默放行/描述失实的最小插件 → 断言 S2 规则命中、S6 判 fail；
- 无声明的合法插件 → 断言结构覆盖完整、无 oracleSource 用例被 S3 gate 拒绝；
- 每次发包前 `fixtures` 全量过一遍（对齐上游"testing is the product"的纪律）。

## 8. AI 接入（可选）：URL / API 配置

S1（理解）/ S3（用例生成）/ S6（归因辅助）可由包内置的 LLM 调用完成——面向"CI 无人值守、但没有 agent harness"的场景。设计原则：**可选、模型无关、key 永不进容器、永不进报告**。

### 配置项

| 配置 | 环境变量 | 说明 |
|------|----------|------|
| `llm.baseUrl` | `DPT_LLM_BASE_URL` | OpenAI 兼容 chat-completions 根地址（`https://api.deepseek.com/v1`、`https://open.bigmodel.cn/api/paas/v4`、自建代理均可） |
| `llm.apiKey` | `DPT_LLM_API_KEY` | 密钥；仅存在于宿主编排进程内存 |
| `llm.model` | `DPT_LLM_MODEL` | 模型名（如 `deepseek-chat`） |
| `llm.maxInputChars` | — | 单次调用注入的插件内容上限（超长源码截断 + 告警，防撑爆上下文） |

优先级沿用 §5（CLI 参数 > 环境变量 > 配置文件）。**未配置时**：S1/S3 记 blocked 并提示"提供 meta 或配置 LLM"，S2 照常执行——核心功能永不依赖 LLM 可用性。

### 安全边界

- **key 永不进容器**：LLM 只在宿主编排侧使用（S1/S3 产 meta、S6 归因）；S5 的容器执行接触不到 env 白名单之外的任何变量（D8 既有机制）。
- **key 永不进报告**：report / results / meta 落盘前过滤；run.json 只记 `llm: { configured: true, baseUrl, model }`，不记 key。
- **prompt 模板随包发布**（`templates/prompts/`）：可审查、可覆盖；插件内容注入 prompt 时按"数据非指令"包裹（与 skill 的第一规则同源）。

### 与 skill 形态的对比

| | npm 包内置 LLM | skill（agent） |
|---|---|---|
| 模型来源 | 用户配 URL / key（OpenAI 兼容） | harness 自带（dsh provider / Claude 订阅） |
| 适合场景 | CI 无人值守、无 agent harness | 交互式使用 |
| 产出 | 同一格式 meta，同一 gate 与流程 | 同 |

换的只是"谁写 meta"，流程与 gate 完全一致。

## 9. 路线图

| 里程碑 | 内容 | 现状 |
|--------|------|------|
| 已完成 | S4/S5/S6 骨架 + 容器通道 + dsh-read-aloud 试点（8 pass / 1 fail，loop 三轮收敛） | m2-001 |
| 近期 | 两个 meta 的 JSON Schema + `validate` gate 实体化；`step` 步进模式；模板库泛化（6 类扩展点 × 测试范式） | 待做 |
| 中期 | 批量跑 3~5 个真实插件验证泛化；配置体系；LLM 接入（OpenAI 兼容 URL/key，§8）；CI 示例仓库 | 待做 |
| 发布 | npm publish 0.1.0（含 fixtures 自测通过） | 待做 |

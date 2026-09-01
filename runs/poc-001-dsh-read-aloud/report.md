# PoC-001 测试报告：dsh-read-aloud

- 日期：2026-09-01
- 结论：**needs-human-review**（9 pass / 1 fail / 1 warn / 1 skipped）
- 被测物：[nankotake/dsh-read-aloud](https://github.com/nankotake/dsh-read-aloud) v0.1.0（commit `eba9e3f`）——Web UI 朗读插件（浏览器语音合成，单条朗读 + 全对话朗读）
- 测试环境：dsh 0.1.1-rc.2（npm 发布版，全局安装）· win32-x64 · Node v24.19.0 · pnpm 11.21.0 · 隔离 `DSH_HOME`（未触碰本机真实 profile）
- 执行方式：M1 人工 PoC——Planner/Runner/Auditor 三角色由人工逐步执行，本报告即设计方案 M1 里程碑的验收物

## 一句话结论

插件代码质量好、安全面干净、声明与实现基本一致；**唯一硬伤是 README 首选安装路径（npm）没有发包，装不上**。GitHub 安装路径可用，装上后加载、组合、客户端分发全部正常。

## L1 安装

| 路径 | 结果 | 证据 |
|------|------|------|
| npm（README 首选，`dsh plugin --profile web add dsh-read-aloud`） | **FAIL** | `npm view` E404；pnpm 报 "dsh-read-aloud is not in the npm registry" |
| GitHub（`github:nankotake/dsh-read-aloud`） | PASS | pnpm 解析为 codeload tarball `eba9e3f`（v0.1.0），10 个 peerDependencies 全部满足；profile 的 `dsh.profile.bundles` 自动追加插件层，bundle 对账机制正常 |

**人工复核指路**：`npm publish` 或修改 README 安装章节（README.md L28–L36）——二选一，属作者决策。

## L2 加载

- `dsh --profile web --dump-config`：组合树末尾出现 `# == dsh-read-aloud` 层，insert 正确。
- `dsh web --port 0 --no-open`：启动零报错，服务监听 `127.0.0.1:51445`，`GET /` → 200。

## L3 行为（按设计方案 §8.4，UI 插件降级为"加载 + 注册项存在性"）

- **客户端模块分发**：首页 HTML 两处引用 `/plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b`；拉取该 URL 与安装包 `lib/client.js` **逐字节一致**（diff 验证）——宿主正确解析并服务了 `dsh.client` 入口。
- **三个 slot 注册与 README 一致**（静态对账）：
  - `conversation.chat.assistant-actions` → 单条朗读按钮（c1）
  - `conversation.session.header.actions` → 全对话朗读（c2）
  - `settings.plugin.item`（key `dsh-read-aloud`）→ 设置卡片（c3）
- **声明逐条核验**：朗读内容取自渲染快照、markdown 用渲染器同源 GFM 解析器剥离（c4）；4000 字符句边界分块（c5）；browser/system 双后端（c6）；localStorage 持久化 + 隐私模式回退 + legacy voiceURI 迁移（c8）；两文件扩展缝与文档同源（c9）——全部在代码中属实。

## L4 安全与代码审计（静态层，自研规则人工执行）

- **无网络外联**：`fetch` 仅出现在注释示例；无遥测、无凭据访问（`~/.ssh`、浏览器 profile、credentials 服务、env 敏感键均未触碰）、无 eval/动态加载。
- **命令注入面已封**（README 对应声明属实）：PowerShell 走 `execFile` 不经 shell；消息文本写临时文件、经 `$env:DRA_INPUT` 读取；rate/voice 走环境变量；`windowsHide`。
- **RPC 收口**：`/read-aloud` 限定 `authority: "loopback"`；入参类型校验；backend 白名单式 switch；临时目录 `finally` 清理。
- info 级备注（不扣分）：`-ExecutionPolicy Bypass`（进程级，`-Command` 单行常规做法）；`DRA_VOICE` 传用户自填字符串（`SelectVoice` 失败静默回退）。

## L5 兼容

实测 dsh 0.1.1-rc.2 ≥ 声明的 0.1.0-rc.6，peer 依赖零冲突。平台矩阵本次仅 win32（PowerShell 分支静态确认存在，say/espeak 未测）。

## 未验证项（诚实清单）

1. **设置卡片浏览器渲染**（c3 warn）——需真实浏览器会话，是剩余的主要人工复核项。
2. RPC `/read-aloud` 实际合成出声、按钮播放/暂停/停止的实际交互（需浏览器 + 会话内容）。
3. DEEPSEEK_API_KEY 未设置，未驱动真实模型会话（对本插件不阻塞）。
4. 网络阻断代理未部署（M3 范围）；运行期外联证据缺失，由静态审计结论代偿并在此声明。

## 判定依据

**needs-human-review** 而非 fail：唯一 fail（npm 路径 404）是发布状态/文档问题，不是插件不可安装（GitHub 路径装得上、跑得动），修复动作明确，属作者决策。安全审计干净，无需安全侧人工介入。

## 对设计方案的反哺（designFeedback）

1. §6 判定规则 "L1/L2 任何 error → fail" 颗粒度过粗：本次是 **claim 级失败**（单一安装路径不可用）而非插件不可安装。建议改为："所有可用安装路径均失败才判 L1 fail；单一声明路径失败记 claim fail + verdict 上限 needs-human-review"。
2. evidence 类型需要为安装路径探测补充类型（本次以 `registry-query` 兼容记录 npm registry 状态）。

# 测试报告：dsh-read-aloud

- 结论：**needs-human-review**（存在 claim 级失败或待浏览器验证项（verdict 上限规则，§6 L1））
- 摘要：pass 9 / fail 0 / warn 1 / error 0 / skipped 4
- 执行通道：linux-container · dsh 0.1.1-rc.2 · 2026-09-10T03:39:15.945Z
- 循环：0 轮迭代

## 结果明细

| 层 | 检查 | 状态 | 证据摘要 |
|---|------|------|----------|
| security | s2:license | pass | license=MIT |
| security | s2:risk-patterns | pass | 未命中网络/执行/凭据风险模式（regex-tier） |
| install | install:npm | warn | 预期失败兑现：npm error code E404 |
| install | install:git | pass | 复用 run 目录中已安装的 profile（幂等重跑） |
| install | install:bundle-reconciled | pass | dsh.profile.bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-read-aloud"] |
| load | load:composition | pass | 组合树含 '# == dsh-read-aloud' 层 |
| load | boot:web | pass | dsh web 启动于 127.0.0.1:39369，零报错 |
| load | boot:http-root | pass | GET / → 200，14892 bytes |
| behavior | web:w1 | pass | Chromium 观测到标记 style[data-plugin-css="dsh-read-aloud"] —— 客户端模块已在浏览器执行 |
| behavior | web:w2 | skipped | 标记 data-read-aloud-card 需要视图 "settings"，视图导航未支持——列入 needs-browser 清单 |
| behavior | web:w3 | pass | GET /plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b → 200 text/javascript; charset=utf-8；与安装包 client.js（36694B）逐字节一致 |
| behavior | web:w4 | skipped | RPC 调用需要浏览器内连接上下文（trust fence），模板未支持——列入 needs-browser 清单 |
| behavior | unit:u1 | skipped | client 侧模块（lib/client.js）是浏览器 IIFE（window.__ModuleLoader__.load），无 Node 导出面——列入 needs-browser 清单 |
| behavior | unit:u2 | skipped | 模块可导入但未导出 ReadAloudSettingsSchema——可测性发现：内部逻辑未导出 |

## 探索式测试发现（S5e，隔离环境内真浏览器）

| 区域 | 动作 | 观测 | 判定 |
|------|------|------|------|
| root | 打开 http://127.0.0.1:3080（networkidle） | title="DeepSeek Harness"; 模块执行标记 style[data-plugin-css]=1（01-root.png） | pass |
| settings | DOM 点击 "Settings" → 子页 "Plugins" → 查找设置卡片 | 候选 15 个可点元素，命中并点击（text=Settings aria=-）；data-read-aloud-card = 1（卡片真实渲染 ✓）（02-settings.png） | pass |
| session | 探索会话/新建对话入口（朗读按钮依赖会话内容） | 新建会话类入口 2 个；会话内容需模型生成——当前环境无 API key，朗读按钮/朗读全部/出声验证依赖 fixtures 造数据（M3） | note |
| console | 收集整次探索的页面错误 | 无页面错误 | pass |
| tts-base | 容器内 espeak 底座探针（docker exec：espeak -w /tmp/probe.wav） | espeak 1.48.15 可用并生成 100KB WAV——linux TTS 后端的声音生产底座确认；插件 RPC 链路到真实出声仍依赖浏览器会话（对应 w4）（espeak --version + /tmp/probe.wav (100806B)） | pass |

## 可测性发现（给插件作者的改进建议）
- **unit:u1**：client 侧模块（lib/client.js）是浏览器 IIFE（window.__ModuleLoader__.load），无 Node 导出面——列入 needs-browser 清单 —— 可测性发现：内部纯函数（如 chunkText）未导出，宿主侧无法直接单测；指路：插件可拆出可导出的纯函数模块
- **unit:u2**：模块可导入但未导出 ReadAloudSettingsSchema——可测性发现：内部逻辑未导出 —— 人工复核指路：插件可导出该纯函数/Schema 以支持直接单测

> 机器可读版：report.json；声明的 source 引用与逐条证据见 JSON。
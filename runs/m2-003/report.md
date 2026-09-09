# 测试报告：dsh-read-aloud

- 结论：**needs-human-review**（存在 claim 级失败或待浏览器验证项（verdict 上限规则，§6 L1））
- 摘要：pass 9 / fail 0 / warn 1 / error 0 / skipped 4
- 执行通道：linux-container · dsh 0.1.1-rc.2 · 2026-09-09T09:59:43.068Z
- 循环：0 轮迭代

## 结果明细

| 层 | 检查 | 状态 | 证据摘要 |
|---|------|------|----------|
| security | s2:license | pass | license=MIT |
| security | s2:risk-patterns | pass | 未命中网络/执行/凭据风险模式（regex-tier） |
| install | install:npm | warn | 预期失败兑现：npm error code E404 |
| install | install:git | pass | Progress: resolved 1, reused 0, downloaded 1, added 1, done \| Done in 4.4s using pnpm v11.21.0 |
| install | install:bundle-reconciled | pass | dsh.profile.bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-read-aloud"] |
| load | load:composition | pass | 组合树含 '# == dsh-read-aloud' 层 |
| load | boot:web | pass | dsh web 启动于 127.0.0.1:34277，零报错 |
| load | boot:http-root | pass | GET / → 200，14892 bytes |
| behavior | web:w1 | pass | Chromium 观测到标记 style[data-plugin-css="dsh-read-aloud"] —— 客户端模块已在浏览器执行 |
| behavior | web:w2 | skipped | 标记 data-read-aloud-card 需要视图 "settings"，视图导航未支持——列入 needs-browser 清单 |
| behavior | web:w3 | pass | GET /plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b → 200 text/javascript; charset=utf-8；与安装包 client.js（36694B）逐字节一致 |
| behavior | web:w4 | skipped | RPC 调用需要浏览器内连接上下文（trust fence），模板未支持——列入 needs-browser 清单 |
| behavior | unit:u1 | skipped | client 侧模块（lib/client.js）是浏览器 IIFE（window.__ModuleLoader__.load），无 Node 导出面——列入 needs-browser 清单 |
| behavior | unit:u2 | skipped | 模块可导入但未导出 ReadAloudSettingsSchema——可测性发现：内部逻辑未导出 |

> 机器可读版：report.json；声明的 source 引用与逐条证据见 JSON。
# 测试报告：dsh-read-aloud

- 结论：**needs-human-review**（存在 claim 级失败或待浏览器验证项（verdict 上限规则，§6 L1））
- 摘要：pass 10 / fail 1 / warn 0 / error 0 / skipped 0
- 执行通道：linux-container · dsh 0.1.1-rc.2 · 2026-09-09T09:31:36.574Z
- 循环：0 轮迭代

## 结果明细

| 层 | 检查 | 状态 | 证据摘要 |
|---|------|------|----------|
| security | s2:license | pass | license=MIT |
| security | s2:risk-patterns | pass | 未命中网络/执行/凭据风险模式（regex-tier） |
| install | install:npm-registry | fail | npm view E404：npm error code E404 |
| install | install:github | pass | Progress: resolved 1, reused 0, downloaded 1, added 1, done \| Done in 3m 32.6s using pnpm v11.21.0 |
| install | install:bundle-reconciled | pass | dsh.profile.bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-read-aloud"] |
| load | load:composition | pass | 组合树含 '# == dsh-read-aloud' 层 |
| load | boot:web | pass | dsh web 启动于 127.0.0.1:39953，零报错 |
| load | boot:http-root | pass | GET / → 200，14892 bytes |
| load | load:client-module-referenced | pass | 首页 HTML 引用 /plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b |
| behavior | web:module-executes | pass | Chromium 观测到 style[data-plugin-css="dsh-read-aloud"]——client.js 的 apply() 已在浏览器执行（slot 注册同体执行） |
| behavior | web:client-byte-identity | pass | GET /plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b → 200 text/javascript; charset=utf-8；与安装包 lib/client.js（36694B）逐字节一致 |

> 机器可读版：report.json；声明的 source 引用与逐条证据见 JSON。
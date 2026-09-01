# 测试报告：dsh-read-aloud

- 结论：**needs-human-review**（存在 claim 级失败或待浏览器验证项（verdict 上限规则，§6 L1））
- 摘要：pass 8 / fail 1 / warn 0 / error 0 / skipped 0
- 执行通道：linux-container · dsh 0.1.1-rc.2 · 2026-09-01T12:24:55.499Z
- 循环：3 轮迭代

## 结果明细

| 层 | 检查 | 状态 | 证据摘要 |
|---|------|------|----------|
| install | install:npm-registry | fail | npm view E404：npm error code E404 |
| install | install:github | pass | 复用本次 run 目录中已安装的 profile（loop 重跑） |
| install | install:bundle-reconciled | pass | dsh.profile.bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-read-aloud"] |
| load | load:composition | pass | 组合树含 '# == dsh-read-aloud' 层 |
| load | boot:web | pass | dsh web 启动于 127.0.0.1:45149，零报错 |
| load | boot:http-root | pass | GET / → 200，14892 bytes |
| load | load:client-module-referenced | pass | 首页 HTML 引用 /plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b |
| behavior | web:module-executes | pass | Chromium 观测到 style[data-plugin-css="dsh-read-aloud"]——client.js 的 apply() 已在浏览器执行（slot 注册同体执行） |
| behavior | web:client-byte-identity | pass | GET /plugins/dsh-read-aloud/client.js?rev=9ed4f974d01b → 200 text/javascript; charset=utf-8；与安装包 lib/client.js（36694B）逐字节一致 |

## Loop 轨迹
- 第 1 轮：[env-issue] 容器内 pnpm 11.25 默认拦截构建脚本导致 profile 初始化失败：Dockerfile pin pnpm@11.21.0（host 实证可用）；另修正 .deps 挂载深度与 createRequire 解析路径
- 第 2 轮：[env-issue] 重跑仍失败：run 1 被 pnpm 11.25 拦截的半成品 profile 污染了重跑状态；手动探针（规避 Git Bash 路径改写后）在同一镜像上安装成功，插件落位干净 profile
- 第 3 轮：[test-bug] web:module-executes 20s 固定等待不足（client.js 的 style 注入发生在模块 loader 调用 factory 时，晚于 domcontentloaded）：改为 networkidle + 30s 轮询，并采集控制台错误与模块请求轨迹作为诊断证据

> 机器可读版：report.json；声明的 source 引用与逐条证据见 JSON。
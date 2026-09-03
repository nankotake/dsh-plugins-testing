# dsh-plugins-testing

DeepSeek Harness（DSH）插件的自动化测试 Agent。对任意 DSH 插件包自动完成安装、加载、行为一致性与安全审计，产出结构化测试报告。

- 设计方案：[docs/design.md](docs/design.md)
- 生态调研：[docs/research-ecosystem.md](docs/research-ecosystem.md)

## 背景

DSH 采用 "everything-is-a-plugin" 架构，插件即 npm 包，`dsh plugin add` 直接以用户权限运行第三方代码。官方不做审核，社区精选列表（awesome-dsh-plugin）只核对描述属实，**目前生态里没有任何自动化质量与安全验收环节**——本项目补的就是这个位置。

## 状态

- 调研与设计方案 v0.8 完成（见 docs/）：六步流水线（S1 理解 → S2 静态扫描 → S3 用例生成 → S4 环境管理 → S5 生成执行 → S6 准出打回），AI 只在 S1/S3/S6 产出固定格式 meta，其余全部代码执行；宿主零执行插件代码（D8 不变量）
- M1 PoC 完成：[runs/poc-001-dsh-read-aloud/report.md](runs/poc-001-dsh-read-aloud/report.md)（人工全链路基线）
- M2 流水线首跑成功：[runs/m2-001/report.md](runs/m2-001/report.md) —— 容器化执行（linux-container 通道），一条命令出报告，loop 三轮收敛，8 pass / 1 fail（needs-human-review：npm 包未发布）

```sh
node src/cli.ts test  cases/dsh-read-aloud <runId>   # 全新 run
node src/cli.ts loop  runs/<runDir> [attribution]    # 归因后重跑（收敛循环）
```

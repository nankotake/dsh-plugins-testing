# dsh-plugins-testing

DeepSeek Harness（DSH）插件的自动化测试 Agent。对任意 DSH 插件包自动完成安装、加载、行为一致性与安全审计，产出结构化测试报告。

- 设计方案：[docs/design.md](docs/design.md)
- 生态调研：[docs/research-ecosystem.md](docs/research-ecosystem.md)

## 背景

DSH 采用 "everything-is-a-plugin" 架构，插件即 npm 包，`dsh plugin add` 直接以用户权限运行第三方代码。官方不做审核，社区精选列表（awesome-dsh-plugin）只核对描述属实，**目前生态里没有任何自动化质量与安全验收环节**——本项目补的就是这个位置。

## 状态

- 调研与设计方案 v0.2 完成（见 docs/）
- M1 PoC 首跑完成：[runs/poc-001-dsh-read-aloud/report.md](runs/poc-001-dsh-read-aloud/report.md) —— 手选真实插件跑通 L1→L3 全链路，产出第一份结构化报告（needs-human-review：npm 安装路径未发布，其余全过）

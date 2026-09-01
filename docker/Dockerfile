# dsh 插件测试执行环境（Linux leg）
# 基础镜像走国内源——本机 docker.io 直连不通（见 docs/design.md M2）
FROM docker.m.daocloud.io/library/node:24-bookworm

# 与 docker/versions.json 保持一致（宿主安装的 playwright 版本必须与镜像内浏览器匹配）
# 注意：1.49 起拆分的 chromium-headless-shell 分卷 npmmirror 未收录（404），故 pin 1.47 线（build 1140 有镜像）
ARG PLAYWRIGHT_VERSION=1.47.2
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Chromium 二进制走 npmmirror（playwright 官方 CDN 本机不稳）
ENV PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright/

RUN apt-get update \
 && apt-get install -y --no-install-recommends espeak espeak-ng ca-certificates curl git \
 && rm -rf /var/lib/apt/lists/*

# dsh CLI（npm 发布版，真实入口路径）+ pnpm（dsh plugin add 的转发目标）
# pnpm pin 11.21：11.22+ 默认拦截构建脚本，会挡住 profile 初始化时的依赖构建（host 实证 11.21 可用）
RUN npm i -g @deepseek-ai/dsh pnpm@11.21.0

# Playwright + Chromium（③ 的 web 测试执行器，对齐上游 apps/web 的 playwright 用法）
RUN npm i -g playwright@${PLAYWRIGHT_VERSION} \
 && playwright install --with-deps chromium

WORKDIR /workspace

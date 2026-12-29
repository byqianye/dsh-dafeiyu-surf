# 贡献与开发流程

本项目使用单主线、Issue 驱动的 GitHub Flow。完整的分支、Issue、PR、验证和发布约定见 [开发流程](docs/development-workflow.md)。

## 开始工作

从最新的 main 创建短生命周期分支。分支只处理一个 Issue。

    git fetch origin main
    git switch -c feature/#<issue>-<short-name> origin/main

分支命名使用 feature/#<issue>-<short-name>、fix/#<issue>-<short-name> 或 docs/#<issue>-<short-name>。完成后提交 PR 到 main，不要直接推送 main。

## PR 要求

每个 PR 只交付一个用户可见行为。正文需要写清目标、范围、离线验证、尚未验证的真机或外部服务内容、风险和回滚入口。CI 的 offline-quality 必须通过，评审完成后使用 Squash merge。

代码和测试不得访问真实 Bilibili、DSH 或 Life。不得把凭据、私聊、完整字幕、完整评论或本机配置提交到仓库。

## 本地门禁

    node --test
    node selfcheck.mjs
    git diff --check

目标宿主、真实 Bilibili、Schedule 自然触发和连续 24 小时运行只能在发行 Issue 中以脱敏现场证据签核。离线测试通过不能替代这些验收。

## 发布

发布由发行 Issue 管理。只有 P0、P1、P2 和 docs/spec-v4.0.md 的验收项全部通过，才在最终 main 提交创建版本标签和 GitHub Release。本项目保持 private: true，不发布到 npm。

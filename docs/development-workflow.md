# GitHub 开发流程

这个仓库以 main 作为唯一合并和发布基线。Issue 负责描述目标和验收，PR 负责交付一个可审查的用户可见行为，GitHub Project 负责展示当前工作面，发行 Issue 负责设备验收和版本闸门。

## 工作流

~~~mermaid
flowchart LR
    issue[Issue<br/>目标与验收] --> branch[短生命周期分支]
    branch --> draft[Draft PR<br/>早期暴露风险]
    draft --> ci[offline-quality<br/>Node 22 离线门禁]
    ci --> review[Standards + Spec<br/>两轴评审]
    review --> squash[Squash merge<br/>进入 main]
    squash --> project[Project<br/>更新可视状态]
    project --> gate[发行 Issue<br/>P0 / P1 / P2]
    gate --> tag[版本标签]
    tag --> release[GitHub Release<br/>候选包与 SHA-256]
~~~

## 一个 Issue 对应一个 PR

Issue 只描述一个用户可见行为。PR 只实现一个 Issue，或在正文中明确说明它是同一行为的必要修复。跨存储、宿主、权限和界面的改动需要按用户行为拆分，不按目录机械拆分。

Issue 至少包含目标、范围、不包含内容、验收条件、验证方式、依赖和回滚入口。真正的阻塞关系用 GitHub Issue dependency 表达，并在正文保留 Blocked by: #<number> 作为可读指针。

## 分支和提交

从最新远端主线开始工作。

    git fetch origin main
    git switch -c feature/#<issue>-<short-name> origin/main

分支命名使用以下三种形式。

    feature/#<issue>-<short-name>
    fix/#<issue>-<short-name>
    docs/#<issue>-<short-name>

分支只保留到 PR 合并。合并后由 GitHub 自动删除远端分支。integration/*、review/* 和长期 feature 分支不作为新工作的入口。

提交标题使用简短的行为描述，并保留 Issue 号。建议使用 feat、fix、docs 这样的类型前缀。提交前检查差异中没有临时日志、死代码、未使用导入、硬编码密钥或本机路径。

## PR 评审

先看 Standards 轴，检查项目约定、错误处理、权限边界、测试和可维护性。再看 Spec 轴，逐条核对 docs/spec-v4.0.md、相关 Issue 和 ADR。两轴分别记录发现，不能用一个轴的通过抵消另一个轴的问题。

PR 的 offline-quality 检查必须通过。真机、Bilibili、Life、Schedule 和连续运行的结果只能在实际执行后填写，离线桩结果不能代替现场证据。

## 可视化状态

GitHub Project 大肥鱼冲浪插件开发 是推荐的工作面入口。当前 gh 凭据没有 project scope，因此先用 v0.1.0 真机验收 milestone、标签和 Issue 依赖完成可视跟踪。补齐 project scope 后，再把同一批 Issue 加入 Project。建议把开放 Issue 保持在以下状态。

    Backlog → Ready → In progress → In review → Blocked → Done

Blocked 只表示外部能力或设备证据正在等待。代码已合并但真机未完成的工作仍保留在发行 Issue，不把离线合并误当成可用发布。

## 离线门禁

本地和 GitHub Actions 都运行以下检查。

    node --test
    node selfcheck.mjs
    git diff --check
    npm pack --dry-run --offline --json

测试必须使用桩，不能访问真实 Bilibili、DSH 或 Life。包检查必须确认运行时入口、Cordis patch、README、许可和 NOTICE 都在包内，测试和 .github 开发文件不能进入包。

## 发布闸门

发布由发行 Issue 管理。P0 记录设备和备份，P1 完成 Life-only 连续 24 小时，P2 完成 Surf 安装、真实只读、日报投递、Schedule 自然触发和 Surf 连续 24 小时。所有证据都记录候选提交、包 SHA-256、设备和时间，并做脱敏处理。

只有 P0、P1、P2 和 v4.0 验收清单全部通过，才在最终 main 提交创建版本标签和 GitHub Release。项目保持 private: true，不运行 npm publish。

## 回滚

先暂停 Surf 自己的 Schedule，再停用或卸载插件，保留 Life 和已有数据。需要恢复数据时先在备份副本验证，不直接覆盖当前库。GitHub Release 回滚使用上一份已验收的候选包和对应 SHA-256。

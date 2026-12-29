# Android 验收与 v0.1.0 发行

以 [v4.0 规格第 9–12 节](spec-v4.0.md#9-路线图与验收) 为准。每项验收记录候选提交、包 SHA-256、设备与 Session 代号、实测时间和时区、结果及脱敏证据。记录汇总到 [发行 Issue #5](https://github.com/byqianye/dsh-dafeiyu-surf/issues/5)。

## 候选预检

在干净的候选工作区使用 Node.js 22 或更新版本。将 `DSH_GO_PLUGIN_KIT` 指向本地同版 DSH Go 官方 SDK，确保执行 `createTestHost` 用例。保存测试数、失败数、跳过原因、自检及 checker 的结果。

~~~powershell
node --test
node selfcheck.mjs
node (Join-Path $env:DSH_GO_PLUGIN_KIT 'bin/check.mjs') . --app 2.3.3 --load
npm pack --dry-run --offline --json
~~~

核对包名 `dsh-dafeiyu-surf`、版本 `0.1.0`、`private: true`、Node.js `>=22`、DSH Engine `>=0.3.0-rc.2 <0.4.0-0` 与 DSH Go 最低 App 版本 `2.3.3`。预览应包含 `package.json`、`index.js`、`cordis.patch.yml`、`lib/` 运行模块、README、LICENSE 和 NOTICE。排除测试、调试产物、用户数据和凭据。

用 `npm pack` 从干净的候选提交生成 `.tgz`，记录 SHA-256 并保留同一文件提交验收。

覆盖无关 Session、身份缺失或过期、未登录、超时、限流、解析失败、重叠、投递失败、重复候选、标题党及不可信公开资料。实际 Engine 插件安装、存储路径和 Life 通信由 P2 验证。 [官方 SDK](https://github.com/ccch1mneyyy/dsh-Go/tree/v2.3.3/sdk/plugin-kit)

## P0 记录基线和备份

- 记录目标手机型号、Android 版本与架构、实装 DSH Go、Engine 和 Life 版本。保存已装插件和自动化任务清单。
- 由设备所有者分别导出 Life 独立人生记忆、Life 业务备份和 DSH Go 会话。记录三份备份的生成时间和可读性，原件由设备所有者保存。

## P1 只跑 Life 的 24 小时窗口

- 保持 Surf 未安装或停用。核对 Life 主 Session、文字模型、语义回忆、生活节奏、B 站专用账号和视觉路线。
- 记录连续 24 小时，覆盖锁屏和后台使用。窗口起止均能从同一个 Life 主 Session 继续聊天，保留后台引擎存活证据。
- 另做一次受控重启，验证同一主 Session 能召回预先设定的非敏感测试记忆。

## P2 安装、真实只读及定时 24 小时

1. 在 DSH Go 插件页本地导入候选 `.tgz`。核对包哈希、来源、许可、版本和 Engine 范围。在已验证的 Life 主 Session 查看六个设置页签，运行 `/surf run`、`/surf pause`、`/surf status`、`/surf report` 和 `/surf diagnose`。核对插件自己的数据目录、日报写入、卸载和回滚。 [DSH Go 安装手册](https://github.com/ccch1mneyyy/dsh-Go/blob/v2.3.3/docs/guide/zh/08-plugins.md)
2. 每日计划保持关闭。由目标设备所有者在 Life 公开只读权限内选择非敏感主题。对照同轮主 Session 消息和本地 Markdown，逐条核对公开 BV 或 URL、证据、事实、推测、推荐理由和条数。验证去重、同题最多一条、额度和无字幕默认跳过。网页及远程抽帧按规格各自的授权与证据边界核验。
3. 手动通过后核对任务指令、每天一次、时间、时区和唯一目标，在 DSH 原生授权卡确认。拒绝、暂停、未知结果和重启核对均限定在 Surf 自己的任务。结果未知时回查宿主。 [DSH Go 自动化任务](https://github.com/ccch1mneyyy/dsh-Go/blob/v2.3.3/docs/guide/zh/18-schedules.md)
4. 单独记录 Surf 启用后的连续 24 小时，覆盖一次自然触发。保存宿主任务记录、唯一的 `trigger=schedule` SurfRun、同号日报、主 Session 中的可见摘要和首尾会话证据。核对后台存活和日志无持续错误。入队确认和 Life 实际处理分别留证。

## 回滚与发行

目标、授权或只读边界与规格不符时先停止。按规格先停 Surf 排程，再停用或卸载 Surf，保留 Life 与已有数据。用备份副本试验恢复。

验收附件只保留公开链接、有界证据、结果和脱敏错误码。主人保留原始会话 ZIP、日志和备份。分享前遮盖账号、会话 ID、设备标识、凭据和私人内容。

P0、P1、P2 及 v4.0 验收清单全部通过后，在发行 Issue 核对候选提交、最终主分支和安装包 SHA-256。确认通过后，才在已验收的最终提交上创建 `v0.1.0` 标签并发布 GitHub Release。附上验收通过的原 `.tgz` 与 SHA-256。本项目保留 `private: true`，不运行 `npm publish`。

发行说明应写明目标 Android 宿主与 Life 依赖、首版只读范围、已知限制、安装与回滚入口，以及脱敏验收证据和候选提交链接。

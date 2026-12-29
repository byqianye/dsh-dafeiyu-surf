# 大肥鱼冲浪插件

大肥鱼冲浪插件为 DSH Go Android 本机引擎提供只读冲浪工作流。它把公开 B 站内容的筛选和日报交回当前 Life 主 Session，Life 继续拥有唯一人格、主 Session 和长期记忆。

首版包名为 dsh-dafeiyu-surf，目标版本为 0.1.0。目标宿主为 DSH Go 2.3.3 ARM64 内置的 DSH Engine 0.3.0-rc.2。

目标版本公开的 DSH API 中没有 Life 绑定主 Session 的第三方身份验证 capability，也没有受范围限制的 Life 公开兴趣列表。Life 当前 B 站工具在 Host 级注册。这意味着工具列表与 bili_status 读成功不能证明调用来自唯一 Life 主 Session。

在 dafeiyu-life 提供绑定当前 Agent 的正式证明前，Surf 会拒绝 B 站读取和日报计划，并显示身份无法核实诊断。目标 Engine 提供网页工具。默认正文路由允许非公网地址，Surf 接入前需要受限的公开路由。远程抽帧也需要 Life 提供专用只读能力。

插件不得访问 B 站 Cookie 或 Life 私有文件，不得注册平台写入工具，不得启动另一个 Agent 或自行调度。每日任务使用 DSH Schedule，并以当前主 Session 为目标。

完整首版范围见 docs/spec-v4.0.md。公开运行时接口和发布约束见 docs/architecture/0001-public-runtime-integration.md。

## Android 安装与卸载

`0.1.0` 是目标版本。真机验收使用候选包。正式安装包在验收通过后随 GitHub Release 提供，本项目禁止发布到 npm。

1. 核对 DSH Go Android 本机引擎的版本，并确认 `dafeiyu-life` 已安装。核对 `dsh-dafeiyu-surf-0.1.0.tgz` 的来源与 SHA-256。
2. 打开 **设置 › 插件 › 已安装 › 从本地导入**，确认安装目标为本机并选择 `.tgz`。按 App 提示启用插件或重启引擎，再在 Life 主 Session 运行 `/surf diagnose`。
3. 回滚时先暂停 Surf 自己的定时任务，并在 DSH 自动化任务里核对任务已停用。保留 Life 及现有数据，对需要保留的 Surf 日报先做备份。然后在 **设置 › 插件 › 已安装** 打开 Surf 详情，停用或卸载，并按 App 提示重启。

安装入口与卸载行为见 [DSH Go 2.3.3 插件指南](https://github.com/ccch1mneyyy/dsh-Go/blob/v2.3.3/docs/guide/zh/08-plugins.md)。

## 本地验证

在源码目录使用 Node.js 22 或更新版本。运行 `node --test` 执行离线测试，运行 `node selfcheck.mjs` 检查包清单和安全边界。

首版按 [Android 验收清单](docs/android-acceptance.md) 签核。目标宿主能力、真机只读和连续运行结果在 [发行 Issue #5](https://github.com/byqianye/dsh-dafeiyu-surf/issues/5) 汇总。

## 许可

本项目使用 MIT 许可。详见 [LICENSE](LICENSE) 和 [NOTICE.md](NOTICE.md)。

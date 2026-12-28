# 大肥鱼冲浪插件

大肥鱼冲浪插件为 DSH Go Android 本机引擎提供只读冲浪工作流。它把公开 B 站内容的筛选和日报交回当前 Life 主 Session，Life 继续拥有唯一人格、主 Session 和长期记忆。

首版包名为 dsh-dafeiyu-surf，版本为 0.1.0。插件要求 DSH Engine 0.3.x，并且只在当前 Session 实际提供 Life 的只读工具时运行。缺少 Life、主 Session 或必要工具时，插件应显示诊断状态并停止本轮。

插件不得访问 B 站 Cookie 或 Life 私有文件，不得注册平台写入工具，不得启动另一个 Agent 或自行调度。每日任务使用 DSH Schedule，并以当前主 Session 为目标。

完整首版范围见 docs/spec-v4.0.md。公开运行时接口和发布约束见 docs/architecture/0001-public-runtime-integration.md。

## 本地验证

需要 Node.js 22 或更新版本。运行 node --test 执行离线测试，运行 node selfcheck.mjs 检查包清单和安全边界。

真实 B 站只读验证、目标 Android 主机兼容性和 24 小时连续运行仍是 v0.1.0 可用版的发布门槛。

## 许可

本项目使用 MIT 许可，详见 LICENSE 和 NOTICE.md。

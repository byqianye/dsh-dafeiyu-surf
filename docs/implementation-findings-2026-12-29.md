# 首轮实施核验补充

本文件记录 DSH Go 与 Life 公开接口复审后的实现边界。它不表示真实设备或 B 站验收已完成。原始 v4.0 方案副本见 spec-v4.0.md。

## 已确认的发布版宿主

DSH Go v2.3.3 ARM64 发布包内的 runtime manifest 标示 DSH Engine 0.3.0-rc.2、Node.js 24.22.3 和 DSH Go bridge 0.5.0。APK 内的 Schedule、Agent 和 Tools 补丁支持目标用到的现有 DSH Schedule、用户授权和 Session inbox acknowledgement。

## Life 绑定能力缺口

Life v2.8.7 公开代码把 B 站读取工具注册到 Host 级 registry，没有面向第三方插件证明某个具体 live Agent 是已配置的唯一 Life 主 Session。bili_status 不回报该绑定。bili_growth_recall 会混合返回已批准经历、关系及成长语境，不是受兴趣主题约束的公开兴趣列表。

Surf 不能仅根据工具名可见、bili_status 成功或操作人点击“开始”来证明身份。当前 Host adapter 对未提供正式绑定 proof 的 Session 拒绝 B 站读取和 Schedule 写入。要释放这个门禁，Life 必须公开绑定确切 Agent、且会在重绑定或撤权后失效的 capability。对应工程需求在 issue #8 跟踪。

用户维护的关键词是当前已核实的冲浪范围输入。缺少可用关键词时 Surf 停止本轮。Life 回执不给出可靠发布时间时，日报标明新鲜度不可核验。

## 网页和远程视觉

Engine RC2 已包含网页搜索和正文工具。默认 HTTP 正文路由允许访问非公网地址，待确认受限公开路由后接入。Life 公开观看流程也无法保证仅少量远程抽帧和只读。 [网页 #12](https://github.com/byqianye/dsh-dafeiyu-surf/issues/12) · [抽帧 #13](https://github.com/byqianye/dsh-dafeiyu-surf/issues/13)

## Android 和数据目录限制

当前环境没有发现已连接 Android 设备或可用 adb。因此真实安装、主 Session 互操作、B 站只读调用以及后台 24 小时验收都未执行。插件的文件目录约定为 DSH_HOME/dsh-go/plugins/dsh-dafeiyu-surf/data。公开 plugin-kit 没有声明 Markdown dataDir，目标手机需要实测目录权限、卸载保留和备份行为。

现阶段代码与离线用例可以用于评审未完成的工作流、设置面板和本地存储。它们不能替代真实 Android、Life 绑定或 24 小时验收。

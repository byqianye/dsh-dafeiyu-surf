---
name: 发布闸门
about: 跟踪候选包、真机验收和 GitHub Release
title: "release: "
labels: ["release-gate"]
---

## 候选

- 提交：
- 包 SHA-256：
- DSH Go / Engine：
- Android 设备代号：
- 实测时间和时区：

## 离线门禁

- [ ] node --test
- [ ] node selfcheck.mjs
- [ ] 官方 DSH Go checker
- [ ] git diff --check
- [ ] 包内容和版本核对

## P0 基线和备份

- [ ] 记录设备、宿主、Life 版本和任务清单
- [ ] 由设备所有者完成 Life、业务和 DSH Go 备份

## P1 Life-only 24 小时

- [ ] 主 Session 连续运行
- [ ] 锁屏、后台和受控重启
- [ ] 非敏感测试记忆可召回

## P2 Surf 真机验收

- [ ] 插件安装、设置页和五个 /surf 命令
- [ ] 真实 B 站只读和有界证据
- [ ] Markdown 与主 Session 投递
- [ ] Schedule 授权、自然触发和唯一目标
- [ ] Surf 启用后的连续 24 小时

## 发行决定

- [ ] 所有 P0、P1、P2 和规格验收项通过
- [ ] 在最终 main 提交创建标签
- [ ] GitHub Release 附候选包、SHA-256、安装和回滚说明
- [ ] 保持 private: true，不运行 npm publish

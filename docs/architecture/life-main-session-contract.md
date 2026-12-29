# Life 主 Session 与公开兴趣接入契约

接入等待 Life 发布公开接口并通过 Android 验收。 [Surf issue #8](https://github.com/byqianye/dsh-dafeiyu-surf/issues/8)

## 固定版本复核

Life v2.8.7 的 tag 指向提交 `93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98`。B 站工具通过 `ctx.tools.register` 注册到宿主。公开读取分支复核平台可用性、Life 模式、账号代际和取消信号，未核对调用方的 `exec.agent` 是否为绑定的主 Session。`bili_status` 返回登录态和配置等运行信息，其中包括主人信息及本机路径，缺少面向调用方的绑定凭证。两个入口均不能用来授权 Surf。 [工具注册](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/index.js#L2398-L2433) · [状态回执](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/index.js#L3824-L3857)

Life 内部的 `isBoundAgent` 检查宿主解析出的当前 Agent、实际挂载的 Agent 对象和当前绑定配置。它是可参考的上游实现，未作为第三方运行时 API 暴露。 [内部绑定判断](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/lib/long-term-memory.mjs#L1120)

`bili_growth_recall` 将已批准的经历、关系和兴趣混入上下文。管理页的兴趣路由返回反思条目和好奇候选。Life 内部的社交兴趣投影已有账号范围、主题长度和条数限制，仍需为第三方用途另做主人授权和公开接口。Surf 当前的主题输入来自自身设置中用户维护的关键词。 [成长回忆](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/index.js#L3692-L3701) · [管理页路由](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/index.js#L11490-L11502) · [内部兴趣投影](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/lib/life-system-integration.mjs#L26-L47)

## 上游发布门槛

1. **当前 Agent 的绑定判断。** Life 公开支持的接口只接受 DSH 可信调用上下文中的当前 live Agent。Life 确认它是实际挂载到唯一主人主 Session 的同一个对象，并检查当前绑定状态。返回即时判断或短时、不透明、在当前调用上下文中才能使用的授权。接口不接收调用方提交的 Session ID、标签或确认布尔值作为证据，也不返回主 Session ID、账号标识或私有配置。未安装、未启动、未绑定、身份不明、接口错误和不支持的契约版本均按未通过处理。
2. **限定用途的只读兴趣。** 只有第一项通过且主人已经明确授权向 Surf 披露的当前账号公开主题才能返回。返回有界的主题列表，明确最大条数和单条长度。空列表表示当前没有可披露主题，拒绝、过期和接口不可用应有可区分的有界结果。结果只含主题所需字段，不含经历、联系人、关系、私信、记忆、批准票据、证据原文或账户信息。Surf 可从用户本地关键词取得主题，仍须通过身份与 B 站读取授权检查。
3. **同一上下文中的读取。** 允许的公开 B 站读取须通过 DSH 的公开 Agent 工具执行通道，经 Life 依据当前绑定和主人授权检查，并复用 Life 的读取预算。Life 应在执行和返回结果前复核作用域，拒绝在其他 Agent、其他账号或已失效的授权下继续。`bili_home_recommendations` 读取当前登录账号的个性化首页，须另有明确授权和公开字段契约，默认不启用。 [首页推荐入口](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/index.js#L3736-L3755) · [Life 工具分类](https://github.com/minedalang/dsh-dafeiyu-life/blob/93f3f9a79d43a6ee37caa1e54e9f72b0ef012c98/docs/architecture/life-tool-inventory.md#L29-L36)
4. **生命周期和调度。** 重绑、归档、同 ID 重建、Life 重启、切换账号、撤权和超时都应使相应旧授权失效。Surf 不持久化授权，也不跨异步步骤复用先前的肯定判断。失效后停止后续读取并丢弃返回途中的结果。调度更新需要另走 DSH 原生授权，提交前和每次触发时均重新核对主 Session。无法验证时保持运行、调度写入和结果投递关闭。

上游公布接口入口、支持版本、调用上下文、授权范围、失效条件和回执字段后再接线。Surf 的 `isBoundLifeMainSession` 是当前宿主适配器的测试注入点。生产入口尚无 Life verifier，因而保持关闭。

## 契约验收矩阵

在支持新公开接口的目标 DSH Go Android 上，由设备主人使用测试主题操作。每一项同时核对公开回执及读取、调度和投递是否实际发生。

| 场景 | 预期 |
| --- | --- |
| 主人在 Life 中确认唯一主 Session，授权披露指定主题，并授权公开读取 | 只有当前 Agent 通过。兴趣回执仅含授权主题且符合字段与长度边界。公开读取复用 Life 额度。调度写入仍要求独立 DSH 确认。 |
| 绑定有效，主人未授权兴趣或未授权 B 站读取 | 未授权能力拒绝。仅缺兴趣授权时，用户仍可在通过独立读取门禁后使用本地关键词。没有关键词或可披露主题时，本轮停止。 |
| 普通 Session、未绑定或已归档的 Session、没装 Life、接口异常 | 即使工具名仍可见，也不读、不调度、不投递。返回有界诊断并检查无副作用。 |
| 主人撤销兴趣或读取授权，或授权过期 | 相应旧授权立即失效。覆盖请求前、请求返回前和调度待批准期间的失效，拦住后续调用、结果披露及失效的调度变更。 |
| 从 A 重绑到 B 或用同 ID 替换 Agent 对象 | 旧实例和旧授权失效。新绑定需经 Life 确认并取得适用授权。已有调度不能自动改目标或继续触发旧 Session。 |
| Life 重启或切换账号 | 旧授权失效。当前绑定、账号与权限复核完成前拒绝读取，且不返回上一账号的主题与在途结果。 |
| Life 提供个性化首页，但主人只授权常规公开读取 | 不调用首页。单独授权后仍只允许已约定的公开字段，并复核账号与额度。 |

`node --test test/life-main-session-contract.test.mjs` 使用本地存根检查 Surf 的拒绝行为。真实绑定、主人授权和失效语义仍待上游接口在目标 Android 验证。验收记录沿用 [Android 验收流程](../android-acceptance.md)，对外只保留脱敏版本信息、测试场景、预期与实测结果、公开素材链接及有界错误码。

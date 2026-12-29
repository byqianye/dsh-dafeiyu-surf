# ADR 0001: Public DSH runtime integration

Status: accepted for implementation, pending target-host verification.

## Context

The v4.0 plan requires a DSH Go Android plugin that works through dafeiyu-life, targets its main Session, and uses the host's existing scheduler. It also requires the plugin to fail closed when Life or the necessary tools are unavailable.

The DSH Go plugin-kit provides native app panels, commands, settings contributions, and plugin-private storage through ctx.dshGo. The current plugin-kit documentation does not provide an Agent or Schedule service through ctx.dshGo alone. DSH Engine 0.3 exposes public Agent, tool-registry, and Schedule services to Cordis plugins.

The dafeiyu-life package registers Bilibili read tools including bili_search, bili_home_recommendations, bili_video_info, bili_subtitle, and bili_comments. These tools enforce Life's own availability and read policies. Life does not expose a separate cross-plugin HTTP bridge or direct JavaScript service for Surf.

## Decision

Ship one package containing a DSH Go native interface and a Cordis host bundle. Require DSH Engine 0.3.x so the bundle can use the public Agent and Schedule services.

Resolve only the Agent represented by the current DSH Go panel or command scope. Before work starts, verify that this Agent's tool registry exposes the required Life read tools. Execute Bilibili reads only through DSH's public tool registry and that same Agent. Do not call Life implementation modules directly and do not access private Life storage.

Create daily schedules through the existing DSH Schedule service with a session target for the same main Session. The plugin does not create an Agent or timer. Schedule changes must show the complete prompt, recurrence, time zone, and target before the user confirms them.

The native panel ties confirmation to the displayed preview and then requests separate host authorization. While the panel is active, ambiguous schedule receipts lock out further changes. A host adapter that enables Schedule writes must reconcile ambiguous results across reloads before accepting another write.

When the current Agent, Life marker tools, Bilibili read tools, or Schedule service are missing, record a bounded diagnostic and stop the requested operation. Optional web search is available only when the same Agent exposes a suitable public host tool.

## Consequences

The plugin cannot be claimed compatible with a DSH 0.2 engine. The real phone's DSH Go and Engine versions must be checked before install. The DSH Go app version observed upstream does not prove the user's installed version.

Offline tests can prove state transitions, read-tool allowlisting, schedule request construction, report retention, and failure handling. They cannot prove the Life plugin's runtime registration, real Bilibili reads, or 24-hour Android behavior.

The Life tool registry can change independently. Capability checks run against the current Agent and no private Life API is treated as stable.

## Sources

- DSH Go plugin-kit documentation and types: https://github.com/ccch1mneyyy/dsh-Go/tree/main/sdk/plugin-kit
- DSH Engine Agent API: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/core/agent
- DSH Engine tool registry: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/core/tools
- DSH Engine Schedule API: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/schedule/schedule
- Life tool inventory: https://github.com/minedalang/dsh-dafeiyu-life/blob/main/docs/architecture/life-tool-inventory.md
- Life main Session Bilibili tool registration: https://github.com/minedalang/dsh-dafeiyu-life/blob/main/index.js

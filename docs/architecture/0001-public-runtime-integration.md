# ADR 0001: Public DSH runtime integration

Status: accepted for implementation, pending target-host verification.

## Context

The v4.0 plan requires a DSH Go Android plugin that works through dafeiyu-life, targets its main Session, and uses the host's existing scheduler. It also requires the plugin to fail closed when Life or the necessary tools are unavailable.

The DSH Go plugin-kit provides native app panels, commands, settings contributions, and plugin-private storage through ctx.dshGo. The current plugin-kit documentation does not provide an Agent or Schedule service through ctx.dshGo alone. DSH Engine 0.3 exposes public Agent, tool-registry, and Schedule services to Cordis plugins.

The pinned DSH Go v2.3.3 ARM64 release APK was inspected. Its runtime manifest identifies DSH Engine 0.3.0-rc.2, Node 24.22.3, and DSH Go bridge 0.5.0. The package runtime floor follows that actual Engine release.

The tagged DSH Go v2.3.3 manifest limits plugins to four panels, four composer commands, and four settings items. A six-section surf workspace therefore fits in one native panel with six tabs and one /surf command whose five subcommands expose run, pause, status, report, and diagnostics. The native panel requires App 2.3.3 or later.

The dafeiyu-life package registers Bilibili read tools including bili_search, bili_home_recommendations, bili_video_info, bili_subtitle, and bili_comments. These tools enforce Life's own availability and read policies. Life does not expose a separate cross-plugin HTTP bridge or direct JavaScript service for Surf.

## Decision

Ship one package containing a DSH Go native interface and a Cordis host bundle. Require DSH Engine 0.3.x so the bundle can use the public Agent and Schedule services.

Resolve only the Agent represented by the current DSH Go panel or command scope. Before work starts, verify that this Agent's tool registry exposes the required Life read tools. Execute Bilibili reads only through DSH's public tool registry and that same Agent. Do not call Life implementation modules directly and do not access private Life storage.

Create daily schedules through the existing DSH Schedule service with a session target for the same main Session. The plugin does not create an Agent or timer. Schedule changes must show the complete prompt, recurrence, time zone, and target before the user confirms them.

The native panel ties confirmation to the displayed preview and then requests separate host authorization. While the panel is active, ambiguous schedule receipts lock out further changes. A host adapter that enables Schedule writes must reconcile ambiguous results across reloads before accepting another write.

Use the plugin ID dsh-dafeiyu-surf as the message source kind when Surf sends a report to Life through Agent follow-up. The Engine's user role carries input to Life, and the source kind identifies Surf as the producer regardless of how the run started. Session validation and persistence accept this producer kind. A Schedule reminder has its own producer kind, which records provenance and cannot authenticate a scheduled occurrence. [Engine source contract](https://github.com/deepseek-ai/deepseek-harness/blob/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/llm/llm/src/message.ts#L128-L140) · [Session validation](https://github.com/deepseek-ai/deepseek-harness/blob/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/core/session/src/validation.ts#L296-L332) · [Schedule enqueue](https://github.com/deepseek-ai/deepseek-harness/blob/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/schedule/schedule/src/runtime.ts#L385-L395)

DSH Go v2.3.3 filters non-human inputs from the main chat transcript after they leave the inbox. Verify the visible Life reply on Android. Users can open the Markdown report from Surf history. [Main chat transcript](https://github.com/ccch1mneyyy/dsh-Go/blob/da15c4d81b3c56b58c070838898fcb7a3df33d73/app/lib/state/chat_state.dart#L505) · [Transcript filter](https://github.com/ccch1mneyyy/dsh-Go/blob/da15c4d81b3c56b58c070838898fcb7a3df33d73/packages/dsh_client/lib/src/transcript.dart#L668-L681)

When the current Agent, Life marker tools, Bilibili read tools, or Schedule service are missing, record a bounded diagnostic and stop the requested operation. Optional web search is available only when the same Agent exposes a suitable public host tool.

### Daily report delivery

Surf writes the Markdown report before delivering a bounded summary to the verified Life main Session. Both outputs build Bilibili links from validated BV IDs and use public evidence excerpts. The Session summary shares a 1,800-code-unit budget across up to three items so each has room for its own link, facts, inference, recommendation, and evidence.

The pinned Engine's public `Agent.followup` queues the message and `ctx.sessions.flush(session)` confirms that at least one persistence listener completed and none rejected. Surf records success only for a `true` flush result. A send attempt without that result yields `delivery-unknown`. Surf retains the report and deduplication keys and never automatically resends that report. Confirmation covers durable enqueue into the Session inbox. Life processes the message independently.

### Verified release-boundary finding

The public Life v2.8.7 source registers Bilibili tools in the Host-wide tool registry. It does not provide a third-party proof of the current Agent's configured Life main-Session identity. The tool bili_growth_recall returns mixed approved growth and relationship context rather than a public-interest listing. The pinned Engine RC2 provides `web_search` and `web_fetch`. The default HTTP fetch provider permits non-public destinations. Search must use an authorized Agent route with a verified query-only request, and page-body reads require public-destination enforcement on every connection (issue #12).

Life v2.8.7 keeps `bili_preview_vision` inside its worker. The public watch workflow can download a complete video, invoke local Whisper, and write observations into Life memory. The DSH Go SDK surface provides no dedicated adapter for the restricted read. Surf leaves remote sampling off, ignores any older opt-in flag, and skips videos without subtitles. Enabling it requires owner opt-in and a public read-only tool bound to the current Agent. That tool must cap video and frame counts, use only a remote model, exclude complete downloads, local transcription, and memory writes, and return the matching BV, public sampling source, and bounded timestamps. Surf must discard missing, invalid, revoked, or over-budget results and retain only necessary textual evidence in the report. [Issue #13](https://github.com/byqianye/dsh-dafeiyu-surf/issues/13)

Tool visibility and a successful bili_status read do not prove that one Agent is the one Life-bound main Session. Until Life publishes an identity proof bound to the exact Agent, Surf must leave the workflow unavailable. Locally maintained keywords are the only currently verified interest source. Keywords may be edited, but they cannot authorize Bilibili reads from an unverified Session. A changed upstream Life API or a user assertion must not silently replace this invariant.

The v2.3.3 DSH Go Schedule patch does provide a separate native approval prompt when the acting Session is passed as actorSessionId. A delivery receipt confirms a durable inbox enqueue, not Life's processing. For secure use, startup reconciliation and schedule-change listeners must check the plugin-owned Schedule's fixed prompt, recurrence, time zone, active state, and target Session before processing an unconsumed scheduled occurrence. The Engine event is shared with other schedule catalog changes and is not replayed after restart. The stored receipt has timestamps, a target, and a message ID. The receipt omits the trigger type. Safe consumption requires a verifiable occurrence source and a durable claim keyed by the authorized task and its local date. The native path pauses with an approved update because deletion in the pinned host skips approval.

### Public web routes (issue #12)

Surf keeps both web routes disabled and reports separate, non-blocking diagnostics. RC2's built-in `web_search` accepts `queries` and requires the explicit calling Agent. The DeepSeek Search API provider reads the ambient initiating Session to derive `ori_question` and select its authentication route. `ctx.agents.withoutInitiator()` would remove that ambient Session while preserving the explicit Agent passed to the tool batch. The public Web service selects the provider at dispatch from live configuration and the model route. Its provider list exposes metadata and offers no per-call way to require a verified keyword-only provider. Removing the initiator also makes the Search API apply its credential rules for requests outside a Session.

The built-in HTTP fetch provider permits private destinations. The DeepSeek Fetch API reports the requested URL as the result URL. A body-reading capability must guarantee anonymous retrieval, public destinations on every connection, and a verifiable final URL. Search excerpts are suitable for screening only. Treat returned text as untrusted data and require bounded body evidence before including a finding in a report.

## Consequences

The plugin cannot be claimed compatible with a DSH 0.2 engine. The real phone's DSH Go and Engine versions must be checked before install. The DSH Go app version observed upstream does not prove the user's installed version.

The build-only workflow, native settings surface, durable report formatting, and locally configured keywords can be developed and tested independently. End-to-end Life reads, a usable daily execution, and a public-web source remain blocked by the verified upstream API gaps above. Package version 0.1.0 is a target and must not be represented as a usable release while the v4.0 acceptance gates are incomplete.

Offline tests can prove state transitions, read-tool allowlisting, schedule request construction, report retention, and failure handling. They cannot prove the Life plugin's runtime registration, real Bilibili reads, or 24-hour Android behavior.

The Life tool registry can change independently. Capability checks run against the current Agent and no private Life API is treated as stable.

## Sources

- DSH Go plugin-kit documentation and types: https://github.com/ccch1mneyyy/dsh-Go/tree/main/sdk/plugin-kit
- DSH Engine Agent API: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/core/agent
- DSH Engine tool registry: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/core/tools
- DSH Engine Schedule API: https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/schedule/schedule
- Life tool inventory: https://github.com/minedalang/dsh-dafeiyu-life/blob/main/docs/architecture/life-tool-inventory.md
- Life main Session Bilibili tool registration: https://github.com/minedalang/dsh-dafeiyu-life/blob/main/index.js
- Pinned DSH Go 2.3.3 built-in schedule approval patch: https://github.com/ccch1mneyyy/dsh-Go/blob/v2.3.3/runtime/patches/dsh-schedule.diff
- Pinned Engine Agent API: https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.2/packages/core/agent
- Pinned Engine SessionStore and flush receipt: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/core/session-store/src/index.ts
- Pinned Life host tool registration: https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/index.js#L2398-L2432
- Life mixed growth and relationship read: https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/index.js#L3692-L3701
- Pinned Engine HTTP fetch provider scope: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/web/web-fetch-http/README.md#L128-L136
- Pinned Engine Search API and Fetch API request and receipt behavior: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/web/web-deepseek-api/README.md#L60-L78
- Pinned Engine initiator boundary: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/subsystems/core.md#L722-L733
- Pinned Engine web tool's explicit Agent and query handling: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/web/tool-web/src/search.ts#L399-L409
- Pinned Engine web provider listing and execution-time selection: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/web/web/src/index.ts#L169-L238
- Pinned Engine Schedule receipt and history types: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/schedule/schedule/src/types.ts#L396-L455
- Pinned Life preview scope: https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/lib/scoped-host-vision-read.mjs#L45-L61
- Pinned Life public watch entry and local transcription: https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/index.js#L3096-L3105 and https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/index.js#L2748-L2779
- Pinned Life complete-download route and memory writes: https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/lib/adaptive_video.py#L1357-L1375 and https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/index.js#L2929-L2946
- Pinned Life subtitle tool with vision fallback disabled: https://github.com/minedalang/dsh-dafeiyu-life/blob/v2.8.7/index.js#L3757-L3762
- Pinned DSH Go plugin-kit service: https://github.com/ccch1mneyyy/dsh-Go/blob/v2.3.3/sdk/plugin-kit/scripts/types/index.d.ts.in#L225-L270

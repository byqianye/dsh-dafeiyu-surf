import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { registerSurfControls } from '../lib/surf-controls.mjs'

function createHarness() {
  const handlers = new Map()
  const panels = new Map()
  const refreshes = []
  const calls = []

  const dshGo = {
    on(id, handler) {
      handlers.set(id, handler)
      return () => handlers.delete(id)
    },
    panel(id, definition) {
      panels.set(id, definition)
      return () => panels.delete(id)
    },
    refresh(id, target) {
      refreshes.push({ id, target })
    },
  }

  const actions = Object.fromEntries([
    'status', 'start', 'pause', 'history', 'report', 'diagnose', 'config', 'updateConfig', 'schedule',
  ].map((name) => [name, async (...args) => {
    calls.push({ name, args })
    if (name === 'config') return {
      keywords: ['机器人'],
      limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
      scheduleEnabled: false,
      scheduleTime: '08:00',
      timezone: 'Asia/Shanghai',
      remoteVisionEnabled: false,
      retention: { reportsDays: 30, errorsDays: 7, runsDays: 30, dedupeDays: 90 },
    }
    if (name === 'history') return [{ id: 'run-2026-12-28', createdAt: '2026-12-28T08:00:00.000Z' }]
    if (name === 'report') return { markdown: '# 今日冲浪\n\n公开视频摘要。' }
    if (name === 'diagnose') return { ok: true, checks: [{ code: 'life-ready', ok: true }] }
    if (name === 'status') return { ok: true, state: 'idle', lastRun: { state: 'done', keptCount: 2 } }
    return { ok: true }
  }]))

  return { actions, calls, dshGo, handlers, panels, refreshes }
}

const scope = Object.freeze({
  sessionId: 'session-123',
  messageId: 'message-456',
  path: 'C:/private/path',
})

test('registers one native panel, settings entry, and one surf command', () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.dshGo.minApp, '2.3.3')
  assert.equal(manifest.dshGo.contributes.panels.length, 1)
  assert.equal(manifest.dshGo.contributes['composer.commands'].length, 1)
  assert.equal(manifest.dshGo.contributes['composer.commands'][0].name, 'surf')
  assert.equal(manifest.dshGo.contributes['settings.items'].length, 1)
  assert.ok(harness.panels.has('surf-main'))
  assert.ok(harness.handlers.has('surf-command'))
})


test('panel exposes six sections and an offline-safe data snapshot', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  assert.ok(panel)
  const values = []
  await panel.data(scope, (value) => values.push(value), { app: '2.3.3', protocol: 1 })

  assert.equal(values.length, 1)
  assert.deepEqual(values[0].keywords, ['机器人'])
  assert.equal(values[0].retention.reportsDays, 30)
  assert.equal(values[0].scheduleEnabled, false)
  assert.equal(values[0].diagnosticsText, 'Life 主 Session 已就绪。')
  const view = panel.view({ sessionId: scope.sessionId }, { app: '2.3.3' })
  assert.equal(view.type, 'tabs')
  assert.deepEqual(view.items.map((item) => item.label), ['概览', '兴趣', '计划', '历史', '权限', '诊断'])
  assert.deepEqual(values[0].reports[0].action, { id: 'open-report', args: { id: 'run-2026-12-28' } })
})

test('history selection reads its Markdown through the current session scope', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const result = await harness.panels.get('surf-main').actions['open-report'](scope, {
    surface: 'panels', id: 'surf-main', action: 'open-report',
    value: { args: { id: 'run-2026-12-28' } }, locale: 'zh-CN',
  })
  const reportCall = harness.calls.find((call) => call.name === 'report')
  assert.equal(result.toast, '日报已加载。')
  assert.deepEqual(reportCall.args, [{ sessionId: 'session-123' }, 'run-2026-12-28'])
})

test('panel actions pass only the SDK session scope and validate settings patches', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  await harness.panels.get('surf-main').actions['save-keywords'](scope, {
    surface: 'panels', id: 'surf-main', action: 'save-keywords',
    value: { submitted: true, values: { keywordDraft: '机器人\n嵌入式' } }, locale: 'zh-CN',
  })
  const update = harness.calls.find((call) => call.name === 'updateConfig')
  assert.deepEqual(update.args[0], { sessionId: 'session-123' })
  assert.deepEqual(update.args[1], { keywords: ['机器人', '嵌入式'] })

  await harness.panels.get('surf-main').actions['save-retention'](scope, {
    surface: 'panels', id: 'surf-main', action: 'save-retention',
    value: { submitted: true, values: { retention: { reportsDays: 400, errorsDays: 7, runsDays: 30, dedupeDays: 90 } } },
    locale: 'zh-CN',
  })
  const updates = harness.calls.filter((call) => call.name === 'updateConfig')
  assert.equal(updates.length, 1)
})

test('single slash command accepts five exact operations and rejects extra input', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const command = harness.handlers.get('surf-command')
  assert.equal(typeof command, 'function')

  for (const subcommand of ['run', 'pause', 'status', 'report', 'diagnose']) {
    const response = await command({ ...scope, draft: '/surf ' + subcommand }, {
      surface: 'composer.commands', id: 'surf-command', locale: 'zh-CN',
    })
    assert.equal(typeof response?.toast, 'string')
  }

  const before = harness.calls.length
  const response = await command({ ...scope, draft: '/surf run --force' }, {
    surface: 'composer.commands', id: 'surf-command', locale: 'zh-CN',
  })
  assert.equal(response.toast, '命令格式无效，请使用 /surf run、pause、status、report 或 diagnose。')
  assert.equal(harness.calls.length, before)
})

test('report action never echoes raw errors', async () => {
  const harness = createHarness()
  harness.actions.report = async () => { throw new Error('C:/private/secret or Cookie=hidden') }
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  const response = await panel.actions['open-latest-report'](scope, {
    surface: 'panels', id: 'surf-main', action: 'open-latest-report', locale: 'zh-CN',
  })
  assert.equal(response.toast, '读取日报失败，诊断不会显示原始错误内容。')
  assert.equal(JSON.stringify(response).includes('Cookie=hidden'), false)
})

test('missing schedule capability leaves the plan read-only and performs no writes', async () => {
  const harness = createHarness()
  harness.actions.schedule = undefined
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  const result = await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { submitted: true, values: {
      scheduleEnabled: true,
      scheduleTime: '08:00',
      timezone: 'Asia/Shanghai',
      remoteVisionEnabled: false,
      limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
    } },
    locale: 'zh-CN',
  })

  assert.equal(result.toast, 'DSH Schedule 接口不可用，计划未保存。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value), { app: '2.3.3', protocol: 1 })
  assert.equal(snapshots[0].scheduleReadOnly, true)
})

test('plan preview makes no writes until confirm and shows its target and recurrence', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  const result = await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { submitted: true, values: {
      scheduleEnabled: true,
      scheduleTime: '09:30',
      timezone: 'Asia/Shanghai',
      remoteVisionEnabled: false,
      limits: { candidates: 8, deepReads: 2, kept: 1, minutes: 12 },
    } },
    locale: 'zh-CN',
  })

  assert.equal(result.toast, '计划预览已生成。请核对任务、指令、规则、时区和目标，再点“确认日报计划”。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)

  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value), { app: '2.3.3', protocol: 1 })
  assert.match(snapshots[0].pendingScheduleText, /任务名称：冲浪日报/u)
  assert.match(snapshots[0].pendingScheduleText, /规则：每日 09:30/u)
  assert.match(snapshots[0].pendingScheduleText, /时区：Asia\/Shanghai/u)
  assert.match(snapshots[0].pendingScheduleText, /当前 Life 主 Session（session-123）/u)
  assert.match(snapshots[0].pendingScheduleText, /预览有效期：2 分钟/u)

  const confirmed = await panel.actions['confirm-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'confirm-plan', locale: 'zh-CN',
  })
  const schedule = harness.calls.find((call) => call.name === 'schedule')
  assert.deepEqual(schedule.args[0], { sessionId: 'session-123' })
  assert.deepEqual(schedule.args[1], { enabled: true, time: '09:30', timezone: 'Asia/Shanghai' })
  const update = harness.calls.find((call) => call.name === 'updateConfig')
  assert.deepEqual(update.args[1].limits, { candidates: 8, deepReads: 2, kept: 1, minutes: 12 })
  assert.equal(update.args[1].scheduleEnabled, true)
  assert.equal(confirmed.toast, '日报计划已保存。')
})

test('canceling a plan preview removes it without schedule or config mutations', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const panel = harness.panels.get('surf-main')
  await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { submitted: true, values: {
      scheduleEnabled: true, scheduleTime: '08:00', timezone: 'Asia/Shanghai',
      remoteVisionEnabled: false, limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
    } },
    locale: 'zh-CN',
  })

  const cancelled = await panel.actions['clear-plan'](scope)
  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value), { app: '2.3.3', protocol: 1 })
  assert.equal(cancelled.toast, '计划预览已取消，未提交变更。')
  assert.equal(snapshots[0].pendingScheduleText, '没有待确认的日报计划。预览后需要再次确认才会写入。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
})

test('unknown schedule result freezes the preview instead of retrying', async () => {
  const harness = createHarness()
  let scheduleCalls = 0
  harness.actions.schedule = async () => {
    scheduleCalls += 1
    throw new Error('no receipt')
  }
  registerSurfControls(harness.dshGo, harness.actions)
  const panel = harness.panels.get('surf-main')
  await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { submitted: true, values: {
      scheduleEnabled: true, scheduleTime: '08:00', timezone: 'Asia/Shanghai',
      remoteVisionEnabled: false, limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
    } },
    locale: 'zh-CN',
  })

  const first = await panel.actions['confirm-plan'](scope, { locale: 'zh-CN' })
  const second = await panel.actions['confirm-plan'](scope, { locale: 'zh-CN' })
  assert.equal(first.toast, 'DSH Schedule 写入结果未知。请先检查 DSH 自动化任务，不要重试。')
  assert.equal(second.toast, '先检查 DSH 自动化任务，不能重试结果未知的写入。')
  assert.equal(scheduleCalls, 1)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
})

test('expired plan preview cannot create a schedule', async () => {
  const harness = createHarness()
  let now = 1000
  registerSurfControls(harness.dshGo, harness.actions, { now: () => now })
  const panel = harness.panels.get('surf-main')
  await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { submitted: true, values: {
      scheduleEnabled: true, scheduleTime: '08:00', timezone: 'Asia/Shanghai',
      remoteVisionEnabled: false, limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
    } },
    locale: 'zh-CN',
  })
  now += 120_001

  const expired = await panel.actions['confirm-plan'](scope, { locale: 'zh-CN' })
  assert.equal(expired.toast, '计划预览已失效，请重新生成。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
})

test('refuses operations when the SDK invocation has no usable session id', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const command = harness.handlers.get('surf-command')

  const result = await command({ draft: '/surf run' }, {
    surface: 'composer.commands', id: 'surf-command', locale: 'zh-CN',
  })

  assert.equal(result.toast, '当前 Session 无效。')
  assert.equal(harness.calls.length, 0)
})

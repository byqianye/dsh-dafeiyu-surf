import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
      scheduleTime: '09:00',
      scheduleAvailable: true,
      timezone: 'Asia/Shanghai',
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

async function readPlanConfirmation(panel, target = scope) {
  let snapshot
  await panel.data(target, (value) => { snapshot = value })
  return { value: snapshot.scheduleConfirmation[0].action.args }
}

test('registers one native panel, settings entry, and one composer slash command', () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.dshGo.minApp, '2.3.3')
  assert.equal(manifest.dshGo.contributes.panels.length, 1)
  assert.equal(manifest.dshGo.contributes['composer.commands'].length, 1)
  assert.equal(manifest.dshGo.contributes['composer.commands'][0].name, 'surf')
  assert.equal(manifest.dshGo.contributes['composer.commands'][0].panel, undefined)
  assert.equal(manifest.dshGo.wants?.includes('draft') ?? false, false)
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
  assert.deepEqual(values[0].retention, { runsDays: 30, dedupeDays: 90 })
  assert.equal(values[0].scheduleTime, '09:00')
  assert.equal(values[0].scheduleEnabled, false)
  assert.equal(values[0].diagnosticsText, '尚未运行能力诊断。')
  const view = panel.view({ sessionId: scope.sessionId }, { app: '2.3.3' })
  assert.equal(view.type, 'tabs')
  assert.deepEqual(view.items.map((item) => item.label), ['概览', '兴趣', '计划', '历史', '权限', '诊断'])
  assert.deepEqual(values[0].reports[0].action, { id: 'open-report', args: { id: 'run-2026-12-28' } })
  assert.equal(values[0].interestText, '宿主未提供可验证的 Life 兴趣接口。')
  assert.equal(values[0].scheduleReadOnly, false)
  assert.equal(values[0].reportText, '打开历史列表中的日报查看 Markdown。')
  assert.equal(values[0].lastErrorText, '最近错误：无记录')
  const planTab = view.items.find((item) => item.label === '计划')
  assert.doesNotMatch(JSON.stringify(view), /remoteVisionEnabled/u)
  const permissionsTab = view.items.find((item) => item.label === '权限')
  assert.match(JSON.stringify(permissionsTab), /缺少.*公开只读.*远程抽帧/u)
  const retention = planTab.children.find((item) => item.type === 'form' && item.label === '数据保留期')
  assert.deepEqual(retention.children.map((item) => item.bind), ['data.retention.runsDays', 'data.retention.dedupeDays'])
})

test('history selection reads its Markdown through the current session scope', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const result = await harness.panels.get('surf-main').actions['open-report'](scope, {
    surface: 'panels', id: 'surf-main', action: 'open-report',
    value: { id: 'run-2026-12-28' }, locale: 'zh-CN',
  })
  const reportCall = harness.calls.find((call) => call.name === 'report')
  assert.equal(result.toast, '日报已加载。')
  assert.deepEqual(reportCall.args, [{ sessionId: 'session-123' }, 'run-2026-12-28'])
  const snapshots = []
  await harness.panels.get('surf-main').data(scope, (value) => snapshots.push(value))
  assert.match(snapshots[0].reportText, /公开视频摘要/u)
})

test('panel actions pass only the SDK session scope and validate settings patches', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  await harness.panels.get('surf-main').actions['save-keywords'](scope, {
    surface: 'panels', id: 'surf-main', action: 'save-keywords',
    value: { values: { 'data.keywordDraft': '机器人\n嵌入式' } }, locale: 'zh-CN',
  })
  const update = harness.calls.find((call) => call.name === 'updateConfig')
  assert.deepEqual(update.args[0], { sessionId: 'session-123' })
  assert.deepEqual(update.args[1], { keywords: ['机器人', '嵌入式'] })

  await harness.panels.get('surf-main').actions['save-retention'](scope, {
    surface: 'panels', id: 'surf-main', action: 'save-retention',
    value: { values: { 'data.retention.runsDays': 30, 'data.retention.dedupeDays': 90 } },
    locale: 'zh-CN',
  })
  const updates = harness.calls.filter((call) => call.name === 'updateConfig')
  assert.equal(updates.length, 2)
  assert.deepEqual(updates.at(-1).args[1], { retention: { runsDays: 30, dedupeDays: 90 } })

  await harness.panels.get('surf-main').actions['save-limits'](scope, {
    value: { values: {
      'data.limits.candidates': 8,
      'data.limits.deepReads': 2,
      'data.limits.kept': 1,
      'data.limits.minutes': 12,
    } },
  })
  assert.deepEqual(harness.calls.filter((call) => call.name === 'updateConfig').at(-1).args[1], {
    limits: { candidates: 8, deepReads: 2, kept: 1, minutes: 12 },
  })
})

test('single slash command accepts five exact operations and rejects extra input', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const command = harness.handlers.get('surf-command')
  assert.equal(typeof command, 'function')

  for (const subcommand of ['run', 'pause', 'status', 'report', 'diagnose', '']) {
    const response = await command(scope, {
      surface: 'composer.commands', id: 'surf-command', value: { args: subcommand }, locale: 'zh-CN',
    })
    assert.equal(typeof response?.toast, 'string')
  }

  const before = harness.calls.length
  const response = await command(scope, {
    surface: 'composer.commands', id: 'surf-command', value: { args: 'run --force' }, locale: 'zh-CN',
  })
  assert.equal(response.toast, '请输入 /surf run、pause、status、report 或 diagnose。')
  assert.equal(harness.calls.length, before)
})

test('diagnostics display only allowlisted codes and require confirmation before copying', async () => {
  const harness = createHarness()
  harness.actions.diagnose = async () => ({ ok: false, remoteVisionAvailable: false, checks: [
    { code: 'main-session-invalid', ok: false },
    { code: 'life-session-identity-unverifiable', ok: false },
    { code: 'life-not-installed', ok: false },
    { code: 'interface-missing', ok: false },
    { code: 'not-logged-in', ok: false },
    { code: 'storage-error', ok: false },
    { code: 'storage-failure', ok: false },
    { code: 'schedule-unavailable', ok: false },
    { code: 'schedule-denied', ok: false },
    { code: 'schedule-result-unknown', ok: false },
    { code: 'result-unknown', ok: false },
    { code: 'read-failed', ok: false },
    { code: 'paused', ok: false },
    { code: 'timeout', ok: false },
    { code: 'rate-limited', ok: false },
    { code: 'interest-unavailable', ok: false },
    { code: 'web-search-query-boundary-unverifiable', ok: false, required: false },
    { code: 'web-fetch-public-boundary-unverifiable', ok: false, required: false },
    { code: 'C:/private/secret Cookie=hidden', ok: false },
  ], error: 'C:/private/secret Cookie=hidden' })
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  assert.equal((await panel.actions.diagnose(scope)).toast, '诊断已启动，请刷新面板查看结果。')
  await new Promise((resolve) => setImmediate(resolve))
  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value))
  assert.match(snapshots[0].diagnosticsText, /Life 主 Session 无效/u)
  for (const message of [
    '无法证明当前 Session 是唯一绑定的 Life 主 Session。',
    '未检测到 dafeiyu-life。',
    'Life 只读工具接口缺失。',
    'Life 未登录 B 站。',
    '插件存储不可用。',
    'DSH Schedule 接口不可用。',
    'DSH 未批准修改日报计划。',
    '日报计划结果未知，请先检查 DSH 自动化任务。',
    '公开内容读取失败。',
    '冲浪已暂停。',
    '读取超时。',
    'B 站读取受限。',
    '网页搜索未启用。无法核实宿主搜索路由只发送已授权关键词。',
    '网页正文读取未启用。无法核实宿主匿名访问且每次跳转都限于公网。',
  ]) assert.ok(snapshots[0].diagnosticsText.includes(message), message)
  assert.match(snapshots[0].diagnosticsText, /可验证的 Life 兴趣接口/u)
  assert.match(snapshots[0].diagnosticsText, /缺少.*公开只读.*远程抽帧/u)
  assert.equal(JSON.stringify(snapshots[0]).includes('Cookie=hidden'), false)
  assert.equal((await panel.actions['export-diagnostic'](scope, { value: { confirmed: false } })).toast, '未复制诊断。')
  const exported = await panel.actions['export-diagnostic'](scope, { value: { confirmed: true } })
  assert.match(exported.copy, /Life 主 Session 无效/u)
  assert.equal(exported.copy.includes('Cookie=hidden'), false)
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

test('unverified schedule capability leaves the plan read-only and performs no writes', async () => {
  const harness = createHarness()
  harness.actions.config = async () => ({ scheduleAvailable: false })
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  const result = await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { values: {
      'data.scheduleEnabled': true,
      'data.scheduleTime': '09:00',
      'data.timezone': 'Asia/Shanghai',
    } },
    locale: 'zh-CN',
  })

  assert.equal(result.toast, 'DSH Schedule 接口不可用，计划未保存。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value), { app: '2.3.3', protocol: 1 })
  assert.equal(snapshots[0].scheduleReadOnly, true)
  assert.match(snapshots[0].scheduleCapabilityText, /接口不可用/u)
})

test('root-level settings cannot inspect data or call Life tools without a Session scope', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const snapshots = []
  await harness.panels.get('surf-main').data({}, (value) => snapshots.push(value))
  assert.equal(snapshots[0].scheduleTime, '09:00')
  assert.equal(snapshots[0].scheduleReadOnly, true)
  assert.match(snapshots[0].statusText, /Life 主会话的详情/u)
  assert.equal(harness.calls.length, 0)
})

test('plan preview requests independent DSH authorization after confirmation', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)

  const panel = harness.panels.get('surf-main')
  const result = await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { values: {
      'data.scheduleEnabled': true,
      'data.scheduleTime': '09:30',
      'data.timezone': 'Asia/Shanghai',
    } },
    locale: 'zh-CN',
  })

  assert.equal(result.toast, '计划预览已生成。请核对任务、规则、时区和目标。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)

  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value), { app: '2.3.3', protocol: 1 })
  assert.match(snapshots[0].pendingScheduleText, /任务名称：冲浪日报/u)
  assert.match(snapshots[0].pendingScheduleText, /规则：每日 09:30/u)
  assert.match(snapshots[0].pendingScheduleText, /时区：Asia\/Shanghai/u)
  assert.match(snapshots[0].pendingScheduleText, /当前 Life 主会话（session-123）/u)
  assert.match(snapshots[0].pendingScheduleText, /预览有效期：2 分钟/u)

  let resolveSchedule
  harness.actions.schedule = async (...args) => {
    harness.calls.push({ name: 'schedule', args })
    return new Promise((resolve) => { resolveSchedule = resolve })
  }
  const confirmed = await panel.actions['confirm-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'confirm-plan',
    ...(await readPlanConfirmation(panel)), locale: 'zh-CN',
  })
  assert.equal(confirmed.toast, '正在等待 DSH 独立授权，请查看主会话。')
  await new Promise((resolve) => setImmediate(resolve))
  const schedule = harness.calls.find((call) => call.name === 'schedule')
  assert.deepEqual(schedule.args[0], { sessionId: 'session-123' })
  assert.deepEqual(schedule.args[1], { enabled: true, time: '09:30', timezone: 'Asia/Shanghai' })
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
  const duplicate = await panel.actions['confirm-plan'](scope, { value: { confirmed: true } })
  assert.equal(duplicate.toast, '正在等待 DSH 独立授权，请查看主会话。')
  assert.equal(harness.calls.filter((call) => call.name === 'schedule').length, 1)
  const replacement = await panel.actions['prepare-plan'](scope, {
    value: { values: {
      'data.scheduleEnabled': false,
      'data.scheduleTime': '09:45',
      'data.timezone': 'Asia/Shanghai',
    } },
  })
  assert.equal(replacement.toast, '正在等待 DSH 独立授权，请查看主会话。')
  assert.equal(panel.actions['clear-plan'](scope).toast, '正在等待 DSH 独立授权，请查看主会话。')
  assert.equal(harness.calls.filter((call) => call.name === 'schedule').length, 1)
  resolveSchedule({ ok: true })
})

test('canceling a plan preview removes it without schedule or config mutations', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const panel = harness.panels.get('surf-main')
  await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { values: {
      'data.scheduleEnabled': true, 'data.scheduleTime': '09:00', 'data.timezone': 'Asia/Shanghai',
    } },
    locale: 'zh-CN',
  })

  const cancelled = await panel.actions['clear-plan'](scope)
  const snapshots = []
  await panel.data(scope, (value) => snapshots.push(value), { app: '2.3.3', protocol: 1 })
  assert.equal(cancelled.toast, '计划预览已取消，未提交变更。')
  assert.equal(snapshots[0].pendingScheduleText, '没有待确认的日报计划。')
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)
  assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
})

for (const [scenario, schedule, initialToast = '正在等待 DSH 独立授权，请查看主会话。'] of [
  ['an explicit schedule-result-unknown receipt', async () => ({ ok: false, errorCode: 'schedule-result-unknown' })],
  ['an explicit result-unknown receipt', async () => ({ ok: false, errorCode: 'result-unknown' })],
  ['a rejected schedule promise', async () => { throw new Error('no receipt') }],
  ['a synchronous schedule exception', () => { throw new Error('no receipt') }, '操作结果未知，请先检查 DSH 自动化任务。'],
  ['a failure receipt without a code', async () => ({ ok: false })],
  ['an ambiguous timeout receipt', async () => ({ ok: false, errorCode: 'timeout' })],
  ['a denial receipt still marked pending', async () => ({ ok: false, pending: true, errorCode: 'schedule-denied' })],
]) {
  test(`${scenario} freezes the preview and blocks schedule retry`, async () => {
    const harness = createHarness()
    let scheduleCalls = 0
    harness.actions.schedule = () => {
      scheduleCalls += 1
      return schedule()
    }
    registerSurfControls(harness.dshGo, harness.actions)
    const panel = harness.panels.get('surf-main')
    const preview = {
      value: { values: {
        'data.scheduleEnabled': true, 'data.scheduleTime': '09:00', 'data.timezone': 'Asia/Shanghai',
      } },
    }
    await panel.actions['prepare-plan'](scope, preview)
    const confirmation = await readPlanConfirmation(panel)

    assert.equal(panel.actions['confirm-plan'](scope, confirmation).toast, initialToast)
    await new Promise((resolve) => setImmediate(resolve))
    const blocked = '先检查 DSH 自动化任务，不能重试结果未知的写入。'
    assert.equal(panel.actions['clear-plan'](scope).toast, blocked)
    assert.equal((await panel.actions['prepare-plan'](scope, preview)).toast, blocked)
    assert.equal(panel.actions['confirm-plan'](scope, confirmation).toast, blocked)
    const snapshots = []
    await panel.data(scope, (value) => snapshots.push(value))
    assert.equal(snapshots[0].scheduleReadOnly, true)
    assert.match(snapshots[0].pendingScheduleText, /结果未知，请先检查 DSH 自动化任务/u)
    assert.equal(scheduleCalls, 1)
    assert.equal(harness.calls.some((call) => call.name === 'updateConfig'), false)
  })
}

test('schedule confirmation is bound to one displayed preview', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const panel = harness.panels.get('surf-main')
  const preview = (time) => ({ value: { values: {
    'data.scheduleEnabled': true, 'data.scheduleTime': time, 'data.timezone': 'Asia/Shanghai',
  } } })

  await panel.actions['prepare-plan'](scope, preview('09:00'))
  const obsolete = await readPlanConfirmation(panel)
  await panel.actions['prepare-plan'](scope, preview('10:00'))
  assert.match(panel.actions['confirm-plan'](scope, obsolete).toast, /预览已更新/u)
  assert.equal(harness.calls.some((call) => call.name === 'schedule'), false)

  harness.actions.schedule = async (...args) => {
    harness.calls.push({ name: 'schedule', args })
    return { ok: false, errorCode: 'schedule-denied' }
  }
  const current = await readPlanConfirmation(panel)
  assert.match(panel.actions['confirm-plan'](scope, current).toast, /等待/u)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(harness.calls.filter((call) => call.name === 'schedule').length, 1)
  assert.equal(harness.calls.find((call) => call.name === 'schedule').args[1].time, '10:00')
  assert.match((await panel.actions['prepare-plan'](scope, preview('09:00'))).toast, /预览已生成/u)
})

test('expired plan preview cannot create a schedule', async () => {
  const harness = createHarness()
  let now = 1000
  registerSurfControls(harness.dshGo, harness.actions, { now: () => now })
  const panel = harness.panels.get('surf-main')
  await panel.actions['prepare-plan'](scope, {
    surface: 'panels', id: 'surf-main', action: 'prepare-plan',
    value: { values: {
      'data.scheduleEnabled': true, 'data.scheduleTime': '09:00', 'data.timezone': 'Asia/Shanghai',
    } },
    locale: 'zh-CN',
  })
  const confirmation = await readPlanConfirmation(panel)
  now += 120_001

  const expired = await panel.actions['confirm-plan'](scope, confirmation)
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

  assert.equal(result.toast, '请在 Life 主会话的详情 → 插件中打开冲浪设置。')
  assert.equal(harness.calls.length, 0)
})

test('rejects another backend and never presents it as the Life main session', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const result = await harness.handlers.get('surf-command')({
    sessionId: 'external-session',
    backend: 'external-agent',
  }, {
    surface: 'composer.commands', id: 'surf-command', value: { args: 'run' }, locale: 'zh-CN',
  })

  assert.equal(result.toast, '请在 Life 主会话的详情 → 插件中打开冲浪设置。')
  assert.equal(harness.calls.length, 0)
})

test('accepts SDK session identifiers containing slash separators', async () => {
  const harness = createHarness()
  registerSurfControls(harness.dshGo, harness.actions)
  const result = await harness.handlers.get('surf-command')({
    sessionId: 'life/main\\android',
    backend: 'dsh',
  }, {
    surface: 'composer.commands', id: 'surf-command', value: { args: 'run' }, locale: 'zh-CN',
  })

  assert.equal(result.toast, '已提交开始请求。')
  assert.deepEqual(harness.calls.find((call) => call.name === 'start').args, [{ sessionId: 'life/main\\android' }])
})

const pluginKitDir = process.env.DSH_GO_PLUGIN_KIT
test('package main activates through the official SDK createTestHost', {
  skip: !pluginKitDir,
}, async () => {
  const { createTestHost } = await import(pathToFileURL(join(pluginKitDir, 'lib/testing.js')).href)
  const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)))
  const packageJson = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
  const host = createTestHost({ dir: packageDirectory, pkg: packageJson })
  try {
    const entry = await import(pathToFileURL(join(packageDirectory, packageJson.main)).href)
    entry.apply(host.ctx)
    const contributions = host.contributions()
    assert.equal(contributions.issues.length, 0)
    assert.equal(contributions.contributes.panels[0].ready, true)
    assert.equal(contributions.contributes['composer.commands'][0].ready, true)
    assert.ok(host.registrations().panels.includes('surf-main'))
    assert.ok(host.registrations().handlers.includes('surf-command'))
    const panel = await host.view('surf-main', { sessionId: 'life/main\\android' }, { app: '2.3.3', locale: 'zh-CN' })
    assert.deepEqual(panel.view.items.map((item) => item.label), ['概览', '兴趣', '计划', '历史', '权限', '诊断'])
    const status = await host.invoke('surf-command', {
      surface: 'composer.commands',
      scope: { sessionId: 'life/main\\android' },
      value: { args: 'status' },
      locale: 'zh-CN',
    })
    assert.ok(status.effects.some((effect) => effect.type === 'toast' && effect.text.includes('宿主能力缺失')))
  } finally {
    host.dispose()
  }
})

test('the official SDK accepts scoped schedule preview actions', { skip: !pluginKitDir }, async () => {
  const { createTestHost } = await import(pathToFileURL(join(pluginKitDir, 'lib/testing.js')).href)
  const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)))
  const host = createTestHost({ dir: packageDirectory })
  const { actions, calls } = createHarness()
  const target = { sessionId: 'life/main' }
  registerSurfControls(host.dshGo, actions)
  const panelEvent = { surface: 'panel', scope: target, userGesture: true }
  try {
    await host.invoke('surf-main', {
      ...panelEvent, action: 'prepare-plan', value: { values: {
        'data.scheduleEnabled': true, 'data.scheduleTime': '09:00', 'data.timezone': 'Asia/Shanghai',
      } },
    })
    const feed = host.subscribe('surf-main', target)
    await feed.settled
    assert.deepEqual(feed.errors, [])
    const [{ action }] = feed.data.scheduleConfirmation
    assert.match(feed.data.pendingScheduleText, /每日 09:00/u)
    const result = await host.invoke('surf-main', { ...panelEvent, action: action.id, value: action.args })
    assert.deepEqual(result.issues, [])
    assert.ok(result.effects.some((effect) => effect.type === 'toast' && effect.text.includes('独立授权')))
    assert.deepEqual(calls.find((call) => call.name === 'schedule').args, [target, {
      enabled: true, time: '09:00', timezone: 'Asia/Shanghai',
    }])
  } finally {
    host.dispose()
  }
})

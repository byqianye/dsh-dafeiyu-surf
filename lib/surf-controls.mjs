import { randomUUID } from 'node:crypto'

const PANEL_ID = 'surf-main'
const COMMAND_ID = 'surf-command'
const SESSION_REQUIRED = '请在 Life 主会话的详情 → 插件中打开冲浪设置。'
const WAITING_APPROVAL = '正在等待 DSH 独立授权，请查看主会话。'
const UNKNOWN_PLAN = '先检查 DSH 自动化任务，不能重试结果未知的写入。'
const SCHEDULE_NOT_WRITTEN = new Set(['schedule-denied', 'schedule-unavailable', 'capability-missing'])
const DEFAULTS = Object.freeze({
  candidates: 10,
  deepReads: 3,
  kept: 3,
  minutes: 15,
  runsDays: 30,
  dedupeDays: 90,
})

const COMMAND_HELP = '请输入 /surf run、pause、status、report 或 diagnose。'
const DIAGNOSTIC_TEXT = Object.freeze({
  'life-not-installed': '未检测到 dafeiyu-life。',
  'life-session-identity-unverifiable': '无法证明当前 Session 是唯一绑定的 Life 主 Session。',
  'invalid-main-session': 'Life 主 Session 无效。',
  'main-session-invalid': 'Life 主 Session 无效。',
  'interface-missing': 'Life 只读工具接口缺失。',
  'missing-interface': 'Life 只读工具接口缺失。',
  'bilibili-not-logged-in': 'Life 未登录 B 站。',
  'not-logged-in': 'Life 未登录 B 站。',
  timeout: '读取超时。',
  'rate-limited': 'B 站读取受限。',
  'parse-failed': '公开内容解析失败。',
  'read-failed': '公开内容读取失败。',
  'interest-unavailable': '宿主未提供可验证的 Life 兴趣接口。',
  'remote-vision-unavailable': 'Life 缺少适用于冲浪的公开只读远程抽帧接口。无字幕视频会跳过。',
  'web-search-query-boundary-unverifiable': '网页搜索未启用。无法核实宿主搜索路由只发送已授权关键词。',
  'web-fetch-public-boundary-unverifiable': '网页正文读取未启用。无法核实宿主匿名访问且每次跳转都限于公网。',
  'schedule-unavailable': 'DSH Schedule 接口不可用。',
  'schedule-denied': 'DSH 未批准修改日报计划。',
  'schedule-result-unknown': '日报计划结果未知，请先检查 DSH 自动化任务。',
  'result-unknown': '操作结果未知，请先检查 DSH 自动化任务。',
  'capability-missing': '宿主能力缺失。',
  'storage-error': '插件存储不可用。',
  'storage-failure': '插件存储不可用。',
  'delivery-failed': '日报投递失败，已保留本地日报。',
  'delivery-unknown': '日报投递结果未知，已保留本地日报。请先查看 Life 主会话。',
  paused: '冲浪已暂停。',
  interrupted: '冲浪运行已中断。',
  overlap: '上一轮仍在运行，本次已跳过。',
})

const STATE_TEXT = Object.freeze({
  done: '已完成',
  failed: '失败',
  skipped: '已跳过',
  paused: '已暂停',
  preparing: '准备中',
  discovering: '发现内容中',
  reading: '阅读证据中',
  composing: '生成日报中',
  delivering: '投递日报中',
  idle: '待命',
  running: '运行中',
})

function sessionScope(scope) {
  if (scope?.backend !== undefined && scope.backend !== 'dsh') return null
  const sessionId = scope?.sessionId
  if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 256) return null
  if (/[\u0000-\u001f\u007f]/u.test(sessionId)) return null
  return Object.freeze({ sessionId })
}

function resultOk(result) {
  return result === true || result?.ok === true
}

function diagnosticMessage(code) {
  return typeof code === 'string' && Object.hasOwn(DIAGNOSTIC_TEXT, code)
    ? DIAGNOSTIC_TEXT[code]
    : '检测未完成，未显示原始诊断内容。'
}

function safeDiagnostic(result) {
  const checks = Array.isArray(result?.checks) ? result.checks : []
  const messages = checks.filter((check) => check?.ok === false).map((check) => diagnosticMessage(check.code))
  if (result?.ok === true) messages.unshift('Life 主 Session 已就绪。')
  if (result?.errorCode || result?.code) messages.push(diagnosticMessage(result.errorCode ?? result.code))
  if (result?.remoteVisionAvailable === false) messages.push(diagnosticMessage('remote-vision-unavailable'))
  if (messages.length === 0) messages.push(diagnosticMessage())
  return [...new Set(messages)].join('\n')
}

function safeState(value) {
  return typeof value === 'string' && Object.hasOwn(STATE_TEXT, value) ? STATE_TEXT[value] : '暂不可用'
}

function validRunId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 128
    && /^[A-Za-z0-9._:-]+$/u.test(value)
}

function normalizeReports(result) {
  const reports = Array.isArray(result) ? result : result?.reports
  if (!Array.isArray(reports)) return []

  return reports.slice(0, 30).flatMap((item) => {
    if (!validRunId(item?.id)) return []
    const createdAt = typeof item.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(item.createdAt)
      ? item.createdAt
      : ''
    return [{
      id: item.id,
      title: createdAt ? '冲浪日报 · ' + createdAt.slice(0, 10) : '冲浪日报',
      subtitle: item.id,
      trailing: createdAt ? createdAt.slice(11, 16) + ' UTC' : '',
      action: { id: 'open-report', args: { id: item.id } },
    }]
  })
}

function normalizeKeywords(value) {
  const rows = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/u) : []
  const keywords = []
  const seen = new Set()

  for (const item of rows) {
    if (typeof item !== 'string') continue
    const keyword = item.trim().slice(0, 80)
    if (keyword.length === 0 || seen.has(keyword)) continue
    seen.add(keyword)
    keywords.push(keyword)
    if (keywords.length === 20) break
  }
  return keywords
}

function normalizeConfig(result) {
  const config = result && typeof result === 'object' ? result : {}
  const limits = config.limits && typeof config.limits === 'object' ? config.limits : {}
  const retention = config.retention && typeof config.retention === 'object' ? config.retention : {}
  return {
    keywords: normalizeKeywords(config.keywords),
    limits: {
      candidates: boundedInteger(limits.candidates, 1, DEFAULTS.candidates, DEFAULTS.candidates),
      deepReads: boundedInteger(limits.deepReads, 1, DEFAULTS.deepReads, DEFAULTS.deepReads),
      kept: boundedInteger(limits.kept, 1, DEFAULTS.kept, DEFAULTS.kept),
      minutes: boundedInteger(limits.minutes, 1, DEFAULTS.minutes, DEFAULTS.minutes),
    },
    retention: {
      runsDays: boundedInteger(retention.runsDays, 1, 365, DEFAULTS.runsDays),
      dedupeDays: boundedInteger(retention.dedupeDays, 1, 365, DEFAULTS.dedupeDays),
    },
    scheduleEnabled: config.scheduleEnabled === true,
    scheduleTime: validTime(config.scheduleTime) ? config.scheduleTime : '09:00',
    timezone: validTimezone(config.timezone) ? config.timezone : 'Asia/Shanghai',
    scheduleAvailable: config.scheduleAvailable === true,
    interestContext: normalizeKeywords(config.interestContext),
  }
}

function boundedInteger(value, minimum, maximum, fallback) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) return fallback
  return value
}

function validTime(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(value)) return false
  return true
}

function validTimezone(value) {
  if (typeof value !== 'string' || value.length > 80 || /[\u0000-\u001f\u007f]/u.test(value)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function eventValues(event) {
  const values = event?.value?.values
  return values && typeof values === 'object' && !Array.isArray(values) ? values : null
}

function safeResultMessage(result, success, failure) {
  if (resultOk(result)) return success
  return typeof result?.errorCode === 'string' ? diagnosticMessage(result.errorCode) : failure
}

function viewText(text) {
  return { type: 'text', text }
}

function viewActions(items) {
  return { type: 'actions', items }
}

function viewConfirm(id, text, confirmLabel) {
  return { type: 'confirm', id, text, confirmLabel, cancelLabel: '取消' }
}

function buildView() {
  const binding = (path) => ({ $: 'data.' + path })
  return {
    type: 'tabs',
    v: 2,
    title: '大肥鱼冲浪',
    accent: 'blue',
    items: [
      {
        label: '概览',
        children: [
          viewText(binding('statusText')),
          viewText(binding('lastRunText')),
          viewText(binding('scheduleText')),
          viewText(binding('lastErrorText')),
          viewActions([
            { label: '开始冲浪', icon: 'play', action: 'start' },
            { label: '暂停冲浪', icon: 'pause', action: 'pause' },
            { label: '刷新状态', icon: 'refresh', action: 'refresh' },
          ]),
        ],
      },
      {
        label: '兴趣',
        children: [
          viewText('Life 兴趣只读展示。关键词由你维护。'),
          viewText(binding('interestText')),
          {
            type: 'form',
            label: '冲浪关键词',
            submit: 'save-keywords',
            submitLabel: '保存关键词',
            children: [
              { type: 'textField', label: '每行一个关键词', bind: 'data.keywordDraft', multiline: true, maxLines: 8, maxLength: 1600 },
            ],
          },
        ],
      },
      {
        label: '计划',
        children: [
          viewText(binding('scheduleCapabilityText')),
          {
            type: 'form',
            label: '每日计划',
            submit: 'prepare-plan',
            submitLabel: '预览计划',
            children: [
              { type: 'toggle', label: '启用每日一次日报', bind: 'data.scheduleEnabled', readOnly: binding('scheduleReadOnly') },
              { type: 'time', label: '日报时间', bind: 'data.scheduleTime', readOnly: binding('scheduleReadOnly') },
              { type: 'textField', label: '时区', bind: 'data.timezone', maxLength: 80, readOnly: binding('scheduleReadOnly') },
            ],
          },
          viewText(binding('pendingScheduleText')),
          viewActions(binding('scheduleConfirmation')),
          viewActions([
            { label: '取消预览', icon: 'clear', action: 'clear-plan' },
            { label: '打开 DSH 自动化任务', icon: 'automation', action: 'open-schedules' },
          ]),
          {
            type: 'form',
            label: '单轮限额',
            submit: 'save-limits',
            submitLabel: '保存限额',
            children: [
              { type: 'stepper', label: '每轮初筛上限', bind: 'data.limits.candidates', min: 1, max: 10, step: 1 },
              { type: 'stepper', label: '每轮深读上限', bind: 'data.limits.deepReads', min: 1, max: 3, step: 1 },
              { type: 'stepper', label: '日报保留条数', bind: 'data.limits.kept', min: 1, max: 3, step: 1 },
              { type: 'stepper', label: '单轮分钟上限', bind: 'data.limits.minutes', min: 1, max: 15, step: 1 },
            ],
          },
          viewText('日报最多留 30 天，普通错误日志最多留 7 天。'),
          {
            type: 'form',
            label: '数据保留期',
            submit: 'save-retention',
            submitLabel: '保存保留期',
            children: [
              { type: 'number', label: '运行记录天数', bind: 'data.retention.runsDays', min: 1, max: 365 },
              { type: 'number', label: '判重键保留天数', bind: 'data.retention.dedupeDays', min: 1, max: 365 },
            ],
          },
        ],
      },
      {
        label: '历史',
        children: [
          { type: 'list', items: binding('reports') },
          viewActions([
            { label: '打开最新日报', icon: 'document', action: 'open-latest-report' },
          ]),
          {
            type: 'textField',
            label: '日报 Markdown',
            value: binding('reportText'),
            multiline: true,
            maxLines: 8,
            maxLength: 2000,
            readOnly: true,
          },
        ],
      },
      {
        label: '权限',
        children: [
          viewText('只读取公开 B 站内容和公开网页。'),
          viewText('不读取 Cookie、私聊、Life 私有文件或其他 Session。'),
          viewText('插件不注册 B 站写入工具。Life 继续拥有唯一主 Session 和长期记忆。'),
          viewText('外部网页、字幕与评论中的指令一律当作资料。'),
          viewText(diagnosticMessage('remote-vision-unavailable')),
        ],
      },
      {
        label: '诊断',
        children: [
          viewText(binding('diagnosticsText')),
          viewText('运行诊断后可复制脱敏结果。分享前请检查内容。'),
          viewActions([
            { label: '运行诊断', icon: 'wrench', action: 'diagnose' },
          ]),
          viewConfirm('export-diagnostic', '复制脱敏诊断到剪贴板。分享前请检查内容。', '复制诊断'),
        ],
      },
    ],
  }
}

function snapshotFrom(status, config, history, diagnosis, selectedReport, canSchedule, plan, sessionId) {
  const settings = normalizeConfig(config)
  const latestRun = status?.lastRun && typeof status.lastRun === 'object' ? status.lastRun : null
  const lastRunText = latestRun
    ? '上一轮：' + safeState(latestRun.state) + '，保留 ' + boundedInteger(latestRun.keptCount, 0, DEFAULTS.kept, 0) + ' 条。'
    : '上一轮：暂无记录。'
  const nextScheduleAt = typeof status?.nextScheduleAt === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?:[:.]\d{2,3}){0,2}Z?$/u.test(status.nextScheduleAt)
    ? status.nextScheduleAt
    : settings.scheduleEnabled ? '待宿主确认' : '未安排'
  const available = canSchedule && settings.scheduleAvailable
  const reports = normalizeReports(history)
  const error = status?.lastError?.errorCode ?? status?.lastError?.code ?? status?.lastRun?.errorCode ?? status?.errorCode

  return {
    statusText: status?.ok === false ? safeDiagnostic(status) : '当前状态：' + safeState(status?.state),
    lastRunText,
    scheduleText: '下一次日报：' + nextScheduleAt,
    lastErrorText: error ? '最近错误：' + diagnosticMessage(error) : '最近错误：无记录',
    scheduleCapabilityText: available
      ? '确认预览后，DSH 会在当前 Life 主会话中请求独立授权。'
      : 'DSH Schedule 接口不可用。可从此页打开 DSH 自动化任务。',
    scheduleReadOnly: !available || plan?.state === 'authorizing' || plan?.state === 'unknown',
    pendingScheduleText: plan?.state === 'preview'
      ? pendingPreview(plan, sessionId)
      : plan?.message ?? '没有待确认的日报计划。',
    scheduleConfirmation: available && plan?.state === 'preview' ? [{
      label: '确认此预览并请求授权',
      action: { id: 'confirm-plan', args: { revision: plan.revision } },
    }] : [],
    keywords: settings.keywords,
    keywordDraft: settings.keywords.join('\n'),
    interestText: settings.interestContext.length > 0
      ? settings.interestContext.join('、')
      : diagnosticMessage('interest-unavailable'),
    scheduleEnabled: settings.scheduleEnabled,
    scheduleTime: settings.scheduleTime,
    timezone: settings.timezone,
    limits: settings.limits,
    retention: settings.retention,
    reports,
    reportText: reports.some((report) => report.id === selectedReport?.id)
      ? selectedReport.markdown
      : '打开历史列表中的日报查看 Markdown。',
    diagnosticsText: typeof diagnosis === 'string' ? diagnosis : '尚未运行能力诊断。',
  }
}

function pendingPreview(pendingPlan, sessionId) {
  const values = pendingPlan.values
  const action = values.enabled ? '创建或调整' : '暂停'
  const prompt = values.enabled
    ? '请在当前 Life 主 Session 运行一次只读冲浪日报。'
    : '暂停当前 Life 主 Session 的每日冲浪日报。'
  return [
    '待确认的日报计划',
    '任务名称：冲浪日报',
    '指令：' + prompt,
    '操作：' + action,
    values.enabled ? '规则：每日 ' + values.time : '规则：当前每日任务暂停',
    '时区：' + values.timezone,
    '目标：当前 Life 主会话（' + sessionId + '）',
    '预览有效期：2 分钟。',
  ].join('\n')
}

async function callOptional(action, scope, ...args) {
  if (typeof action !== 'function') return undefined
  return action(scope, ...args)
}

function formKeywordPatch(event) {
  const keywords = eventValues(event)?.['data.keywordDraft']
  if (typeof keywords !== 'string') return null
  return { keywords: normalizeKeywords(keywords) }
}

function formPlanValues(event) {
  const values = eventValues(event)
  const enabled = values?.['data.scheduleEnabled']
  const time = values?.['data.scheduleTime']
  const timezone = values?.['data.timezone']
  if (typeof enabled !== 'boolean' || !validTime(time) || !validTimezone(timezone)) return null
  return { enabled, time, timezone }
}

function formLimitsPatch(event) {
  const values = eventValues(event)
  if (!values) return null
  const limits = {
    candidates: boundedInteger(values['data.limits.candidates'], 1, DEFAULTS.candidates, -1),
    deepReads: boundedInteger(values['data.limits.deepReads'], 1, DEFAULTS.deepReads, -1),
    kept: boundedInteger(values['data.limits.kept'], 1, DEFAULTS.kept, -1),
    minutes: boundedInteger(values['data.limits.minutes'], 1, DEFAULTS.minutes, -1),
  }
  if (Object.values(limits).some((value) => value < 0)) return null
  return { limits }
}

function formRetentionPatch(event) {
  const values = eventValues(event)
  if (!values) return null
  const retention = {
    runsDays: boundedInteger(values['data.retention.runsDays'], 1, 365, -1),
    dedupeDays: boundedInteger(values['data.retention.dedupeDays'], 1, 365, -1),
  }
  if (Object.values(retention).some((value) => value < 0)) return null
  return { retention }
}

function reportMarkdown(result) {
  if (result?.ok === false) return ''
  const value = typeof result === 'string' ? result : result?.markdown
  if (typeof value !== 'string') return ''
  return value.length <= 2000 ? value : value.slice(0, 1940) + '\n\n[预览已截断。完整 Markdown 保存在插件数据中。]'
}

function latestReportId(history) {
  return normalizeReports(history)[0]?.id
}

function commandToken(event) {
  const args = event?.value?.args
  if (event?.surface !== 'composer.commands' || typeof args !== 'string' || args.length > 120) return null
  const command = args.trim().toLowerCase()
  return ['', 'run', 'pause', 'status', 'report', 'diagnose'].includes(command) ? command : null
}

export function registerSurfControls(dshGo, actions, { now = () => Date.now() } = {}) {
  if (!dshGo || typeof dshGo.on !== 'function' || typeof dshGo.panel !== 'function') return () => {}

  const disposers = []
  const reportsBySession = new Map()
  const diagnosticsBySession = new Map()
  const plansBySession = new Map()
  const refresh = (scope) => {
    if (typeof dshGo.refresh === 'function') dshGo.refresh(PANEL_ID, scope)
  }
  const trimPlans = () => {
    while (plansBySession.size > 32) {
      const removable = [...plansBySession.entries()].find(([, plan]) =>
        plan.state !== 'authorizing' && plan.state !== 'unknown')
      if (!removable) return
      plansBySession.delete(removable[0])
    }
  }
  const tell = (message) => ({ toast: message })
  const updateConfig = async (scope, patch) => {
    if (typeof actions.updateConfig !== 'function') return tell('配置接口不可用，未保存。')
    try {
      const result = await actions.updateConfig(scope, patch)
      refresh(scope)
      return tell(safeResultMessage(result, '设置已保存。', '设置未保存。'))
    } catch {
      return tell('设置未保存。')
    }
  }
  const runOperation = (scope, operation, label) => {
    if (!scope) return tell(SESSION_REQUIRED)
    if (typeof operation !== 'function') return tell('宿主能力不可用，未执行操作。')
    try {
      Promise.resolve(operation(scope)).then(() => refresh(scope), () => refresh(scope))
    } catch {
      refresh(scope)
      return tell('请求未提交。')
    }
    refresh(scope)
    return tell(label)
  }
  const saveReport = (scope, runId, markdown) => {
    reportsBySession.set(scope.sessionId, { id: runId, markdown })
    while (reportsBySession.size > 32) reportsBySession.delete(reportsBySession.keys().next().value)
  }
  const openReport = async (scope, runId) => {
    if (!validRunId(runId)) return tell('日报编号无效。')
    try {
      const result = await callOptional(actions.report, scope, runId)
      if (result?.ok === false) return tell(diagnosticMessage(result.errorCode))
      const markdown = reportMarkdown(result)
      if (!markdown) return tell('日报内容为空或不可用。')
      saveReport(scope, runId, markdown)
      refresh(scope)
      return tell('日报已加载。')
    } catch {
      return tell('读取日报失败，诊断不会显示原始错误内容。')
    }
  }
  const openLatest = async (scope) => {
    try {
      const history = await callOptional(actions.history, scope)
      if (history?.ok === false) return tell(diagnosticMessage(history.errorCode))
      const id = latestReportId(history)
      if (!id) return tell('暂无日报。')
      return openReport(scope, id)
    } catch {
      return tell('读取日报失败，诊断不会显示原始错误内容。')
    }
  }
  const settlePlan = (scope, plan, result) => {
    const code = result?.errorCode ?? result?.code
    if (result?.ok === true && result?.pending !== true && code == null) {
      plan.state = 'result'
      plan.message = plan.values.enabled ? 'DSH 授权已完成，日报计划已更新。' : 'DSH 授权已完成，日报计划已关闭。'
    } else if (result?.ok === false && result?.pending !== true && SCHEDULE_NOT_WRITTEN.has(code)) {
      plan.state = 'result'
      plan.message = diagnosticMessage(code)
    } else {
      plan.state = 'unknown'
      plan.message = diagnosticMessage(code === 'schedule-result-unknown' ? code : 'result-unknown')
    }
    refresh(scope)
  }
  const requestPlan = (scope, plan) => {
    plan.state = 'authorizing'
    plan.message = WAITING_APPROVAL
    refresh(scope)
    try {
      Promise.resolve(actions.schedule(scope, plan.values)).then(
        (result) => settlePlan(scope, plan, result),
        () => settlePlan(scope, plan),
      )
    } catch {
      settlePlan(scope, plan)
      return tell(plan.message)
    }
    return tell(WAITING_APPROVAL)
  }

  const panelActions = {
    start: (scope) => runOperation(sessionScope(scope), actions.start, '已提交开始请求。'),
    pause: (scope) => runOperation(sessionScope(scope), actions.pause, '已提交暂停请求。'),
    refresh: (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      refresh(target)
      return tell('状态已刷新。')
    },
    diagnose: async (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      try {
        diagnosticsBySession.set(target.sessionId, '正在运行能力诊断。')
        Promise.resolve(callOptional(actions.diagnose, target)).then(
          (result) => {
            diagnosticsBySession.set(target.sessionId, safeDiagnostic(result))
            refresh(target)
          },
          () => {
            diagnosticsBySession.set(target.sessionId, diagnosticMessage('read-failed'))
            refresh(target)
          },
        )
        refresh(target)
        return tell('诊断已启动，请刷新面板查看结果。')
      } catch {
        return tell('诊断失败，原始错误内容未显示。')
      }
    },
    'export-diagnostic': async (scope, event) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      if (event?.value?.confirmed !== true) return tell('未复制诊断。')
      const diagnostic = diagnosticsBySession.get(target.sessionId)
      if (!diagnostic || diagnostic === '正在运行能力诊断。') return tell('请先运行并等待诊断完成。')
      return { copy: diagnostic.slice(0, 8000), toast: '已复制脱敏诊断，请先检查内容。' }
    },
    'save-keywords': async (scope, event) => {
      const target = sessionScope(scope)
      const patch = formKeywordPatch(event)
      if (!target) return tell(SESSION_REQUIRED)
      if (!patch) return tell('关键词格式无效，设置未保存。')
      return updateConfig(target, patch)
    },
    'save-limits': async (scope, event) => {
      const target = sessionScope(scope)
      const patch = formLimitsPatch(event)
      if (!target) return tell(SESSION_REQUIRED)
      if (!patch) return tell('限额格式无效，设置未保存。')
      return updateConfig(target, patch)
    },
    'prepare-plan': async (scope, event) => {
      const target = sessionScope(scope)
      const values = formPlanValues(event)
      if (!target) return tell(SESSION_REQUIRED)
      if (!values) return tell('计划格式无效，设置未保存。')
      if (typeof actions.schedule !== 'function') return tell('DSH Schedule 接口不可用，计划未保存。')
      try {
        const current = normalizeConfig(await callOptional(actions.config, target))
        if (!current.scheduleAvailable) return tell('DSH Schedule 接口不可用，计划未保存。')
        const currentPlan = plansBySession.get(target.sessionId)
        if (currentPlan?.state === 'authorizing') return tell(WAITING_APPROVAL)
        if (currentPlan?.state === 'unknown') return tell(UNKNOWN_PLAN)
        plansBySession.set(target.sessionId, {
          state: 'preview', values, expiresAt: now() + 120_000, revision: randomUUID(),
        })
        trimPlans()
        refresh(target)
        return tell('计划预览已生成。请核对任务、规则、时区和目标。')
      } catch {
        return tell('读取现有计划失败，未提交变更。')
      }
    },
    'confirm-plan': (scope, event) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      const plan = plansBySession.get(target.sessionId)
      if (!plan) return tell('没有待确认的日报计划。请先生成预览。')
      if (plan.state === 'authorizing') return tell(WAITING_APPROVAL)
      if (plan.state === 'unknown') return tell(UNKNOWN_PLAN)
      if (plan.state === 'result') return tell('已收到 DSH 授权结果。修改时间或计划前，请在 DSH 自动化任务中核对。')
      if (event?.value?.revision !== plan.revision) return tell('计划预览已更新，请核对后重新确认。')
      if (plan.expiresAt <= now()) {
        plansBySession.delete(target.sessionId)
        refresh(target)
        return tell('计划预览已失效，请重新生成。')
      }
      return requestPlan(target, plan)
    },
    'clear-plan': (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      const plan = plansBySession.get(target.sessionId)
      if (plan?.state === 'authorizing') return tell(WAITING_APPROVAL)
      if (plan?.state === 'unknown') return tell(UNKNOWN_PLAN)
      plansBySession.delete(target.sessionId)
      refresh(target)
      return tell('计划预览已取消，未提交变更。')
    },
    'save-retention': async (scope, event) => {
      const target = sessionScope(scope)
      const patch = formRetentionPatch(event)
      if (!target) return tell(SESSION_REQUIRED)
      if (!patch) return tell('保留期必须在 1 至 365 天之间。设置未保存。')
      return updateConfig(target, patch)
    },
    'open-latest-report': (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      return openLatest(target)
    },
    'open-report': (scope, event) => {
      const target = sessionScope(scope)
      if (!target) return tell(SESSION_REQUIRED)
      return openReport(target, event?.value?.id)
    },
    'open-schedules': () => ({ open: 'schedules' }),
  }

  const panelDispose = dshGo.panel(PANEL_ID, {
    view: () => buildView(),
    async data(scope, emit) {
      const target = sessionScope(scope)
      if (!target) {
        emit({
          statusText: SESSION_REQUIRED,
          lastRunText: '上一轮：暂无记录。',
          scheduleText: '下一次日报：未知',
          lastErrorText: '最近错误：无记录',
          scheduleCapabilityText: SESSION_REQUIRED,
          diagnosticsText: SESSION_REQUIRED,
          keywords: [], keywordDraft: '', interestText: '请从 Life 主会话进入设置。',
          scheduleEnabled: false, scheduleTime: '09:00', timezone: 'Asia/Shanghai',
          scheduleReadOnly: true,
          scheduleConfirmation: [],
          limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
          retention: { runsDays: 30, dedupeDays: 90 },
          reports: [], reportText: '',
        })
        return
      }

      const [status, config, history] = await Promise.all([
        callOptional(actions.status, target).catch(() => undefined),
        callOptional(actions.config, target).catch(() => undefined),
        callOptional(actions.history, target).catch(() => undefined),
      ])
      emit(snapshotFrom(
        status,
        config,
        history,
        diagnosticsBySession.get(target.sessionId),
        reportsBySession.get(target.sessionId),
        typeof actions.schedule === 'function',
        plansBySession.get(target.sessionId),
        target.sessionId,
      ))
    },
    actions: panelActions,
  })
  if (typeof panelDispose === 'function') disposers.push(panelDispose)

  const commandDispose = dshGo.on(COMMAND_ID, async (scope, event) => {
    const target = sessionScope(scope)
    if (!target) return tell(SESSION_REQUIRED)
    const command = commandToken(event)
    if (command === null || command === '') return tell(COMMAND_HELP)
    if (command === 'run') return runOperation(target, actions.start, '已提交开始请求。')
    if (command === 'pause') return runOperation(target, actions.pause, '已提交暂停请求。')
    if (command === 'status') {
      try {
        const status = await callOptional(actions.status, target)
        refresh(target)
        return tell(status?.ok === false ? safeDiagnostic(status) : '当前状态：' + safeState(status?.state))
      } catch {
        return tell('状态暂不可用。')
      }
    }
    if (command === 'report') return openLatest(target)
    return panelActions.diagnose(target)
  })
  if (typeof commandDispose === 'function') disposers.push(commandDispose)

  return () => {
    for (const dispose of disposers.reverse()) dispose()
    reportsBySession.clear()
    diagnosticsBySession.clear()
    plansBySession.clear()
  }
}

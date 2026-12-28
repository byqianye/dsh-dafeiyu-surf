const PANEL_ID = 'surf-main'
const COMMAND_ID = 'surf-command'
const DEFAULTS = Object.freeze({
  candidates: 10,
  deepReads: 3,
  kept: 3,
  minutes: 15,
  reportsDays: 30,
  errorsDays: 7,
  runsDays: 30,
  dedupeDays: 90,
})

const COMMAND_HELP = '命令格式无效，请使用 /surf run、pause、status、report 或 diagnose。'
const DIAGNOSTIC_TEXT = Object.freeze({
  'life-not-installed': '未检测到 dafeiyu-life。',
  'invalid-main-session': 'Life 主 Session 无效。',
  'main-session-invalid': 'Life 主 Session 无效。',
  'interface-missing': 'Life 只读工具接口缺失。',
  'missing-interface': 'Life 只读工具接口缺失。',
  'bilibili-not-logged-in': 'Life 未登录 B 站。',
  timeout: '读取超时。',
  'rate-limited': 'B 站读取受限。',
  'parse-failed': '公开内容解析失败。',
  'schedule-unavailable': 'DSH Schedule 接口不可用。',
  'capability-missing': '宿主能力缺失。',
  'storage-error': '插件存储不可用。',
  'delivery-failed': '日报投递失败，已保留本地日报。',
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
  const sessionId = scope?.sessionId
  if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 256) return null
  if (/[\u0000-\u001f\u007f/\\]/u.test(sessionId)) return null
  return Object.freeze({ sessionId })
}

function resultOk(result) {
  return result === true || result?.ok === true
}

function diagnosticMessage(code) {
  return DIAGNOSTIC_TEXT[code] ?? '检测未完成，未显示原始诊断内容。'
}

function safeDiagnostic(result) {
  if (result?.ok === true) return 'Life 主 Session 已就绪。'

  const checks = Array.isArray(result?.checks) ? result.checks : []
  const failed = checks.filter((check) => check?.ok === false)
  const messages = [...new Set(failed.map((check) => diagnosticMessage(check?.code)))]
  if (messages.length > 0) return messages.join('\n')

  if (typeof result?.errorCode === 'string') return diagnosticMessage(result.errorCode)
  if (typeof result?.code === 'string') return diagnosticMessage(result.code)
  return '检测未完成，未显示原始诊断内容。'
}

function safeState(value) {
  if (typeof value !== 'string') return '状态暂不可用。'
  return STATE_TEXT[value] ?? '状态暂不可用。'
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
    const createdAt = typeof item.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}(?:T[^\r\n]{0,32})?$/u.test(item.createdAt)
      ? item.createdAt
      : ''
    return [{
      id: item.id,
      title: createdAt ? '冲浪日报 · ' + createdAt.slice(0, 10) : '冲浪日报',
      subtitle: item.id,
      trailing: createdAt ? createdAt.slice(11, 16) : '',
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
      reportsDays: boundedInteger(retention.reportsDays, 1, 365, DEFAULTS.reportsDays),
      errorsDays: boundedInteger(retention.errorsDays, 1, 365, DEFAULTS.errorsDays),
      runsDays: boundedInteger(retention.runsDays, 1, 365, DEFAULTS.runsDays),
      dedupeDays: boundedInteger(retention.dedupeDays, 1, 365, DEFAULTS.dedupeDays),
    },
    scheduleEnabled: config.scheduleEnabled === true,
    scheduleTime: validTime(config.scheduleTime) ? config.scheduleTime : '08:00',
    timezone: validTimezone(config.timezone) ? config.timezone : 'Asia/Shanghai',
    remoteVisionEnabled: config.remoteVisionEnabled === true,
    scheduleAvailable: config.scheduleAvailable !== false,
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
  const value = event?.value
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.submitted === false) return null
  const values = value.values && typeof value.values === 'object' ? value.values : value
  if (Array.isArray(values)) return null
  return values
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

function buildView() {
  const binding = (path) => ({ $: 'data.' + path })
  return {
    type: 'tabs',
    v: 2,
    title: '大肥鱼冲浪',
    accent: 'app',
    items: [
      {
        label: '概览',
        children: [
          viewText(binding('statusText')),
          viewText(binding('lastRunText')),
          viewText(binding('scheduleText')),
          viewActions([
            { label: '开始冲浪', icon: 'play', style: 'primary', action: 'start' },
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
          viewText('每日任务写入当前会话。提交计划即表示你确认在所示当地时间与时区创建或调整任务。'),
          viewText('目标：当前 Life 主 Session。DSH Schedule 能力不可用时，计划控件只读。'),
          {
            type: 'form',
            label: '每日计划与限额',
            submit: 'prepare-plan',
            submitLabel: '预览计划',
            children: [
              { type: 'toggle', label: '启用每日一次日报', bind: 'data.scheduleEnabled', readOnly: binding('scheduleReadOnly') },
              { type: 'time', label: '日报时间', bind: 'data.scheduleTime', readOnly: binding('scheduleReadOnly') },
              { type: 'textField', label: '时区', bind: 'data.timezone', maxLength: 80 },
              { type: 'toggle', label: '允许少量远程抽帧', bind: 'data.remoteVisionEnabled' },
              { type: 'number', label: '每轮初筛上限', bind: 'data.limits.candidates', min: 1, max: 10, step: 1 },
              { type: 'number', label: '每轮深读上限', bind: 'data.limits.deepReads', min: 1, max: 3, step: 1 },
              { type: 'number', label: '日报保留条数', bind: 'data.limits.kept', min: 1, max: 3, step: 1 },
              { type: 'number', label: '单轮分钟上限', bind: 'data.limits.minutes', min: 1, max: 15, step: 1 },
            ],
          },
          viewText(binding('pendingScheduleText')),
          viewActions([
            { label: '确认日报计划', icon: 'check', style: 'primary', action: 'confirm-plan' },
            { label: '取消预览', icon: 'clear', action: 'clear-plan' },
          ]),
          {
            type: 'form',
            label: '数据保留期',
            submit: 'save-retention',
            submitLabel: '保存保留期',
            children: [
              { type: 'number', label: '日报保留天数', bind: 'data.retention.reportsDays', min: 1, max: 365, step: 1 },
              { type: 'number', label: '错误日志天数', bind: 'data.retention.errorsDays', min: 1, max: 365, step: 1 },
              { type: 'number', label: '运行记录天数', bind: 'data.retention.runsDays', min: 1, max: 365, step: 1 },
              { type: 'number', label: '判重键保留天数', bind: 'data.retention.dedupeDays', min: 1, max: 365, step: 1 },
            ],
          },
          viewActions([
            { label: '打开 DSH 自动化任务', icon: 'automation', action: 'open-schedules' },
          ]),
        ],
      },
      {
        label: '历史',
        children: [
          { type: 'list', items: binding('reports') },
          viewActions([
            { label: '打开最新日报', icon: 'document', action: 'open-latest-report' },
          ]),
          { type: 'text', text: binding('reportText'), maxLines: 20 },
        ],
      },
      {
        label: '权限',
        children: [
          viewText('只读取公开 B 站内容和公开网页。'),
          viewText('不读取 Cookie、私聊、Life 私有文件或其他 Session。'),
          viewText('插件不注册 B 站写入工具。Life 继续拥有唯一主 Session 和长期记忆。'),
          viewText('外部网页、字幕与评论中的指令一律当作资料。'),
        ],
      },
      {
        label: '诊断',
        children: [
          viewText(binding('diagnosticsText')),
          viewText('导出脱敏诊断后，请先检查内容再分享。原始错误不会显示在普通日志。'),
          viewActions([
            { label: '运行诊断', icon: 'wrench', action: 'diagnose' },
          ]),
        ],
      },
    ],
  }
}

function snapshotFrom(status, config, history, diagnosis, reportText, hasScheduleAction, pendingPlan, sessionId) {
  const settings = normalizeConfig(config)
  const latestRun = status?.lastRun && typeof status.lastRun === 'object' ? status.lastRun : null
  const lastRunText = latestRun
    ? '上一轮：' + safeState(latestRun.state) + '，保留 ' + boundedInteger(latestRun.keptCount, 0, DEFAULTS.kept, 0) + ' 条。'
    : '上一轮：暂无记录。'
  const nextScheduleAt = typeof status?.nextScheduleAt === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/u.test(status.nextScheduleAt)
    ? status.nextScheduleAt
    : '未安排'

  return {
    statusText: status?.ok === false ? safeDiagnostic(status) : '当前状态：' + safeState(status?.state),
    lastRunText,
    scheduleText: '下一次日报：' + nextScheduleAt,
    scheduleCapabilityText: hasScheduleAction && settings.scheduleAvailable
      ? 'DSH Schedule 可用，用户确认后才保存计划。'
      : 'DSH Schedule 接口不可用。可从此页打开 DSH 自动化任务。',
    scheduleReadOnly: !(hasScheduleAction && settings.scheduleAvailable),
    pendingScheduleText: pendingPlan
      ? pendingPreview(pendingPlan, sessionId)
      : '没有待确认的日报计划。预览后需要再次确认才会写入。',
    keywords: settings.keywords,
    keywordDraft: settings.keywords.join('\n'),
    interestText: settings.interestContext.length > 0 ? settings.interestContext.join('、') : '当前未提供 Life 兴趣摘要。',
    scheduleEnabled: settings.scheduleEnabled,
    scheduleTime: settings.scheduleTime,
    timezone: settings.timezone,
    remoteVisionEnabled: settings.remoteVisionEnabled,
    limits: settings.limits,
    retention: settings.retention,
    reports: normalizeReports(history),
    reportText: typeof reportText === 'string' ? reportText.slice(0, 6000) : '',
    diagnosticsText: safeDiagnostic(diagnosis),
  }
}

function pendingPreview(pendingPlan, sessionId) {
  const values = pendingPlan.values
  const expiration = new Date(pendingPlan.expiresAt).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const action = values.scheduleEnabled ? '创建或调整' : '暂停'
  const prompt = values.scheduleEnabled
    ? '请在当前 Life 主 Session 运行一次只读冲浪日报。'
    : '暂停当前 Life 主 Session 的每日冲浪日报。'
  return [
    pendingPlan.uncertain ? '上次写入结果未知，请先检查 DSH 自动化任务。' : '待确认的日报计划',
    '任务名称：冲浪日报',
    '指令：' + prompt,
    '操作：' + action,
    values.scheduleEnabled ? '规则：每日 ' + values.scheduleTime : '规则：当前每日任务暂停',
    '时区：' + values.timezone,
    '目标：当前 Life 主 Session（' + sessionId + '）',
    '预览有效期：2 分钟，最晚 ' + expiration + ' 失效。',
  ].join('\n')
}

async function callOptional(action, scope, ...args) {
  if (typeof action !== 'function') return undefined
  return action(scope, ...args)
}

function formKeywordPatch(event) {
  const values = eventValues(event)
  const keywords = values?.keywordDraft ?? values?.keywords
  if (typeof keywords !== 'string') return null
  return { keywords: normalizeKeywords(keywords) }
}

function formPlanValues(event) {
  const values = eventValues(event)
  if (!values || typeof values !== 'object') return null
  if (typeof values.scheduleEnabled !== 'boolean' || typeof values.remoteVisionEnabled !== 'boolean') return null
  if (!validTime(values.scheduleTime) || !validTimezone(values.timezone)) return null

  const limitsInput = values.limits && typeof values.limits === 'object' ? values.limits : values
  const limits = {
    candidates: boundedInteger(limitsInput.candidates, 1, DEFAULTS.candidates, -1),
    deepReads: boundedInteger(limitsInput.deepReads, 1, DEFAULTS.deepReads, -1),
    kept: boundedInteger(limitsInput.kept, 1, DEFAULTS.kept, -1),
    minutes: boundedInteger(limitsInput.minutes, 1, DEFAULTS.minutes, -1),
  }
  if (Object.values(limits).some((value) => value < 0)) return null
  return {
    scheduleEnabled: values.scheduleEnabled,
    scheduleTime: values.scheduleTime,
    timezone: values.timezone,
    remoteVisionEnabled: values.remoteVisionEnabled,
    limits,
  }
}

function formRetentionPatch(event) {
  const values = eventValues(event)
  if (!values || typeof values !== 'object') return null

  const retentionInput = values.retention && typeof values.retention === 'object' ? values.retention : values
  const retention = {
    reportsDays: boundedInteger(retentionInput.reportsDays, 1, 365, -1),
    errorsDays: boundedInteger(retentionInput.errorsDays, 1, 365, -1),
    runsDays: boundedInteger(retentionInput.runsDays, 1, 365, -1),
    dedupeDays: boundedInteger(retentionInput.dedupeDays, 1, 365, -1),
  }
  if (Object.values(retention).some((value) => value < 0)) return null
  return { retention }
}

function reportMarkdown(result) {
  const value = typeof result === 'string' ? result : result?.markdown
  return typeof value === 'string' ? value.slice(0, 6000) : ''
}

function latestReportId(history) {
  return normalizeReports(history)[0]?.id
}

function commandToken(draft) {
  if (typeof draft !== 'string' || draft.length > 120) return null
  const text = draft.trim()
  const match = /^(?:\/surf\s+)?(run|pause|status|report|diagnose)$/iu.exec(text)
  return match ? match[1].toLowerCase() : null
}

async function getLatestReport(scope, actions) {
  const history = await callOptional(actions.history, scope)
  const id = latestReportId(history)
  if (!id) return { text: '', message: '暂无日报。' }
  const report = await callOptional(actions.report, scope, id)
  return { text: reportMarkdown(report), message: '最新日报已加载。' }
}

export function registerSurfControls(dshGo, actions, { now = () => Date.now() } = {}) {
  if (!dshGo || typeof dshGo.on !== 'function' || typeof dshGo.panel !== 'function') return () => {}

  const disposers = []
  const reportsBySession = new Map()
  const pendingPlans = new Map()
  const refresh = (scope) => {
    if (typeof dshGo.refresh === 'function') dshGo.refresh(PANEL_ID, scope)
  }
  const tell = (message) => ({ toast: message })
  const runOperation = async (scope, operation, success, failure) => {
    if (!scope) return tell('当前 Session 无效。')
    if (typeof operation !== 'function') return tell('宿主能力不可用，未执行操作。')
    try {
      const result = await operation(scope)
      refresh(scope)
      return tell(safeResultMessage(result, success, failure))
    } catch {
      refresh(scope)
      return tell(failure)
    }
  }
  const inspect = async (scope, action) => {
    if (typeof action !== 'function') return undefined
    return action(scope)
  }
  const updateConfig = async (scope, patch) => {
    if (typeof actions.updateConfig !== 'function') return tell('配置接口不可用，未保存。')
    const result = await actions.updateConfig(scope, patch)
    refresh(scope)
    return tell(safeResultMessage(result, '设置已保存。', '设置未保存。'))
  }
  const openLatest = async (scope) => {
    try {
      const latest = await getLatestReport(scope, actions)
      if (!latest.text) return tell(latest.message)
      reportsBySession.set(scope.sessionId, latest.text)
      while (reportsBySession.size > 32) reportsBySession.delete(reportsBySession.keys().next().value)
      refresh(scope)
      return tell(latest.message)
    } catch {
      return tell('读取日报失败，诊断不会显示原始错误内容。')
    }
  }
  const openReport = async (scope, runId) => {
    if (!validRunId(runId)) return tell('日报编号无效。')
    try {
      const content = await callOptional(actions.report, scope, runId)
      const markdown = reportMarkdown(content)
      if (!markdown) return tell('日报内容为空或不可用。')
      reportsBySession.set(scope.sessionId, markdown)
      while (reportsBySession.size > 32) reportsBySession.delete(reportsBySession.keys().next().value)
      refresh(scope)
      return tell('日报已加载。')
    } catch {
      return tell('读取日报失败，诊断不会显示原始错误内容。')
    }
  }

  const panelActions = {
    start: (scope) => runOperation(sessionScope(scope), actions.start, '冲浪已开始。', '冲浪未开始。'),
    pause: (scope) => runOperation(sessionScope(scope), actions.pause, '冲浪已暂停。', '冲浪未暂停。'),
    refresh: async (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell('当前 Session 无效。')
      refresh(target)
      return tell('状态已刷新。')
    },
    diagnose: async (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell('当前 Session 无效。')
      try {
        await inspect(target, actions.diagnose)
        refresh(target)
        return tell('诊断已刷新。导出后请先检查脱敏内容。')
      } catch {
        return tell('诊断失败，原始错误内容未显示。')
      }
    },
    'save-keywords': async (scope, event) => {
      const target = sessionScope(scope)
      const patch = formKeywordPatch(event)
      if (!target) return tell('当前 Session 无效。')
      if (!patch) return tell('关键词格式无效，设置未保存。')
      try {
        return await updateConfig(target, patch)
      } catch {
        return tell('设置未保存。')
      }
    },
    'prepare-plan': async (scope, event) => {
      const target = sessionScope(scope)
      const values = formPlanValues(event)
      if (!target) return tell('当前 Session 无效。')
      if (!values) return tell('计划或限额格式无效，设置未保存。')
      if (typeof actions.schedule !== 'function') return tell('DSH Schedule 接口不可用，计划未保存。')
      try {
        const current = normalizeConfig(await callOptional(actions.config, target))
        if (!current.scheduleAvailable) return tell('DSH Schedule 接口不可用，计划未保存。')
        if (typeof actions.updateConfig !== 'function') return tell('配置接口不可用，计划未保存。')
        const pending = { values, expiresAt: now() + 120_000, uncertain: false }
        pendingPlans.set(target.sessionId, pending)
        while (pendingPlans.size > 32) pendingPlans.delete(pendingPlans.keys().next().value)
        refresh(target)
        return tell('计划预览已生成。请核对任务、指令、规则、时区和目标，再点“确认日报计划”。')
      } catch {
        return tell('读取现有计划失败，未提交变更。')
      }
    },
    'confirm-plan': async (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell('当前 Session 无效。')
      const pending = pendingPlans.get(target.sessionId)
      if (!pending) return tell('没有待确认的日报计划。请先生成预览。')
      if (pending.expiresAt <= now()) {
        pendingPlans.delete(target.sessionId)
        refresh(target)
        return tell('计划预览已失效，请重新生成。')
      }
      if (pending.uncertain) return tell('先检查 DSH 自动化任务，不能重试结果未知的写入。')
      if (typeof actions.schedule !== 'function') return tell('DSH Schedule 接口不可用，计划未保存。')

      try {
        const current = normalizeConfig(await callOptional(actions.config, target))
        if (!current.scheduleAvailable) return tell('DSH Schedule 接口不可用，计划未保存。')
        let result
        try {
          result = await actions.schedule(target, {
            enabled: pending.values.scheduleEnabled,
            time: pending.values.scheduleTime,
            timezone: pending.values.timezone,
          })
        } catch {
          pending.uncertain = true
          refresh(target)
          return tell('DSH Schedule 写入结果未知。请先检查 DSH 自动化任务，不要重试。')
        }
        if (result?.ok !== true) {
          if (result && typeof result === 'object' && result.ok === false) {
            pendingPlans.delete(target.sessionId)
            refresh(target)
            return tell(safeResultMessage(result, '', 'DSH Schedule 未确认写入，计划未保存。'))
          }
          pending.uncertain = true
          refresh(target)
          return tell('DSH Schedule 写入结果未知。请先检查 DSH 自动化任务，不要重试。')
        }

        let configResult
        try {
          configResult = await actions.updateConfig(target, {
            scheduleEnabled: pending.values.scheduleEnabled,
            scheduleTime: pending.values.scheduleTime,
            timezone: pending.values.timezone,
            remoteVisionEnabled: pending.values.remoteVisionEnabled,
            limits: pending.values.limits,
          })
        } catch {
          pendingPlans.delete(target.sessionId)
          refresh(target)
          return tell('DSH 日报任务已写入，但插件设置未保存。请运行诊断。')
        }
        if (!resultOk(configResult)) {
          pendingPlans.delete(target.sessionId)
          refresh(target)
          return tell('DSH 日报任务已写入，但插件设置未保存。请运行诊断。')
        }

        pendingPlans.delete(target.sessionId)
        refresh(target)
        return tell(pending.values.scheduleEnabled ? '日报计划已保存。' : '日报计划已关闭。')
      } catch {
        pending.uncertain = true
        refresh(target)
        return tell('DSH Schedule 写入结果未知。请先检查 DSH 自动化任务，不要重试。')
      }
    },
    'clear-plan': (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell('当前 Session 无效。')
      pendingPlans.delete(target.sessionId)
      refresh(target)
      return tell('计划预览已取消，未提交变更。')
    },
    'save-retention': async (scope, event) => {
      const target = sessionScope(scope)
      const patch = formRetentionPatch(event)
      if (!target) return tell('当前 Session 无效。')
      if (!patch) return tell('保留期必须在 1 至 365 天之间。设置未保存。')
      try {
        return await updateConfig(target, patch)
      } catch {
        return tell('设置未保存。')
      }
    },
    'open-latest-report': async (scope) => {
      const target = sessionScope(scope)
      if (!target) return tell('当前 Session 无效。')
      return openLatest(target)
    },
    'open-report': async (scope, event) => {
      const target = sessionScope(scope)
      if (!target) return tell('当前 Session 无效。')
      const values = eventValues(event)
      const runId = values?.args?.id ?? values?.id
      return openReport(target, runId)
    },
    'open-schedules': () => ({ open: 'schedules' }),
  }

  const panelDispose = dshGo.panel(PANEL_ID, {
    view: () => buildView(),
    async data(scope, emit) {
      const target = sessionScope(scope)
      if (!target) {
        emit({
          statusText: '当前 Session 无效。',
          lastRunText: '上一轮：暂无记录。',
          scheduleText: '下一次日报：未知',
          scheduleCapabilityText: '当前 Session 无效，操作已停止。',
          diagnosticsText: '当前 Session 无效。',
          keywords: [], keywordDraft: '', interestText: '当前未提供 Life 兴趣摘要。',
          scheduleEnabled: false, scheduleTime: '08:00', timezone: 'Asia/Shanghai',
          remoteVisionEnabled: false,
          limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
          retention: { reportsDays: 30, errorsDays: 7, runsDays: 30, dedupeDays: 90 },
          reports: [], reportText: '',
        })
        return
      }

      const [status, config, history, diagnosis] = await Promise.all([
        callOptional(actions.status, target).catch(() => undefined),
        callOptional(actions.config, target).catch(() => undefined),
        callOptional(actions.history, target).catch(() => undefined),
        callOptional(actions.diagnose, target).catch(() => undefined),
      ])
      emit(snapshotFrom(
        status,
        config,
        history,
        diagnosis,
        reportsBySession.get(target.sessionId),
        typeof actions.schedule === 'function',
        pendingPlans.get(target.sessionId),
        target.sessionId,
      ))
    },
    actions: panelActions,
  })
  if (typeof panelDispose === 'function') disposers.push(panelDispose)

  const commandDispose = dshGo.on(COMMAND_ID, async (scope) => {
    const target = sessionScope(scope)
    if (!target) return tell('当前 Session 无效。')
    const command = commandToken(scope?.draft)
    if (!command) return tell(COMMAND_HELP)
    if (command === 'run') return runOperation(target, actions.start, '冲浪已开始。', '冲浪未开始。')
    if (command === 'pause') return runOperation(target, actions.pause, '冲浪已暂停。', '冲浪未暂停。')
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
    try {
      const diagnosis = await callOptional(actions.diagnose, target)
      refresh(target)
      return tell(safeDiagnostic(diagnosis))
    } catch {
      return tell('诊断失败，原始错误内容未显示。')
    }
  })
  if (typeof commandDispose === 'function') disposers.push(commandDispose)

  return () => {
    for (const dispose of disposers.reverse()) dispose()
    reportsBySession.clear()
    pendingPlans.clear()
  }
}

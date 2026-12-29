import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { createSurfStorage, SurfStorageError } from './surf-storage.mjs'
import { runSurfWorkflow } from './surf-workflow.mjs'

const REQUIRED_READ_TOOLS = Object.freeze([
  'bili_search',
  'bili_video_info',
  'bili_subtitle',
])
const OPTIONAL_READ_TOOLS = Object.freeze([
  'bili_home_recommendations',
  'bili_comments',
  'bili_hot_videos',
])
const STORAGE_RELATIVE_PATH = ['dsh-go', 'plugins', 'dsh-dafeiyu-surf', 'data']
const MAX_HISTORY_ITEMS = 12
const MAX_EVIDENCE_CHARACTERS = 600
const NONTERMINAL_RUN_STATES = new Set(['preparing', 'discovering', 'reading', 'composing', 'delivering'])
const runtimesByRoot = new Map()
const ERROR_CODES = new Set([
  'life-missing',
  'main-session-invalid',
  'api-missing',
  'life-session-identity-unverifiable',
  'not-logged-in',
  'bilibili-not-logged-in',
  'timeout',
  'interrupted',
  'rate-limited',
  'parse-failed',
  'overlap',
  'delivery-failed',
  'storage-failure',
  'capability-missing',
  'no-interest-context',
  'interest-unavailable',
  'read-failed',
  'result-unknown',
  'schedule-denied',
  'schedule-authorization-required',
  'schedule-authorization-unavailable',
  'schedule-authorization-rejected',
  'schedule-conflict',
  'schedule-failure',
  'schedule-result-unknown',
  'report-not-found',
  'paused',
])

export function registerSurfHost(ctx, options = {}) {
  if (typeof ctx?.agents?.get !== 'function' || typeof ctx?.tools?.execute !== 'function') {
    return { ok: false, errorCode: 'capability-missing' }
  }

  const location = options.dataRoot === undefined
    ? resolveDataRoot(ctx)
    : { root: options.dataRoot, trustedRoot: options.trustedRoot }
  const root = location?.root
  if (!root) return { ok: false, errorCode: 'capability-missing' }
  const key = path.resolve(root)
  const runtime = runtimesByRoot.get(key) ?? {
    storage: createSurfStorage({ root, trustedRoot: location.trustedRoot }),
    active: null,
    hosts: 0,
  }
  runtimesByRoot.set(key, runtime)
  runtime.hosts += 1
  const { storage } = runtime
  let disposed = false
  let activeRun
  const allowedToolNames = new Set([...REQUIRED_READ_TOOLS, ...OPTIONAL_READ_TOOLS])

  function releaseRuntime() {
    if (!runtime.hosts && !runtime.active) runtimesByRoot.delete(key)
  }

  function getAgent(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200) return null
    try {
      return ctx.agents.get(sessionId) ?? null
    } catch {
      return null
    }
  }

  function listAgentToolNames(agent) {
    if (!agent) return []
    try {
      return ctx.tools.getAll(agent).map((tool) => tool.name)
    } catch {
      return []
    }
  }

  function isLiveAgent(agent) {
    return agent && agent.disposed !== true && agent.status !== 'disposed'
  }

  function hasLifeProof(agent) {
    try {
      return options.isBoundLifeMainSession?.(agent) === true
    } catch {
      return false
    }
  }

  function requireRunAgent(sessionId, agent) {
    if (!isLiveAgent(agent) || agent.id !== sessionId || getAgent(sessionId) !== agent) {
      throw codedError('main-session-invalid')
    }
    if (!hasLifeProof(agent)) throw codedError('life-session-identity-unverifiable')
  }

  function inspectAgent(agent) {
    if (!isLiveAgent(agent)) return { ready: false, errorCode: 'main-session-invalid', names: [] }
    const names = listAgentToolNames(agent)
    const hasLifeReadTools = names.includes('bili_search')
    if (!hasLifeReadTools) {
      return { ready: false, errorCode: 'life-missing', names }
    }
    const missing = REQUIRED_READ_TOOLS.filter((name) => !names.includes(name))
    if (missing.length > 0) return { ready: false, errorCode: 'api-missing', names }
    if (!hasLifeProof(agent)) {
      return { ready: false, errorCode: 'life-session-identity-unverifiable', names }
    }
    return { ready: true, errorCode: null, names }
  }

  async function callAgentTool(sessionId, agent, name, args, signal) {
    requireRunAgent(sessionId, agent)
    if (!allowedToolNames.has(name)) throw codedError('api-missing')
    const names = listAgentToolNames(agent)
    if (!names.includes(name)) throw codedError('api-missing')
    if (signal?.aborted) throw codedError('timeout')
    const result = await ctx.tools.execute({
      agent,
      calls: [{
        type: 'tool-call',
        id: randomUUID(),
        name,
        arguments: JSON.stringify(args),
      }],
      signal,
    })
    const execution = result.results?.[0]?.result
    if (!execution || execution.isError) {
      throw codedError(classifyExecutionFailure(execution))
    }
    return execution.value
  }

  async function getInterestContext(agent, tools) {
    const config = await storage.readConfig()
    if (options.isBoundLifeMainSession?.(agent) !== true) return []
    return normalizeKeywords(config.keywords)
  }

  async function readRunState() {
    const isOrphan = (run) => NONTERMINAL_RUN_STATES.has(run.state) && run.runId !== runtime.active?.record?.runId
    const state = await storage.readState()
    if (!state.runs.some(isOrphan)) return state
    return storage.updateState((current) => ({
      ...current,
      runs: current.runs.map((run) => isOrphan(run) ? {
        ...run, state: 'failed', endedAt: new Date().toISOString(), errorCode: 'interrupted',
      } : run),
    }))
  }

  async function start(scope, trigger = 'manual', runOptions = {}) {
    if (disposed) return failure('capability-missing')
    if (trigger !== 'manual' && trigger !== 'schedule') return failure('api-missing')
    const sessionId = scope?.sessionId
    const agent = getAgent(sessionId)
    if (!agent || agent.id !== sessionId) return failure('main-session-invalid')
    const inspection = inspectAgent(agent)
    if (!inspection.ready) return failure(inspection.errorCode)
    if (runtime.active) {
      try {
        const now = new Date()
        const skipped = {
          ...createRunRecord(trigger, now, now), state: 'skipped', endedAt: now.toISOString(), errorCode: 'overlap',
        }
        await storage.updateState((current) => {
          requireRunAgent(sessionId, agent)
          requireRunOwner(current, sessionId)
          if (disposed) throw codedError('capability-missing')
          return { ...current, runs: [...current.runs, skipped] }
        })
        return { ...failure('overlap'), status: 'skipped' }
      } catch (error) {
        return failure(classifySurfFailure(error))
      }
    }

    const controller = new AbortController()
    let runSignal = controller.signal
    let runRecord
    let workflow
    let timeout
    let deadlineAt
    const active = { controller, record: null }
    runtime.active = activeRun = active
    const release = () => {
      runtime.active = null
      activeRun = undefined
      releaseRuntime()
    }
    const abortCode = () => runSignal.reason === controller.signal.reason ? controller.signal.reason.code : 'timeout'
    const checkDeadline = () => {
      if (!runSignal.aborted && deadlineAt && Date.now() >= deadlineAt.getTime()) controller.abort(codedError('timeout'))
      if (runSignal.aborted) throw codedError(abortCode())
    }
    try {
      if (runOptions.signal) runSignal = AbortSignal.any([controller.signal, runOptions.signal])
      const startedAt = new Date()
      const state = await readRunState()
      requireRunOwner(state, sessionId)
      const config = await storage.readConfig()
      deadlineAt = new Date(startedAt.getTime() + config.limits.minutes * 60_000)
      timeout = setTimeout(() => controller.abort(codedError('timeout')), Math.max(0, deadlineAt.getTime() - Date.now()))
      const prepared = await storage.updateState((current) => {
        checkDeadline()
        requireRunAgent(sessionId, agent)
        requireRunOwner(current, sessionId)
        if (trigger === 'schedule') {
          if (!current.scheduleId || current.mainSessionId !== sessionId) throw codedError('main-session-invalid')
          if (current.paused || !config.scheduleEnabled) throw codedError('paused')
        }
        runRecord = active.record = createRunRecord(trigger, startedAt, deadlineAt)
        return { ...current, paused: false, mainSessionId: sessionId, runs: [...current.runs, runRecord] }
      })
      checkDeadline()
      const interestContext = await getInterestContext(agent, { names: inspection.names, signal: runSignal })
      checkDeadline()
      if (config.keywords.length === 0 && interestContext.length === 0) {
        await finishRun(storage, runRecord, 'failed', 'no-interest-context')
        return failure('no-interest-context')
      }
      const seenKeys = prepared.seenKeys.map(({ key }) => key)
      workflow = runSurfWorkflow({
        callTool: (name, args) => {
          checkDeadline()
          return callAgentTool(sessionId, agent, name, args, runSignal)
        },
        config,
        interestContext,
        seenKeys,
        signal: runSignal,
        dedupeKeyFor: options.dedupeKeyFor,
        onProgress: (nextState, counts = {}) => {
          if (runSignal.aborted) return
          runRecord.state = nextState
          Object.assign(runRecord, pickCounts(counts))
        },
      })
      const result = await waitForWorkflow(workflow, runSignal)
      checkDeadline()
      Object.assign(runRecord, {
        candidateCount: result.candidateCount,
        deepReadCount: result.deepReadCount,
        keptCount: result.items.length,
      })
      if (!result.ok) {
        const code = normalizeErrorCode(result.errorCode)
        await finishRun(storage, runRecord, 'failed', code)
        return { ...result, diagnostics: [{ code }] }
      }

      requireRunAgent(sessionId, agent)
      const id = runRecord.runId
      const report = formatReport(result, id, startedAt)
      checkDeadline()
      const reportMetadata = await storage.saveReport({ runId: id, createdAt: startedAt.toISOString(), markdown: report })
      checkDeadline()
      requireRunAgent(sessionId, agent)
      if (runOptions.deliveryMode !== 'tool-result') {
        const message = reportDeliveryMessage(result, reportMetadata)
        if (typeof options.createUserMessage !== 'function') {
          throw codedError('delivery-failed')
        }
        const userMessage = options.createUserMessage({
          content: [{ type: 'text', text: message }],
          source: { kind: 'user' },
        })
        checkDeadline()
        requireRunAgent(sessionId, agent)
        agent.followup(userMessage)
      }
      await storage.updateState((current) => {
        checkDeadline()
        requireRunOwner(current, sessionId)
        const done = { ...runRecord, state: 'done', endedAt: new Date().toISOString(), errorCode: null }
        return { ...current, seenKeys: mergeSeenKeys(current.seenKeys, result.readKeys), runs: replaceRun(current.runs, done) }
      })
      return { ...result, reportId: id }
    } catch (error) {
      const code = runSignal.aborted ? abortCode() : classifySurfFailure(error)
      const state = code === 'paused' ? 'paused' : 'failed'
      if (runRecord) {
        try {
          await finishRun(storage, runRecord, state, code)
        } catch {
          return failure('storage-failure')
        }
      }
      return { ...failure(code), status: state }
    } finally {
      if (timeout) clearTimeout(timeout)
      // The workflow can still be draining a tool that ignored the signal.
      if (workflow) void workflow.then(release, release)
      else release()
    }
  }

  async function pause(scope) {
    if (disposed) return failure('capability-missing')
    const sessionId = scope?.sessionId
    const agent = getAgent(sessionId)
    const inspection = inspectAgent(agent)
    if (!inspection.ready) return failure(inspection.errorCode)
    try {
      await storage.updateState((state) => {
        if (disposed) throw codedError('capability-missing')
        requireRunAgent(sessionId, agent)
        requireRunOwner(state, sessionId)
        runtime.active?.controller.abort(codedError('paused'))
        return { ...state, paused: true, mainSessionId: sessionId }
      })
      return { ok: true, status: 'paused' }
    } catch (error) {
      return failure(classifySurfFailure(error))
    }
  }

  async function status(scope) {
    const sessionId = scope?.sessionId
    const agent = getAgent(sessionId)
    const inspection = inspectAgent(agent)
    if (!inspection.ready) return unavailableStatus(inspection.errorCode)
    let state
    try {
      state = await readRunState()
      requireRunAgent(sessionId, agent)
    } catch (error) {
      return unavailableStatus(classifySurfFailure(error))
    }
    if (state.mainSessionId && state.mainSessionId !== sessionId) {
      return unavailableStatus('main-session-invalid')
    }
    const activeRecord = runtime.active?.record
    const latest = activeRecord && !activeRecord.endedAt ? activeRecord
      : state.runs.findLast((run) => run.state !== 'skipped') ?? state.runs.at(-1) ?? null
    let nextScheduleAt = null
    const scheduleAvailable = false
    return {
      state: state.paused ? 'paused' : latest?.state ?? (inspection.ready ? 'ready' : 'unavailable'),
      lastRun: latest ? {
        state: latest.state,
        candidateCount: latest.candidateCount,
        deepReadCount: latest.deepReadCount,
        keptCount: latest.keptCount,
        endedAt: latest.endedAt,
        errorCode: latest.errorCode,
      } : null,
      nextScheduleAt,
      scheduleAvailable,
      errorCode: inspection.errorCode,
    }
  }

  async function checkReportAccess(scope) {
    if (disposed) return failure('capability-missing')
    const sessionId = scope?.sessionId
    const agent = getAgent(sessionId)
    if (!agent || agent.id !== sessionId || agent.disposed === true || agent.status === 'disposed') {
      return failure('main-session-invalid')
    }
    try {
      if (options.isBoundLifeMainSession?.(agent) !== true) {
        return failure('life-session-identity-unverifiable')
      }
    } catch {
      return failure('life-session-identity-unverifiable')
    }
    try {
      const { mainSessionId } = await storage.readState()
      if (mainSessionId && mainSessionId !== sessionId) return failure('main-session-invalid')
      return { ok: true, agent, sessionId, hasStoredBinding: mainSessionId === sessionId }
    } catch {
      return failure('storage-failure')
    }
  }

  function recheckReportAccess(access, state) {
    if (disposed) return failure('capability-missing')
    try {
      // Keep the last identity check synchronous with the return of report data.
      requireRunAgent(access.sessionId, access.agent)
      requireRunOwner(state, access.sessionId)
      return { ok: true, hasStoredBinding: state.mainSessionId === access.sessionId }
    } catch (error) {
      return failure(classifySurfFailure(error))
    }
  }

  async function history(scope) {
    const access = await checkReportAccess(scope)
    if (!access.ok) return access
    if (!access.hasStoredBinding) return []
    try {
      const reports = await storage.listReports({ limit: MAX_HISTORY_ITEMS })
      const current = recheckReportAccess(access, await storage.readState())
      if (!current.ok) return current
      return current.hasStoredBinding ? reports : []
    } catch {
      return failure('storage-failure')
    }
  }

  async function report(scope, id) {
    const access = await checkReportAccess(scope)
    if (!access.ok) return access
    if (!access.hasStoredBinding) return failure('report-not-found')
    let markdown
    try {
      markdown = await storage.readReport(id)
    } catch {
      return failure('report-not-found')
    }
    try {
      const current = recheckReportAccess(access, await storage.readState())
      if (!current.ok) return current
      if (!current.hasStoredBinding) return failure('report-not-found')
      return markdown === null ? failure('report-not-found') : markdown
    } catch {
      return failure('storage-failure')
    }
  }

  async function diagnose(scope) {
    const agent = getAgent(scope?.sessionId)
    const inspection = inspectAgent(agent)
    let state = null
    let storageReadable = true
    const scheduleAvailable = false
    try {
      state = await storage.readState()
      await storage.readConfig()
      await storage.readState()
      await storage.listReports({ limit: 1 })
    } catch {
      storageReadable = false
    }
    const checks = [
      { code: 'main-session-invalid', ok: inspection.errorCode !== 'main-session-invalid' },
      { code: 'life-missing', ok: inspection.errorCode !== 'life-missing' },
      { code: 'api-missing', ok: REQUIRED_READ_TOOLS.every((name) => inspection.names.includes(name)) },
      { code: 'life-session-identity-unverifiable', ok: inspection.errorCode !== 'life-session-identity-unverifiable' },
      { code: 'storage-failure', ok: storageReadable },
      { code: 'schedule-unavailable', ok: scheduleAvailable || !state?.scheduleId },
    ]
    return { ok: checks.every((check) => check.ok), checks }
  }

  async function updateConfig(scope, patch) {
    const agent = getAgent(scope?.sessionId)
    if (!isRecord(patch)) return failure('api-missing')
    if (Object.hasOwn(patch, 'scheduleEnabled') || Object.hasOwn(patch, 'scheduleTime')
      || Object.hasOwn(patch, 'timezone')) return failure('schedule-failure')
    try {
      const config = await storage.writeConfig(patch)
      return { ok: true, config }
    } catch (error) {
      return failure(error instanceof SurfStorageError ? 'storage-failure' : classifySurfFailure(error))
    }
  }

  async function config(scope) {
    const agent = getAgent(scope?.sessionId)
    const inspection = inspectAgent(agent)
    const current = await storage.readConfig()
    const interestContext = inspection.ready && current.keywords.length === 0
      ? await getInterestContext(agent, { names: inspection.names })
      : []
    return {
      ...current,
      interestContext,
      scheduleAvailable: scheduleAvailable(),
      ...(inspection.errorCode ? { errorCode: inspection.errorCode } : {}),
    }
  }

  async function schedule(scope, input) {
    const agent = getAgent(scope?.sessionId)
    const inspection = inspectAgent(agent)
    return failure(inspection.errorCode ?? 'life-session-identity-unverifiable')
  }

  function scheduleAvailable() {
    return false
  }

  function getContext(scope) {
    const agent = getAgent(scope?.sessionId)
    const inspection = inspectAgent(agent)
    return {
      agent,
      ready: inspection.ready,
      errorCode: inspection.errorCode,
      names: inspection.names,
    }
  }

  return {
    context: getContext,
    config,
    scheduleAvailable,
    status,
    start,
    pause,
    history,
    report,
    diagnose,
    updateConfig,
    schedule,
    dispose() {
      if (disposed) return
      disposed = true
      runtime.hosts -= 1
      activeRun?.controller.abort(codedError('interrupted'))
      releaseRuntime()
    },
  }
}

export function safeErrorCode(value) {
  return normalizeErrorCode(value)
}

function resolveDataRoot(ctx) {
  const configured = ctx?.config?.dshHome
  const home = typeof configured === 'string' && configured.trim()
    ? configured.trim()
    : process.env.DSH_HOME || path.join(homedir(), '.dsh')
  return { root: path.join(home, ...STORAGE_RELATIVE_PATH), trustedRoot: home }
}

function codedError(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function classifyExecutionFailure(execution) {
  const text = String(execution?.error?.info?.code ?? '') + ' ' + String(execution?.error?.message ?? '')
  if (/rate.?limit|429|too.?many/iu.test(text)) return 'rate-limited'
  if (/timeout|timed.?out/iu.test(text)) return 'timeout'
  if (/logged.?in|credential|cookie/iu.test(text)) return 'not-logged-in'
  if (/unknown.?tool|not.?found/iu.test(text)) return 'api-missing'
  return 'parse-failed'
}

function classifySurfFailure(error) {
  if (error instanceof SurfStorageError) return 'storage-failure'
  const errorCode = normalizeErrorCode(error?.code)
  if (errorCode && ERROR_CODES.has(errorCode)) return errorCode
  return classifyExecutionFailure({ error: { message: String(error?.message ?? '') } })
}

function normalizeErrorCode(value) {
  return typeof value === 'string' && ERROR_CODES.has(value) ? value : 'parse-failed'
}

function failure(errorCode) {
  return { ok: false, status: 'failed', errorCode: normalizeErrorCode(errorCode), diagnostics: [{ code: normalizeErrorCode(errorCode) }] }
}

function unavailableStatus(errorCode) {
  return {
    state: 'unavailable',
    lastRun: null,
    nextScheduleAt: null,
    scheduleAvailable: false,
    errorCode: normalizeErrorCode(errorCode),
  }
}

function requireRunOwner(state, sessionId) {
  if (state.mainSessionId && state.mainSessionId !== sessionId) throw codedError('main-session-invalid')
}

function createRunRecord(trigger, startedAt, deadlineAt) {
  return {
    runId: 'surf-' + startedAt.getTime() + '-' + randomUUID().slice(0, 12),
    trigger,
    state: 'preparing',
    startedAt: startedAt.toISOString(),
    endedAt: null,
    deadlineAt: deadlineAt.toISOString(),
    candidateCount: 0,
    deepReadCount: 0,
    keptCount: 0,
    errorCode: null,
  }
}

async function waitForWorkflow(workflow, signal) {
  let onAbort
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([workflow, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function normalizeKeywords(value) {
  return Array.isArray(value)
    ? value.filter((keyword) => typeof keyword === 'string' && keyword.trim()).map((keyword) => keyword.trim()).slice(0, 100)
    : []
}

function extractInterestLines(value) {
  if (typeof value?.context === 'string') {
    return value.context
      .split(/\r?\n|[，。；、]/u)
      .map((line) => safeLine(line, 64))
      .filter((line) => line.length >= 2)
      .slice(0, 20)
  }
  return []
}

function pickCounts(counts) {
  const output = {}
  for (const key of ['candidateCount', 'deepReadCount', 'keptCount']) {
    if (Number.isSafeInteger(counts[key])) output[key] = Math.max(0, counts[key])
  }
  return output
}

function replaceRun(runs, record) {
  const index = runs.findIndex((entry) => entry.runId === record.runId)
  if (index < 0) return [...runs, record]
  const next = [...runs]
  next[index] = record
  return next
}

async function finishRun(storage, runRecord, state, errorCode) {
  runRecord.state = state
  runRecord.endedAt = new Date().toISOString()
  runRecord.errorCode = normalizeErrorCode(errorCode)
  await storage.updateState((current) => ({
    ...current,
    runs: replaceRun(current.runs, runRecord),
  }))
  if (state === 'failed') await storage.appendError({ code: runRecord.errorCode, at: runRecord.endedAt })
}

function mergeSeenKeys(entries, readKeys) {
  const latest = new Map(entries.map((entry) => [entry.key, entry]))
  const at = new Date().toISOString()
  for (const key of readKeys) {
    if (/^[a-f0-9]{64}$/u.test(key)) latest.set(key, { key, at })
  }
  return [...latest.values()]
}

function formatReport(result, runId, startedAt) {
  const rows = result.items.map((item) => {
    const title = safeLine(item.title, 180) || '未命名公开内容'
    const url = safeUrl(item.url)
    const evidence = boundedLines(item.evidence, MAX_EVIDENCE_CHARACTERS)
    const facts = boundedLines(item.facts, MAX_EVIDENCE_CHARACTERS)
    const inference = boundedLines(item.inference, MAX_EVIDENCE_CHARACTERS)
    const recommendation = safeLine(item.recommendation ?? '', 240)
    return [
      '### ' + title,
      '',
      '- 来源：' + (url ? '[' + url + '](' + url + ')' : '公开 B 站内容'),
      '- BV 号：' + (extractBvid(item.id) || '未取得'),
      '- 证据：' + (evidence.join('；') || '无可保存的字幕证据'),
      '- 事实：' + (facts.join('；') || '未形成经正文核验的事实摘要'),
      '- 推测与推荐理由：' + (inference.join('；') || recommendation || '根据当前兴趣和公开证据筛选'),
    ].join('\n')
  })
  return [
    '# 大肥鱼冲浪日报',
    '',
    '- 运行编号：' + runId,
    '- 生成时间：' + startedAt.toISOString(),
    '- 初筛：' + result.candidateCount,
    '- 深读：' + result.deepReadCount,
    '- 保留：' + result.items.length,
    '',
    ...rows,
  ].join('\n')
}

function reportDeliveryMessage(result, metadata) {
  const lines = [
    '本轮 Surf 只读冲浪已结束。日报保存在插件本地历史中。',
    '本轮保留 ' + result.items.length + ' 条。',
    '日报编号：' + metadata.id,
    '查看日报请使用 /surf report ' + metadata.id + '。',
  ]
  return lines.join('\n')
}

function safeLine(value, maximum) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, maximum)
}

function boundedLines(value, budget) {
  if (!Array.isArray(value)) return []
  const output = []
  let remaining = budget
  for (const entry of value) {
    const line = safeLine(entry, remaining)
    if (!line) continue
    output.push(line)
    remaining -= line.length
    if (remaining <= 0 || output.length >= 5) break
  }
  return output
}

function safeUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}

function extractBvid(value) {
  return typeof value === 'string' && /^BV[0-9a-z]+$/iu.test(value) ? value.toUpperCase() : null
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_CONFIG = Object.freeze({
  keywords: Object.freeze([]),
  scheduleEnabled: false,
  scheduleTime: '09:00',
  timezone: 'Asia/Shanghai',
  limits: Object.freeze({ candidates: 10, deepReads: 3, kept: 3, minutes: 15 }),
  remoteVisionEnabled: false,
  retention: Object.freeze({ reportsDays: 30, errorsDays: 7, runsDays: 30, dedupeDays: 90 }),
})

const RUN_STATES = new Set([
  'preparing',
  'discovering',
  'reading',
  'composing',
  'delivering',
  'done',
  'failed',
  'skipped',
  'paused',
])

const MAX_JSON_BYTES = 1024 * 1024
const MAX_REPORT_BYTES = 64 * 1024
const MAX_REPORT_LINES = 500
const MAX_RUNS = 500
const MAX_DEDUPE_KEYS = 5000
const MAX_ERRORS = 500
const ERROR_MESSAGES = Object.freeze({
  'life-missing': 'Life 未安装或未就绪。',
  'main-session-invalid': '当前主 Session 无效。',
  'life-session-identity-unverifiable': '当前 Life 主 Session 身份无法核实。',
  'api-missing': '必要接口缺失。',
  'not-logged-in': 'Life 未登录 B 站。',
  'bilibili-not-logged-in': 'Life 未登录 B 站。',
  'interest-unavailable': '没有当前可用的兴趣范围。',
  'no-interest-context': '没有当前可用的兴趣范围。',
  'read-failed': '公开内容读取失败。',
  'result-unknown': '上游结果未知，已冻结自动重试。',
  timeout: '冲浪超时。',
  interrupted: '冲浪运行已中断。',
  paused: '冲浪运行已暂停。',
  'rate-limited': '公开读取请求受到限制。',
  'parse-failed': '公开内容解析失败。',
  overlap: '上一轮冲浪仍在进行。',
  'delivery-failed': '日报投递未完成。',
  'delivery-unknown': '日报投递未收到持久化回执。',
  'storage-failure': '插件数据写入失败。',
  'schedule-denied': '每日任务没有通过宿主授权。',
  'schedule-conflict': '每日任务已在其他位置变更。',
  'schedule-failure': '每日任务没有保存成功。',
  'schedule-result-unknown': '每日任务写入结果未知，请检查宿主任务列表。',
  'schedule-authorization-required': '每日任务需要宿主授权。',
  'schedule-authorization-unavailable': '宿主授权界面不可用。',
  'schedule-authorization-rejected': '每日任务授权被拒绝。',
})

export class SurfStorageError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'SurfStorageError'
    this.code = code
  }
}

export function createDedupeKey(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new SurfStorageError('invalid-dedupe-value', '判重来源不能为空。')
  }

  const input = value.trim()
  const bvid = /^(?:bilibili:)?bv([A-Za-z0-9]+)$/iu.exec(input)
  if (bvid) return hashKey('bilibili:BV' + bvid[1])

  let canonicalValue = input
  try {
    const url = new URL(input)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new SurfStorageError('invalid-dedupe-value', '判重来源必须是公开网页地址或内容标识。')
    }
    if (url.username || url.password) {
      throw new SurfStorageError('invalid-dedupe-value', '网页地址不得包含凭据。')
    }
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_[a-z0-9_]+|spm|from|source)$/i.test(key)) url.searchParams.delete(key)
    }
    url.searchParams.sort()
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/u, '')
    const isBilibili = url.hostname === 'bilibili.com' || url.hostname.endsWith('.bilibili.com')
    const videoId = isBilibili && /^\/video\/bv([A-Za-z0-9]+)$/iu.exec(url.pathname)?.[1]
    canonicalValue = videoId ? 'bilibili:BV' + videoId : url.toString()
  } catch (error) {
    if (error instanceof SurfStorageError) throw error
    if (/^https?:\/\//i.test(input)) {
      throw new SurfStorageError('invalid-dedupe-value', '网页地址格式无效。', { cause: error })
    }
  }

  return hashKey(canonicalValue)
}

function hashKey(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function createSurfStorage({ root, trustedRoot, now = () => new Date() }) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new SurfStorageError('invalid-storage-root', '插件数据目录无效。')
  }
  if (typeof now !== 'function') {
    throw new SurfStorageError('invalid-storage-clock', '插件数据时钟无效。')
  }

  const storageRoot = path.resolve(root)
  trustedRoot ??= path.parse(storageRoot).root
  if (typeof trustedRoot !== 'string' || !trustedRoot.trim()) {
    throw new SurfStorageError('invalid-storage-root', '插件数据目录边界无效。')
  }
  const boundary = path.resolve(trustedRoot)
  const relativeRoot = path.relative(boundary, storageRoot)
  if (!relativeRoot || relativeRoot === '..' || relativeRoot.startsWith('..' + path.sep) || path.isAbsolute(relativeRoot)) {
    throw new SurfStorageError('invalid-storage-root', '插件数据目录必须位于受信目录内。')
  }
  const storageDirectories = relativeRoot.split(path.sep)
  const reportDirectories = [...storageDirectories, 'reports']
  const reportsRoot = path.join(storageRoot, 'reports')
  const configPath = path.join(storageRoot, 'config.json')
  const statePath = path.join(storageRoot, 'state.json')
  const errorsPath = path.join(storageRoot, 'errors.json')

  const configQueue = createSerialQueue()
  const stateQueue = createSerialQueue()
  const errorQueue = createSerialQueue()
  const reportQueue = createSerialQueue()

  async function readStorageJson(filePath, fallback) {
    if (!(await ensureStorageDirectory(storageDirectories))) return fallback
    return readJson(filePath, fallback)
  }

  async function writeStorageJson(filePath, value) {
    await ensureStorageDirectory(storageDirectories, true)
    await atomicWriteJson(filePath, value)
  }

  async function readConfig() {
    const raw = await readStorageJson(configPath, null)
    return normalizeConfig(raw)
  }

  async function writeConfig(input) {
    return configQueue(async () => {
      if (!isRecord(input)) {
        throw new SurfStorageError('invalid-config', '插件设置必须是对象。')
      }

      const current = await readConfig()
      const next = normalizeConfig({
        ...current,
        ...pick(input, ['scheduleEnabled', 'scheduleTime', 'timezone']),
        keywords: input.keywords === undefined ? current.keywords : input.keywords,
        limits: input.limits === undefined ? current.limits : { ...current.limits, ...input.limits },
        retention: input.retention === undefined
          ? current.retention
          : { ...current.retention, ...input.retention },
      })

      await stateQueue(() => reportQueue(() => errorQueue(async () => {
        // Prune under the old settings before extending retention. If the config
        // write fails, records valid under the old settings are still available.
        if (next.retention.runsDays > current.retention.runsDays || next.retention.dedupeDays > current.retention.dedupeDays) {
          await readAndPruneState(current.retention)
        }
        if (next.retention.reportsDays > current.retention.reportsDays) {
          await readReportEntries(current.retention.reportsDays)
        }
        if (next.retention.errorsDays > current.retention.errorsDays) {
          await readAndPruneErrors(current.retention.errorsDays)
        }
        await writeStorageJson(configPath, next)
      })))
      return next
    })
  }

  async function readState() {
    return stateQueue(async () => {
      const config = await readConfig()
      return readAndPruneState(config.retention)
    })
  }

  async function writeState(input) {
    return updateState(() => input)
  }

  async function updateState(update) {
    return stateQueue(async () => {
      const config = await readConfig()
      const raw = await readStorageJson(statePath, null)
      const time = currentTime()
      const current = normalizeState(raw, time, config.retention)
      const input = update(current)
      if (!isRecord(input)) {
        throw new SurfStorageError('invalid-state', '插件运行状态必须是对象。')
      }
      const state = normalizeState(input, time, config.retention)
      await writeStorageJson(statePath, state)
      return state
    })
  }

  async function readAndPruneState(retention) {
    const raw = await readStorageJson(statePath, null)
    const state = normalizeState(raw, currentTime(), retention)
    if (raw !== null && JSON.stringify(raw) !== JSON.stringify(state)) {
      await writeStorageJson(statePath, state)
    }
    return state
  }

  async function saveReport({ runId, createdAt, markdown }) {
    return reportQueue(async () => {
      const id = requireRunId(runId)
      const timestamp = canonicalDate(createdAt, 'invalid-report-date')
      const reportBody = validateMarkdown(markdown)
      const reportDate = new Date(timestamp).getTime()
      const age = currentTime().getTime() - reportDate
      if (age >= retentionMilliseconds((await readConfig()).retention.reportsDays)) {
        throw new SurfStorageError('report-expired', '日报已超过本地保留期限。')
      }

      await ensureStorageDirectory(reportDirectories, true)
      const reportPath = path.join(reportsRoot, id + '.md')
      const existing = await readReportFile(reportPath, id)
      if (existing) {
        if (existing.markdown !== reportBody) {
          throw new SurfStorageError('report-conflict', '相同运行编号已有不同日报。')
        }
        return { id, runId: id, createdAt: existing.createdAt }
      }

      const document = formatReportDocument(id, timestamp, reportBody)
      await pruneReports()
      await atomicWrite(reportPath, document, MAX_REPORT_BYTES)
      return { id, runId: id, createdAt: timestamp }
    })
  }

  async function listReports({ limit = 30 } = {}) {
    return reportQueue(async () => {
      const maxItems = clampInteger(limit, 30, 1, 100)
      const config = await readConfig()
      const entries = await readReportEntries(config.retention.reportsDays)
      return entries
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, maxItems)
        .map(({ id, createdAt }) => ({ id, runId: id, createdAt }))
    })
  }

  async function readReport(idInput) {
    return reportQueue(async () => {
      const id = requireRunId(idInput)
      if (!(await ensureStorageDirectory(reportDirectories))) return null
      const reportPath = path.join(reportsRoot, id + '.md')
      const entry = await readReportFile(reportPath, id)
      if (!entry) return null

      const config = await readConfig()
      const age = currentTime().getTime() - new Date(entry.createdAt).getTime()
      if (age >= retentionMilliseconds(config.retention.reportsDays)) {
        await rm(reportPath)
        return null
      }
      return entry.markdown
    })
  }

  async function appendError({ code, at }) {
    return errorQueue(async () => {
      const errorCode = requireErrorCode(code)
      const timestamp = canonicalDate(at ?? currentTime(), 'invalid-error-date')
      const safeEntry = {
        at: timestamp,
        code: errorCode,
        message: ERROR_MESSAGES[errorCode] ?? '本轮处理失败。',
      }
      const config = await readConfig()
      const time = currentTime()
      const previous = await readErrorRecords()
      const retained = retainErrors(previous, config.retention.errorsDays, time)
      if (isWithinRetention(timestamp, config.retention.errorsDays, time)) {
        retained.push(safeEntry)
      }
      const next = retained.slice(-MAX_ERRORS)
      await writeStorageJson(errorsPath, next)
      return safeEntry
    })
  }

  async function readErrors() {
    return errorQueue(async () => {
      const config = await readConfig()
      return readAndPruneErrors(config.retention.errorsDays)
    })
  }

  async function readErrorRecords() {
    const raw = await readStorageJson(errorsPath, [])
    if (!Array.isArray(raw)) {
      throw new SurfStorageError('storage-invalid-json-shape', '插件错误记录格式无效。')
    }
    return raw
  }

  async function readAndPruneErrors(retentionDays) {
    const raw = await readErrorRecords()
    const entries = retainErrors(raw, retentionDays, currentTime())
    if (JSON.stringify(raw) !== JSON.stringify(entries)) await writeStorageJson(errorsPath, entries)
    return entries
  }

  async function pruneReports() {
    const config = await readConfig()
    await readReportEntries(config.retention.reportsDays)
  }

  async function readReportEntries(retentionDays) {
    if (!(await ensureStorageDirectory(reportDirectories))) return []
    let fileNames
    try {
      fileNames = await readdir(reportsRoot)
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }

    const reports = []
    const time = currentTime()
    for (const fileName of fileNames) {
      if (!fileName.endsWith('.md')) continue
      const id = fileName.slice(0, -3)
      if (!isSafeRunId(id)) continue
      const reportPath = path.join(reportsRoot, fileName)
      const report = await readReportFile(reportPath, id)
      if (!report) continue
      if (!isWithinRetention(report.createdAt, retentionDays, time)) {
        await rm(reportPath)
        continue
      }
      reports.push({ id, createdAt: report.createdAt })
    }
    return reports
  }

  async function ensureStorageDirectory(components, create = false) {
    try {
      // The host owns the boundary and can legitimately place it under a system link.
      if (create) {
        try {
          const boundaryMetadata = await stat(boundary)
          if (!boundaryMetadata.isDirectory()) {
            throw new SurfStorageError('storage-unsafe-directory', '受信目录必须是普通目录。')
          }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          await mkdir(boundary, { recursive: true })
        }
      }
      let directory = boundary
      for (const component of components) {
        directory = path.join(directory, component)
        let metadata
        try {
          metadata = await lstat(directory)
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          if (!create) return false
          try {
            await mkdir(directory)
          } catch (error) {
            if (error.code !== 'EEXIST') throw error
          }
          metadata = await lstat(directory)
        }
        if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
          throw new SurfStorageError('storage-unsafe-directory', '插件数据目录必须是受信目录内的普通目录。')
        }
      }
      return true
    } catch (error) {
      if (error instanceof SurfStorageError) throw error
      throw new SurfStorageError('storage-unsafe-directory', '插件数据目录不可安全访问。', { cause: error })
    }
  }

  async function readReportFile(reportPath, expectedId) {
    const document = await readTextFile(reportPath, MAX_REPORT_BYTES, 'report-too-large')
    if (document === null) return null
    const match = /^<!-- surf-report\nrunId: ([A-Za-z0-9][A-Za-z0-9._-]{0,79})\ncreatedAt: ([^\n]{1,32})\n-->\n(?:\n)?/u.exec(document)
    if (!match || match[1] !== expectedId) {
      throw new SurfStorageError('storage-invalid-report', '插件日报元数据格式无效。')
    }
    return {
      createdAt: canonicalDate(match[2], 'storage-invalid-report'),
      markdown: document.slice(match[0].length).replace(/\n$/u, ''),
    }
  }

  function currentTime() {
    const time = now()
    if (!(time instanceof Date) || Number.isNaN(time.getTime())) {
      throw new SurfStorageError('invalid-storage-clock', '插件数据时钟返回值无效。')
    }
    return time
  }

  return {
    readConfig,
    writeConfig,
    readState,
    writeState,
    updateState,
    saveReport,
    listReports,
    readReport,
    appendError,
    readErrors,
  }
}

function createSerialQueue() {
  let tail = Promise.resolve()
  return function enqueue(operation) {
    const result = tail.then(operation, operation)
    tail = result.then(() => undefined, () => undefined)
    return result
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function pick(record, keys) {
  const result = {}
  for (const key of keys) {
    if (Object.hasOwn(record, key)) result[key] = record[key]
  }
  return result
}

function normalizeConfig(raw) {
  const input = isRecord(raw) ? raw : {}
  const limits = isRecord(input.limits) ? input.limits : {}
  const retention = isRecord(input.retention) ? input.retention : {}
  let timezone = typeof input.timezone === 'string' ? input.timezone.trim() : DEFAULT_CONFIG.timezone
  if (!timezone || timezone.length > 64 || !isTimeZone(timezone)) timezone = DEFAULT_CONFIG.timezone

  return {
    keywords: normalizeKeywords(input.keywords),
    scheduleEnabled: input.scheduleEnabled === true,
    scheduleTime: isClockTime(input.scheduleTime) ? input.scheduleTime : DEFAULT_CONFIG.scheduleTime,
    timezone,
    limits: {
      candidates: clampInteger(limits.candidates, DEFAULT_CONFIG.limits.candidates, 0, 10),
      deepReads: clampInteger(limits.deepReads, DEFAULT_CONFIG.limits.deepReads, 0, 3),
      kept: clampInteger(limits.kept, DEFAULT_CONFIG.limits.kept, 0, 3),
      minutes: clampInteger(limits.minutes, DEFAULT_CONFIG.limits.minutes, 1, 15),
    },
    // An older flag cannot authorize sampling without Life's public read-only capability.
    remoteVisionEnabled: DEFAULT_CONFIG.remoteVisionEnabled,
    retention: {
      reportsDays: clampInteger(retention.reportsDays, DEFAULT_CONFIG.retention.reportsDays, 1, DEFAULT_CONFIG.retention.reportsDays),
      errorsDays: clampInteger(retention.errorsDays, DEFAULT_CONFIG.retention.errorsDays, 1, DEFAULT_CONFIG.retention.errorsDays),
      runsDays: clampInteger(retention.runsDays, DEFAULT_CONFIG.retention.runsDays, 1, 365),
      dedupeDays: clampInteger(retention.dedupeDays, DEFAULT_CONFIG.retention.dedupeDays, 1, 365),
    },
  }
}

function normalizeKeywords(value) {
  if (!Array.isArray(value)) return []
  const unique = new Set()
  for (const entry of value.slice(0, 100)) {
    if (typeof entry !== 'string') continue
    const keyword = entry.replace(/[\u0000-\u001f\u007f]/gu, ' ').normalize('NFC').trim()
    if (keyword && keyword.length <= 64) unique.add(keyword)
  }
  return [...unique]
}

function normalizeState(raw, now, retention) {
  const input = isRecord(raw) ? raw : {}
  const runCutoff = now.getTime() - retentionMilliseconds(retention.runsDays)
  const dedupeCutoff = now.getTime() - retentionMilliseconds(retention.dedupeDays)
  const runIndex = new Map()
  if (Array.isArray(input.runs)) {
    for (const run of input.runs) {
      const normalized = normalizeRun(run)
      if (normalized && new Date(normalized.startedAt).getTime() > runCutoff) {
        runIndex.set(normalized.runId, normalized)
      }
    }
  }
  const runs = [...runIndex.values()].slice(-MAX_RUNS)
  const dedupe = new Map()
  if (Array.isArray(input.seenKeys)) {
    for (const entry of input.seenKeys) {
      const normalized = normalizeDedupeEntry(entry)
      if (normalized && new Date(normalized.at).getTime() > dedupeCutoff) dedupe.set(normalized.key, normalized)
    }
  }
  const seenKeys = [...dedupe.values()]
    .sort((left, right) => left.at.localeCompare(right.at))
    .slice(-MAX_DEDUPE_KEYS)

  return {
    paused: input.paused === true,
    mainSessionId: normalizeSessionId(input.mainSessionId),
    scheduleId: normalizeOpaqueId(input.scheduleId, 160),
    runs,
    seenKeys,
  }
}

function normalizeRun(value) {
  if (!isRecord(value) || !isSafeRunId(value.runId)) return null
  if (value.trigger !== 'manual' && value.trigger !== 'schedule') return null
  if (!RUN_STATES.has(value.state)) return null
  const startedAt = tryCanonicalDate(value.startedAt)
  const deadlineAt = tryCanonicalDate(value.deadlineAt)
  if (!startedAt || !deadlineAt) return null
  const endedAt = value.endedAt === null || value.endedAt === undefined ? null : tryCanonicalDate(value.endedAt)
  if (value.endedAt && !endedAt) return null
  const errorCode = value.errorCode === null || value.errorCode === undefined ? null : normalizeErrorCode(value.errorCode)
  if (value.errorCode && !errorCode) return null

  return {
    runId: value.runId,
    trigger: value.trigger,
    state: value.state,
    startedAt,
    endedAt,
    deadlineAt,
    candidateCount: clampInteger(value.candidateCount, 0, 0, 10000),
    deepReadCount: clampInteger(value.deepReadCount, 0, 0, 10000),
    keptCount: clampInteger(value.keptCount, 0, 0, 10000),
    errorCode,
  }
}

function normalizeDedupeEntry(value) {
  if (typeof value === 'string') {
    if (!isDedupeHash(value)) return null
    return { key: value.toLowerCase(), at: new Date(0).toISOString() }
  }
  if (!isRecord(value) || !isDedupeHash(value.key)) return null
  const at = tryCanonicalDate(value.at)
  if (!at) return null
  return { key: value.key.toLowerCase(), at }
}

function normalizeErrorRecord(value) {
  if (!isRecord(value)) return null
  const code = normalizeErrorCode(value.code)
  const at = tryCanonicalDate(value.at)
  if (!code || !at) return null
  return {
    at,
    code,
    message: ERROR_MESSAGES[code] ?? '本轮处理失败。',
  }
}

function retainErrors(records, days, time) {
  return records
    .map(normalizeErrorRecord)
    .filter((entry) => entry && isWithinRetention(entry.at, days, time))
    .slice(-MAX_ERRORS)
}

function validateMarkdown(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new SurfStorageError('invalid-report', '日报内容不能为空。')
  }
  const markdown = value.replace(/\r\n?/gu, '\n').trim()
  if (Buffer.byteLength(markdown, 'utf8') > MAX_REPORT_BYTES - 256) {
    throw new SurfStorageError('report-too-large', '日报超过本地单文件限制。')
  }
  if (markdown.split('\n').length > MAX_REPORT_LINES) {
    throw new SurfStorageError('report-too-long', '日报行数超过本地限制。')
  }
  if (/\b(SESSDATA|Cookie|Set-Cookie|Authorization)\s*[:=]\s*\S+/iu.test(markdown)) {
    throw new SurfStorageError('report-sensitive-data', '日报疑似包含凭据内容。')
  }
  return markdown
}

function formatReportDocument(runId, createdAt, markdown) {
  return '<!-- surf-report\nrunId: ' + runId + '\ncreatedAt: ' + createdAt + '\n-->\n\n' + markdown + '\n'
}

async function readJson(filePath, fallback) {
  const value = await readTextFile(filePath, MAX_JSON_BYTES, 'storage-file-too-large')
  if (value === null) return fallback
  try {
    return JSON.parse(value)
  } catch (error) {
    throw new SurfStorageError('storage-invalid-json', '插件数据 JSON 已损坏。', { cause: error })
  }
}

async function readTextFile(filePath, maxBytes, tooLargeCode) {
  let metadata
  try {
    metadata = await lstat(filePath)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new SurfStorageError('storage-read-failed', '插件数据读取失败。', { cause: error })
  }
  if (!metadata.isFile()) {
    throw new SurfStorageError('storage-unsafe-file', '插件数据目标不是普通文件。')
  }
  if (metadata.size > maxBytes) {
    throw new SurfStorageError(tooLargeCode, '插件数据文件超过大小限制。')
  }
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new SurfStorageError('storage-read-failed', '插件数据读取失败。', { cause: error })
  }
}

async function atomicWriteJson(filePath, value) {
  const json = JSON.stringify(value, null, 2) + '\n'
  await atomicWrite(filePath, json, MAX_JSON_BYTES)
}

async function atomicWrite(filePath, value, maxBytes) {
  if (Buffer.byteLength(value, 'utf8') > maxBytes) {
    throw new SurfStorageError('storage-file-too-large', '插件数据文件超过大小限制。')
  }
  const parent = path.dirname(filePath)
  const tempPath = path.join(parent, '.' + path.basename(filePath) + '.' + randomUUID() + '.tmp')
  let file
  try {
    file = await open(tempPath, 'wx', 0o600)
    try {
      await file.writeFile(value, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(tempPath, filePath)
  } catch (error) {
    if (file) {
      try {
        await rm(tempPath, { force: true })
      } catch (cleanupError) {
        error = new AggregateError([error, cleanupError], '插件数据临时文件清理失败。')
      }
    }
    throw new SurfStorageError('storage-write-failed', '插件数据写入失败。', { cause: error })
  }
}

function canonicalDate(value, errorCode) {
  const result = tryCanonicalDate(value)
  if (!result) throw new SurfStorageError(errorCode, '插件记录时间无效。')
  return result
}

function tryCanonicalDate(value) {
  if (typeof value !== 'string' && !(value instanceof Date)) return null
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function normalizeOpaqueId(value, maxLength) {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (id.length > maxLength || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(id)) return null
  return id
}

function normalizeSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : null
}

function normalizeErrorCode(value) {
  return typeof value === 'string' && Object.hasOwn(ERROR_MESSAGES, value) ? value : null
}

function requireErrorCode(value) {
  const code = normalizeErrorCode(value)
  if (!code) throw new SurfStorageError('invalid-error-code', '错误代码必须使用 kebab-case。')
  return code
}

function requireRunId(value) {
  if (!isSafeRunId(value)) throw new SurfStorageError('invalid-run-id', '运行编号格式无效。')
  return value
}

function isSafeRunId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(value)
}

function isDedupeHash(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/iu.test(value)
}

function isClockTime(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)) return false
  return true
}

function isTimeZone(value) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function clampInteger(value, fallback, minimum, maximum) {
  if (!Number.isSafeInteger(value)) return fallback
  return Math.max(minimum, Math.min(maximum, value))
}

function isWithinRetention(timestamp, days, now) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return false
  const age = now.getTime() - date.getTime()
  return age < retentionMilliseconds(days)
}

function retentionMilliseconds(days) {
  return days * 86400000
}

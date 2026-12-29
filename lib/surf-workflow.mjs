import { createHash } from 'node:crypto'

const ALLOWED_TOOLS = new Set(['bili_home_recommendations', 'bili_search', 'bili_hot_videos', 'bili_video_info', 'bili_subtitle', 'bili_comments'])
const MAX_CANDIDATES = 10
const MAX_DEEP_READS = 3
const MAX_KEPT_ITEMS = 3
const MAX_TRANSCRIPT = 32_000
const MAX_READ_ATTEMPTS = 3
const DEFAULT_RETRY_DELAY_MS = 25
const RETRYABLE_FAILURES = new Set(['rate-limited', 'timeout'])
const FAILURE_PRIORITY = ['capability-missing', 'bilibili-not-logged-in', 'rate-limited', 'timeout', 'parse-failed', 'read-failed']
const UNKNOWN_OUTCOMES = new Set(['result-unknown', 'unknown-result', 'uncertain-no-retry', 'reservation-held', 'metadata-read-busy'])
const PRIVATE_READ_CHOICES = new Set(['prefer-not-to-share', 'not-now', 'already-settled', 'unavailable'])

function text(value, maximum = MAX_TRANSCRIPT) {
  return typeof value === 'string'
    ? value.slice(0, maximum).replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, ' ').trim()
    : ''
}

function failure(code, retry = true) {
  return Object.assign(new Error(code), { code, retry })
}

function toolReceipt(value) {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      throw failure('parse-failed')
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('parse-failed')
  return value
}

function errorCode(value) {
  const rawCode = value?.failureCode ?? value?.errorCode ?? value?.code ?? value?.status ?? value?.reason
  const code = typeof rawCode === 'string' ? rawCode.toLowerCase().replaceAll('_', '-') : ''
  const message = diagnosticMessage(value)
  if (value?.no_retry === true || value?.uncertain === true || UNKNOWN_OUTCOMES.has(code)
    || UNKNOWN_OUTCOMES.has(value?.status)
    || message === '相同的只读动作仍在执行或尚不能安全恢复，未重复调用平台') return 'result-unknown'
  if (message === 'session-integration-paused') return 'paused'
  if (budgetDeferred(value)) return 'rate-limited'
  if (value?.loggedIn === false || ['not-logged-in', 'login-required'].includes(code)) return 'bilibili-not-logged-in'
  if (PRIVATE_READ_CHOICES.has(value?.choice) || value?.lifeAction === 'blocked') return 'capability-missing'
  if (FAILURE_PRIORITY.includes(code) || code === 'paused') return code
  if (['unknown-tool', 'tool-not-found', 'life-read-not-registered'].includes(code)) return 'capability-missing'
  if (['tool-timeout', 'metadata-timeout', 'etimedout'].includes(code)
    || ['request-timeout', 'initialize-timeout'].includes(value?.transportCode)) return 'timeout'
  if (['rate-limit', 'http-429', 'metadata-rate-limited'].includes(code)) return 'rate-limited'
  if (['invalid-json', 'response-parse-error', 'metadata-response-invalid'].includes(code)) return 'parse-failed'
  if (['cancelled', 'aborted', 'abort-err', 'life-read-scope-changed', 'session-integration-paused'].includes(code)) return 'paused'

  // Life can return a comment fetch error or flatten a transport exception to text.
  // Only inspect explicit diagnostic markers in error fields, never public content.
  const platformError = /(?:\bcode\b|错误码|响应码|\bHTTP\b)\s*[=:：]?\s*(-?[0-9]{2,5})\b/i
  const platformCode = value?.platformCode || (typeof value?.code === 'number' ? value.code : 0)
    || Number(message.match(platformError)?.[1])
  if (platformCode === -101) return 'bilibili-not-logged-in'
  if (code === 'metadata-account-unavailable') return 'capability-missing'
  if ([-352, -412, -509, 429].includes(platformCode)) return 'rate-limited'
  if (/^MCP (?:tools\/call|initialize) 超时（[0-9]+ms）/u.test(message)) return 'timeout'
  return 'read-failed'
}

// Life's public metadata adapter may flatten typed errors to bounded text.
function diagnosticMessage(value) {
  return text(value?.error ?? value?.message, 240)
}

function budgetDeferred(value) {
  return value?.status === 'shared-budget-deferred' || value?.name === 'BiliReadDeferredError'
    || diagnosticMessage(value).startsWith('B站后台读取已暂停（')
}

function rejectedReceipt(value) {
  return value.ok === false || value.success === false || value.isError === true || value.error
    || value.failureCode || value.errorCode || typeof value.code === 'number' && value.code !== 0
    || value.blocked === true || value.no_retry === true || value.uncertain === true
    || value.status === 'partial_failure' || UNKNOWN_OUTCOMES.has(value.status)
    || PRIVATE_READ_CHOICES.has(value.choice) || value.lifeAction === 'blocked'
}

function dedupeKey(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function limit(value, fallback, maximum) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(maximum, Math.floor(number))) : fallback
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase()
}

function searchTopics(keywords, interests) {
  const configured = Array.isArray(keywords) ? keywords.slice(0, 16) : []
  const supplied = Array.isArray(interests) ? interests.slice(0, 16) : []
  const topics = new Map()
  for (let index = 0; index < 16 && topics.size < 16; index += 1) {
    for (const value of [configured[index], supplied[index]]) {
      const keyword = text(value, 120)
      const key = normalize(keyword)
      if (!key || topics.has(key) || topics.size >= 16) continue
      const escaped = key.replace(/[.*+?^{}()|[\]\\$]/g, '\\$&')
      const latinOrNumber = /[\p{Script=Latin}\p{N}]/u
      const leading = latinOrNumber.test(key[0]) ? '(?<![\\p{Script=Latin}\\p{N}])' : ''
      const trailing = latinOrNumber.test(key.at(-1)) ? '(?![\\p{Script=Latin}\\p{N}])' : ''
      topics.set(key, { keyword, key, pattern: new RegExp(leading + escaped + trailing, 'u') })
    }
  }
  const values = [...topics.values()]
  return values.map(topic => ({
    ...topic,
    themeKey: values
      .filter(candidate => candidate.key !== topic.key && topic.key.includes(candidate.key))
      .sort((left, right) => left.key.length - right.key.length)[0]?.key ?? topic.key,
  }))
}

function bvidOf(value) {
  return typeof value === 'string' && /^BV[0-9A-Za-z]{10}$/.test(value) ? value : ''
}

function timestamp(value, observedAt) {
  const input = typeof value === 'number' || typeof value === 'string' ? String(value) : ''
  let parsed = 0
  if (/^[1-9][0-9]{9}$/u.test(input)) parsed = Number(input) * 1000
  else if (/^[1-9][0-9]{12}$/u.test(input)) parsed = Number(input)
  else if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(input)) {
    const day = input.slice(0, 10)
    const midnight = new Date(day + 'T00:00:00Z')
    if (Number.isFinite(midnight.getTime()) && midnight.toISOString().startsWith(day)) parsed = Date.parse(input)
  }
  return parsed > 0 && parsed <= observedAt ? parsed : 0
}

function topicMatches(title, description, topics) {
  const normalizedTitle = normalize(title)
  const normalizedDescription = normalize(description)
  return topics.map(topic => ({
    topic,
    relevance: topic.pattern.test(normalizedTitle) ? 2 : topic.pattern.test(normalizedDescription) ? 1 : 0,
  })).filter(match => match.relevance > 0).sort((a, b) =>
    b.relevance - a.relevance || b.topic.key.length - a.topic.key.length)
}

function formatTime(seconds) {
  const whole = Math.floor(seconds)
  const parts = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
  return parts.slice(parts[0] ? 0 : 1).map(part => String(part).padStart(2, '0')).join(':')
}

function excerpt(value, maximum, anchor = 0) {
  if (value.length <= maximum) return value
  const start = Math.max(0, Math.min(anchor - Math.floor(maximum / 4), value.length - maximum))
  const end = start + maximum
  return (start ? '…' : '') + value.slice(start, end).trim() + (end < value.length ? '…' : '')
}

function captionOf(value, bvid) {
  if (value.bvid !== bvid || value.read_evidence?.verified === false) throw failure('parse-failed')
  if (value.subtitle_evidence === 'none' && value.visual_fallback === 'not_attempted') return ''
  const transcript = text(value.text, MAX_TRANSCRIPT)
  if (value.subtitle_evidence !== 'caption_text' || !transcript) throw failure('parse-failed')
  return transcript
}

function hasContextualTopic(value, topic) {
  const normalizedValue = normalize(value)
  const index = normalizedValue.search(topic.pattern)
  if (index < 0 || normalizedValue.length < Math.max(topic.key.length + 2, 8)) return false
  const prefix = normalizedValue.slice(Math.max(0, index - 8), index)
  return !/(?:不讨论|不涉及|不包含|不属于)$/u.test(prefix)
}

function captionQuote(value, transcript, normalizedTranscript, topic) {
  const segment = (Array.isArray(value.timed_segments) ? value.timed_segments.slice(0, 160) : [])
    .map(row => ({ start: row?.startSeconds, end: row?.endSeconds, quote: text(row?.text, 180) }))
    .find(({ start, end, quote }) => Number.isFinite(start) && Number.isFinite(end)
      && start >= 0 && end > start && end <= 43200 && topic.pattern.test(normalize(quote))
      && normalizedTranscript.includes(normalize(quote)) && hasContextualTopic(quote, topic))
  const source = segment?.quote ?? (hasContextualTopic(transcript, topic) ? transcript : '')
  if (!source) return null
  const maximum = Math.min(180, transcript.length - 1)
  const anchor = normalize(source).search(topic.pattern)
  return {
    timestamp: segment ? formatTime(segment.start) : '',
    quote: excerpt(source, maximum, anchor),
  }
}

function captionEvidence({ value, transcript }, matches) {
  const normalizedTranscript = normalize(transcript)
  for (const match of matches) {
    if (!match.topic.pattern.test(normalizedTranscript)) continue
    const quotation = captionQuote(value, transcript, normalizedTranscript, match.topic)
    if (quotation) return { match, ...quotation }
  }
  return null
}

function commentQuote(value, bvid, topic) {
  if (value.bvid !== bvid || value.read_evidence?.verified === false
    || !Array.isArray(value.comments) || value.count !== value.comments.length || value.count > 5) {
    throw failure('parse-failed')
  }
  for (const row of value.comments) {
    const id = typeof row?.rpid === 'string' || Number.isSafeInteger(row?.rpid) ? String(row.rpid) : ''
    const body = text(row?.content, 240)
    if (/^[1-9]\d{0,19}$/.test(id) && hasContextualTopic(body, topic)) {
      return '公开评论 #' + id + ' 的网友观点：「' + excerpt(body, Math.min(80, Math.ceil(body.length / 2))) + '」'
    }
  }
  return ''
}

function compareRank(left, right) {
  const freshness = Number(Boolean(right.publishedAt)) - Number(Boolean(left.publishedAt))
  return right.relevance - left.relevance || right.evidenceScore - left.evidenceScore || freshness
    || (right.publishedAt ?? 0) - (left.publishedAt ?? 0)
}

function distinctTopics(candidates) {
  const themes = new Set()
  return candidates.filter(({ topic }) => {
    const themeKey = topic.themeKey ?? topic.key
    if (themes.has(themeKey)) return false
    themes.add(themeKey)
    return true
  })
}

function progress(onProgress, state, candidateCount, deepReadCount, processedCount) {
  try {
    onProgress(state, { candidateCount, deepReadCount, processedCount })
  } catch {
    return
  }
}

function retryDelay(delayMs, attempt) {
  const wait = Math.max(0, delayMs * attempt)
  return wait ? new Promise(resolve => setTimeout(resolve, wait)) : Promise.resolve()
}

function result({ ok, status, candidateCount, deepReadCount, processedCount, items = [], diagnostics, errorCode: failureCode, readKeys }) {
  const output = { ok, status, candidateCount, processedCount, deepReadCount, items, diagnostics, readKeys }
  if (failureCode) output.errorCode = failureCode
  return output
}

export async function runSurfWorkflow({
  callTool,
  config = {},
  interestContext = [],
  seenKeys = [],
  signal,
  now = () => new Date(),
  onProgress = () => {},
  dedupeKeyFor = dedupeKey,
}) {
  const topics = searchTopics(config.keywords, interestContext)
  const settings = config.limits ?? {}
  const candidateLimit = limit(settings.candidates, MAX_CANDIDATES, MAX_CANDIDATES)
  const deepReadLimit = limit(settings.deepReads, MAX_DEEP_READS, MAX_DEEP_READS)
  const keptLimit = limit(settings.kept, MAX_KEPT_ITEMS, MAX_KEPT_ITEMS)
  const alreadyRead = new Set(Array.isArray(seenKeys) ? seenKeys : [])
  const diagnostics = []
  const candidates = new Map()
  const readKeys = []
  let deepReadCount = 0
  let processedCount = 0
  let searchSucceeded = false
  let observedAt
  const configuredRetryDelay = Number(config.retryDelayMs)
  const retryDelayMs = Number.isFinite(configuredRetryDelay)
    ? Math.max(0, configuredRetryDelay)
    : DEFAULT_RETRY_DELAY_MS

  const finish = (error, items = []) => result({
    ok: !error, status: error === 'paused' ? 'paused' : error ? 'failed' : 'done',
    candidateCount: candidates.size, processedCount, deepReadCount, items, diagnostics, errorCode: error, readKeys,
  })

  if (typeof callTool !== 'function' || typeof dedupeKeyFor !== 'function') {
    diagnostics.push({ code: 'invalid-input' })
    return finish('invalid-input')
  }
  if (!topics.length) {
    diagnostics.push({ code: 'capability-missing', reason: 'interest-unavailable' })
    return finish('capability-missing')
  }

  async function read(name, args, project) {
    // Life's account home feed permits one read attempt per round.
    const maxAttempts = name === 'bili_home_recommendations' ? 1 : MAX_READ_ATTEMPTS
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        if (!ALLOWED_TOOLS.has(name)) throw failure('capability-missing')
        if (signal?.aborted) throw failure('paused')
        const raw = await callTool(name, args, { signal })
        if (signal?.aborted) throw failure('paused')
        const value = toolReceipt(raw)
        if (rejectedReceipt(value)) throw failure(errorCode(value), !value.blocked && !budgetDeferred(value))
        return project(value)
      } catch (error) {
        const code = errorCode(error)
        if (['result-unknown', 'paused'].includes(code)) {
          diagnostics.push({ code, tool: name, attempts: attempt })
          throw failure(code)
        }
        if (!RETRYABLE_FAILURES.has(code) || error?.retry === false || budgetDeferred(error) || attempt === maxAttempts) {
          diagnostics.push({ code, tool: name, attempts: attempt })
          return null
        }
        await retryDelay(retryDelayMs, attempt)
      }
    }
    return null
  }

  function collect(value, quota, keyword) {
    if (!Array.isArray(value.videos) || value.count !== value.videos.length
      || (keyword !== undefined && value.keyword !== keyword)) throw failure('parse-failed')

    const remaining = candidateLimit - processedCount
    const rowLimit = Math.min(quota, Math.max(0, remaining))
    for (const row of value.videos.slice(0, rowLimit)) {
      processedCount += 1
      const bvid = bvidOf(row?.bvid)
      const title = text(row?.title, 200)
      if (!bvid || !title) continue
      const key = dedupeKeyFor('bilibili:' + bvid)
      if (!key || alreadyRead.has(key)) continue
      const publishedAt = timestamp(row.pubdate, observedAt) || null
      const existing = candidates.get(key)
      if (existing) {
        if (existing.bvid === bvid && !existing.publishedAt && publishedAt) existing.publishedAt = publishedAt
        continue
      }
      const description = text(row.description, 240) || text(row.desc, 240)
      const matches = topicMatches(title, description, topics)
      if (!matches.length) continue
      candidates.set(key, {
        bvid, title, description, key, matches, ...matches[0], evidenceScore: 0,
        publishedAt,
      })
    }
    return true
  }

  try {
    if (signal?.aborted) {
      diagnostics.push({ code: 'paused' })
      return finish('paused')
    }
    observedAt = now().getTime()
    progress(onProgress, 'discovering', 0, 0, processedCount)
    const homeLimit = Math.min(3, Math.floor(candidateLimit / 2))
    if (homeLimit > 0) {
      await read('bili_home_recommendations', {}, value => collect(value, homeLimit))
    }
    for (const [index, { keyword }] of topics.entries()) {
      if (candidates.size >= candidateLimit || processedCount >= candidateLimit) break
      const quota = Math.min(
        Math.ceil((candidateLimit - candidates.size) / (topics.length - index)),
        candidateLimit - processedCount,
      )
      const received = await read('bili_search', { keyword, num: quota, order: 'pubdate' },
        value => collect(value, quota, keyword))
      searchSucceeded ||= received === true
    }
    if (searchSucceeded && candidates.size < Math.min(candidateLimit, deepReadLimit) && processedCount < candidateLimit) {
      const quota = Math.min(candidateLimit - candidates.size, candidateLimit - processedCount)
      await read('bili_hot_videos', { pn: 1, ps: quota }, value => collect(value, quota))
    }

    const ranked = [...candidates.values()].sort(compareRank)
    const shortlist = ranked.slice(0, deepReadLimit)
    const completed = []
    progress(onProgress, 'reading', candidates.size, 0, processedCount)
    for (const candidate of shortlist) {
      const { bvid } = candidate
      deepReadCount += 1
      progress(onProgress, 'reading', candidates.size, deepReadCount, processedCount)
      const detail = await read('bili_video_info', { bvid }, value => {
        if (value.bvid !== bvid || !text(value.title, 200)) throw failure('parse-failed')
        return value
      })
      if (!detail) continue
      const caption = await read('bili_subtitle', { bvid }, value => ({ value, transcript: captionOf(value, bvid) }))
      if (!caption) continue
      readKeys.push(candidate.key)
      if (caption.transcript.length < 2) continue
      const quotation = captionEvidence(caption, candidate.matches)
      if (!quotation) continue
      const { match, quote, timestamp: time } = quotation
      const title = text(detail.title, 200)
      const description = text(detail.description, 240)
      const locator = time ? '（' + time + '）' : ''
      const evidence = ['公开字幕引用' + locator + '：「' + quote + '」']
      const inference = []
      if (quote.length < 64) {
        const comment = await read('bili_comments', { bvid, num: 5 }, value => commentQuote(value, bvid, match.topic))
        if (comment) {
          evidence.push(comment)
          inference.push('这条评论是读者观点，不能用于确认视频内容或结论。')
        }
      }
      if (description) evidence.push('公开简介引用：「' + excerpt(description, 80) + '」')
      const publishedAt = timestamp(detail.pubdate, observedAt) || candidate.publishedAt
      if (!publishedAt) diagnostics.push({ code: 'freshness-unavailable', tool: 'bili_video_info', bvid })
      completed.push({
        ...match, evidenceScore: time ? 2 : 1, publishedAt,
        item: {
          id: bvid, source: 'bilibili', url: 'https://www.bilibili.com/video/' + bvid + '/',
          title, observedAt: now().toISOString(), evidence,
          facts: ['公开字幕' + locator + '提到：「' + quote + '」'], inference,
          privacy: 'public', dedupeKey: candidate.key,
          freshness: publishedAt
            ? { status: 'verified', publishedAt: new Date(publishedAt).toISOString() }
            : { status: 'unavailable', reason: 'publication-time-unavailable' },
          recommendation: '公开字幕涉及「' + match.topic.keyword + '」，可从原视频核对。',
        },
      })
    }

    const items = distinctTopics(completed.sort(compareRank)).slice(0, keptLimit).map(entry => entry.item)
    const relevantFailures = diagnostics.filter(entry => !['bili_home_recommendations', 'bili_hot_videos', 'bili_comments'].includes(entry.tool))
    const blocking = FAILURE_PRIORITY.find(code => relevantFailures.some(entry => entry.code === code))
    return finish(completed.length || searchSucceeded && !deepReadCount ? undefined : blocking, items)
  } catch (error) {
    return finish(errorCode(error))
  }
}

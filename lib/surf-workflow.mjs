import { createHash } from 'node:crypto'

const ALLOWED_TOOLS = new Set(['bili_home_recommendations', 'bili_search', 'bili_hot_videos', 'bili_video_info', 'bili_subtitle', 'bili_comments'])
const MAX_CANDIDATES = 10
const MAX_DEEP_READS = 3
const MAX_KEPT_ITEMS = 3
const MAX_TRANSCRIPT = 32_000
const MAX_DATE_MS = 8_640_000_000_000_000
const MAX_READ_ATTEMPTS = 3
const DEFAULT_RETRY_DELAY_MS = 25
const RETRYABLE_FAILURES = new Set(['rate-limited', 'timeout', 'read-failed'])
const FAILURE_PRIORITY = ['capability-missing', 'bilibili-not-logged-in', 'rate-limited', 'timeout', 'parse-failed', 'read-failed']

function text(value, maximum = MAX_TRANSCRIPT) {
  return typeof value === 'string'
    ? value.slice(0, maximum).replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, ' ').trim()
    : ''
}

function failure(code) {
  return Object.assign(new Error(code), { code })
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
  if (value?.no_retry === true || value?.uncertain === true || ['result-unknown', 'unknown-result', 'uncertain-no-retry'].includes(code)) return 'result-unknown'
  if (value?.loggedIn === false || value?.platformCode === -101 || value?.code === -101 || ['not-logged-in', 'login-required'].includes(code)) return 'bilibili-not-logged-in'
  if (FAILURE_PRIORITY.includes(code) || code === 'paused') return code
  if (['unknown-tool', 'tool-not-found'].includes(code)) return 'capability-missing'
  if (['tool-timeout', 'metadata-timeout', 'etimedout'].includes(code)) return 'timeout'
  if ([-352, -412, 429].includes(value?.platformCode ?? value?.code) || ['rate-limit', 'http-429', 'metadata-rate-limited'].includes(code)) return 'rate-limited'
  if (['invalid-json', 'response-parse-error', 'metadata-response-invalid'].includes(code)) return 'parse-failed'
  if (['cancelled', 'aborted', 'abort-err'].includes(code)) return 'paused'
  return 'read-failed'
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
  return [...topics.values()]
}

function bvidOf(value) {
  return typeof value === 'string' && /^BV[0-9A-Za-z]{10}$/.test(value) ? value : ''
}

function timestamp(value) {
  const number = Number(value)
  if (Number.isFinite(number) && number > 0) {
    const milliseconds = number > 1e12 ? number : number * 1000
    return milliseconds <= MAX_DATE_MS ? milliseconds : 0
  }
  const parsed = typeof value === 'string' ? Date.parse(value) : 0
  return parsed > 0 && parsed <= MAX_DATE_MS ? parsed : 0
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

function captionQuote(value, transcript, topic) {
  const normalizedTranscript = normalize(transcript)
  const segment = (Array.isArray(value.timed_segments) ? value.timed_segments.slice(0, 160) : [])
    .map(row => ({ start: row?.startSeconds, end: row?.endSeconds, quote: text(row?.text, 180) }))
    .find(({ start, end, quote }) => Number.isFinite(start) && Number.isFinite(end)
      && start >= 0 && end > start && end <= 43200 && topic.pattern.test(normalize(quote))
      && normalizedTranscript.includes(normalize(quote)))
  const source = segment?.quote ?? transcript
  const maximum = Math.min(180, transcript.length - 1)
  const anchor = normalize(source).search(topic.pattern)
  return {
    timestamp: segment ? formatTime(segment.start) : '',
    quote: excerpt(source, maximum, anchor),
  }
}

function commentQuote(value, bvid) {
  if (value.bvid !== bvid || value.read_evidence?.verified === false
    || !Array.isArray(value.comments) || value.count !== value.comments.length || value.count > 5) {
    throw failure('parse-failed')
  }
  for (const row of value.comments) {
    const id = typeof row?.rpid === 'string' || Number.isSafeInteger(row?.rpid) ? String(row.rpid) : ''
    const body = text(row?.content, 240)
    if (/^[1-9]\d{0,19}$/.test(id) && body.length > 1) {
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
    if (themes.has(topic.key)) return false
    themes.add(topic.key)
    return true
  })
}

function progress(onProgress, state, candidateCount, deepReadCount) {
  try {
    onProgress(state, { candidateCount, deepReadCount })
  } catch {
    return
  }
}

function retryDelay(delayMs, attempt) {
  const wait = Math.max(0, delayMs * attempt)
  return wait ? new Promise(resolve => setTimeout(resolve, wait)) : Promise.resolve()
}

function result({ ok, status, candidateCount, deepReadCount, items = [], diagnostics, errorCode: failureCode, readKeys }) {
  const output = { ok, status, candidateCount, deepReadCount, items, diagnostics, readKeys }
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
  let searchSucceeded = false
  const configuredRetryDelay = Number(config.retryDelayMs)
  const retryDelayMs = Number.isFinite(configuredRetryDelay)
    ? Math.max(0, configuredRetryDelay)
    : DEFAULT_RETRY_DELAY_MS

  const finish = (error, items = []) => result({
    ok: !error, status: error === 'paused' ? 'paused' : error ? 'failed' : 'done',
    candidateCount: candidates.size, deepReadCount, items, diagnostics, errorCode: error, readKeys,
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
    for (let attempt = 1; attempt <= MAX_READ_ATTEMPTS; attempt += 1) {
      try {
        if (!ALLOWED_TOOLS.has(name)) throw failure('capability-missing')
        if (signal?.aborted) throw failure('paused')
        const raw = await callTool(name, args, { signal })
        if (signal?.aborted) throw failure('paused')
        const value = toolReceipt(raw)
        if (value.ok === false || value.error || value.blocked === true || value.no_retry === true
          || value.uncertain === true || value.status === 'partial_failure') throw failure(errorCode(value))
        return project(value)
      } catch (error) {
        const code = errorCode(error)
        if (['result-unknown', 'paused'].includes(code)) {
          diagnostics.push({ code, tool: name, attempts: attempt })
          throw failure(code)
        }
        if (!RETRYABLE_FAILURES.has(code) || attempt === MAX_READ_ATTEMPTS) {
          diagnostics.push({ code, tool: name, attempts: attempt })
          return null
        }
        await retryDelay(retryDelayMs, attempt)
      }
    }
    return null
  }

  function collect(value, quota, origin, keyword) {
    if (!Array.isArray(value.videos) || value.count !== value.videos.length
      || (keyword !== undefined && value.keyword !== keyword)) throw failure('parse-failed')

    for (const row of value.videos.slice(0, origin === 'home' ? 12 : quota)) {
      const bvid = bvidOf(row?.bvid)
      const title = text(row?.title, 200)
      if (!bvid || !title) continue
      const description = text(row.description, 240) || text(row.desc, 240)
      const matches = topicMatches(title, description, topics)
      if (!matches.length) continue
      const key = dedupeKeyFor('bilibili:' + bvid)
      if (!key || alreadyRead.has(key) || candidates.has(key)) continue
      candidates.set(key, {
        bvid, title, description, key, origin, matches, ...matches[0], evidenceScore: 0,
        publishedAt: timestamp(row.pubdate) || null,
      })
      quota -= 1
      if (quota <= 0) break
    }
    return true
  }

  try {
    if (signal?.aborted) {
      diagnostics.push({ code: 'paused' })
      return finish('paused')
    }
    progress(onProgress, 'discovering', 0, 0)
    const homeLimit = Math.min(3, Math.floor(candidateLimit / 2))
    if (homeLimit > 0) {
      await read('bili_home_recommendations', {}, value => collect(value, homeLimit, 'home'))
    }
    for (const [index, { keyword }] of topics.entries()) {
      if (candidates.size >= candidateLimit) break
      const quota = Math.ceil((candidateLimit - candidates.size) / (topics.length - index))
      const received = await read('bili_search', { keyword, num: quota, order: 'pubdate' },
        value => collect(value, quota, 'search', keyword))
      searchSucceeded ||= received === true
    }
    if (searchSucceeded && candidates.size < Math.min(candidateLimit, deepReadLimit)) {
      const quota = candidateLimit - candidates.size
      await read('bili_hot_videos', { pn: 1, ps: quota }, value => collect(value, quota, 'hot'))
    }

    const ranked = [...candidates.values()].sort(compareRank)
    const diverse = distinctTopics(ranked)
    const diverseKeys = new Set(diverse.map(candidate => candidate.key))
    const shortlist = [...diverse, ...ranked.filter(candidate => !diverseKeys.has(candidate.key))].slice(0, deepReadLimit)
    const completed = []
    progress(onProgress, 'reading', candidates.size, 0)
    for (const candidate of shortlist) {
      const { bvid } = candidate
      deepReadCount += 1
      progress(onProgress, 'reading', candidates.size, deepReadCount)
      const detail = await read('bili_video_info', { bvid }, value => {
        if (value.bvid !== bvid || !text(value.title, 200)) throw failure('parse-failed')
        return value
      })
      if (!detail) continue
      const caption = await read('bili_subtitle', { bvid }, value => ({ value, transcript: captionOf(value, bvid) }))
      if (!caption) continue
      readKeys.push(candidate.key)
      if (caption.transcript.length < 2) continue
      const normalizedCaption = normalize(caption.transcript)
      const match = candidate.matches.find(({ topic }) => topic.pattern.test(normalizedCaption))
      if (!match) continue
      const { quote, timestamp: time } = captionQuote(caption.value, caption.transcript, match.topic)
      const title = text(detail.title, 200)
      const description = text(detail.description, 240)
      const locator = time ? '（' + time + '）' : ''
      const evidence = ['公开字幕引用' + locator + '：「' + quote + '」']
      const inference = []
      if (quote.length < 64) {
        const comment = await read('bili_comments', { bvid, num: 5 }, value => commentQuote(value, bvid))
        if (comment) {
          evidence.push(comment)
          inference.push('这条评论是读者观点，不能用于确认视频内容或结论。')
        }
      }
      if (description) evidence.push('公开简介引用：「' + excerpt(description, 80) + '」')
      const publishedAt = timestamp(detail.pubdate) || candidate.publishedAt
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

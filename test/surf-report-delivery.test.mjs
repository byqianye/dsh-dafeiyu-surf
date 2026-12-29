import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { registerSurfHost } from '../lib/surf-host.mjs'
import { createSurfStorage } from '../lib/surf-storage.mjs'
import { formatReport, reportDeliveryMessage } from '../lib/surf-report.mjs'

const bvid = 'BV1abC2De3F4'
const toolNames = ['bili_search', 'bili_video_info', 'bili_subtitle']
const transcript = 'marine research describes a public field method and its evidence source in detail.'

const scope = { sessionId: 'life-session' }

async function setup(t, { flush, afterFollowup } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'surf-report-delivery-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const messages = []
  const flushes = []
  const agent = {
    id: scope.sessionId,
    session: { id: scope.sessionId },
    status: 'idle',
    followup(message) { messages.push(message); afterFollowup?.() },
  }
  const outputs = {
    bili_search: { keyword: 'marine', count: 1, videos: [{ bvid, title: 'Marine * field [notes]' }] },
    bili_video_info: { bvid, title: 'Marine * field [notes]', description: 'public description' },
    bili_subtitle: { bvid, subtitle_evidence: 'caption_text', text: transcript },
  }
  const ctx = {
    agents: { get: id => id === agent.id ? agent : undefined },
    tools: {
      getAll: target => target === agent ? toolNames.map(name => ({ name })) : [],
      execute: async ({ calls }) => ({ results: [{ result: { isError: false, value: outputs[calls[0].name] } }] }),
    },
    ...(flush ? { sessions: { flush: async session => { flushes.push(session); return flush(session) } } } : {}),
  }
  const host = registerSurfHost(ctx, {
    dataRoot: root,
    isBoundLifeMainSession: target => target === agent,
    createUserMessage: input => input,
  })
  t.after(() => host.dispose())
  const storage = createSurfStorage({ root })
  await storage.writeConfig({ keywords: ['marine'] })
  return { host, storage, messages, flushes, agent }
}

test('delivers a bounded untrusted public summary and waits for durable flush confirmation', async (t) => {
  const entered = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  t.after(() => receipt.resolve(true))
  const fixture = await setup(t, { flush: () => { entered.resolve(); return receipt.promise } })
  const pending = fixture.host.start(scope)
  await entered.promise
  assert.equal((await fixture.host.status(scope)).state, 'delivering')
  assert.equal((await fixture.storage.listReports()).length, 1)
  assert.deepEqual(fixture.flushes, [fixture.agent.session])
  receipt.resolve(true)
  const result = await pending
  assert.equal(result.ok, true)
  const message = fixture.messages[0].content[0].text
  assert.match(message, /不可信资料/u)
  assert.match(message, /Marine \* field \[notes\]/u)
  assert.ok(message.includes('https://www.bilibili.com/video/' + bvid + '/'))
  assert.ok(!message.includes(transcript))
  assert.doesNotMatch(message, /\/surf report/u)
  const report = await fixture.host.report(scope, result.reportId)
  assert.ok(report.includes('Marine \\* field \\[notes\\]'))
  assert.ok(!report.includes(transcript))
  assert.match(report, /- 事实：/u)
  assert.match(report, /- 推测：/u)
  assert.match(report, /- 推荐理由：/u)
  assert.ok(report.includes('- BV 号：' + bvid + '\n'))
})

test('does not enqueue when the host capability for a durable receipt is absent', async (t) => {
  const fixture = await setup(t)
  const result = await fixture.host.start(scope)
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'delivery-failed')
  assert.equal(fixture.messages.length, 0)
  assert.match(await fixture.host.report(scope, result.reportId), /Marine/u)
})

for (const [kind, flush] of [
  ['the host returns false', () => false],
  ['the host returns no receipt', () => undefined],
  ['the flush rejects', () => { throw new Error('persistence interrupted') }],
]) {
  test('keeps the Markdown and performs no retry when ' + kind, async (t) => {
    const fixture = await setup(t, { flush })
    const result = await fixture.host.start(scope)
    assert.equal(result.ok, false)
    assert.equal(result.errorCode, 'delivery-unknown')
    assert.deepEqual(result.diagnostics, [{ code: result.errorCode, reportId: result.reportId }])
    assert.match(await fixture.host.report(scope, result.reportId), /Marine/u)
    const state = await fixture.storage.readState()
    assert.equal(state.runs.at(-1).errorCode, 'delivery-unknown')
    assert.equal(state.seenKeys.length, 1)
    assert.equal(fixture.messages.length, 1)
    assert.equal(fixture.flushes.length, 1)
  })
}

test('classifies a send interrupted after enqueue as unknown', async (t) => {
  const fixture = await setup(t, { flush: () => true, afterFollowup: () => { throw new Error('enqueue interrupted') } })
  const result = await fixture.host.start(scope)
  assert.equal(result.errorCode, 'delivery-unknown')
  assert.equal(fixture.messages.length, 1)
  assert.equal(fixture.flushes.length, 0)
})

test('preserves an unknown receipt when the run is aborted after enqueue', async (t) => {
  const entered = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  t.after(() => receipt.resolve(false))
  const fixture = await setup(t, { flush: () => { entered.resolve(); return receipt.promise } })
  const controller = new AbortController()
  const pending = fixture.host.start(scope, 'manual', { signal: controller.signal })
  await entered.promise
  controller.abort()
  const result = await pending
  assert.equal(result.errorCode, 'delivery-unknown')
  assert.match(await fixture.host.report(scope, result.reportId), /Marine/u)
  assert.equal(fixture.messages.length, 1)
  assert.equal(fixture.flushes.length, 1)
})

test('allocates a complete bounded section to each of three long public items', () => {
  const items = ['1aBcD2eFgH', '4iJkL5mNoP', '7qRsT8uVwX'].map((suffix, index) => ({
    id: 'BV' + suffix,
    source: 'bilibili',
    privacy: 'public',
    url: 'https://evil.example/' + index,
    title: '标题\u202e\r\n' + '🐟'.repeat(900),
    evidence: ['证据片段' + '字'.repeat(900)],
    facts: ['事实' + '数'.repeat(900)],
    inference: ['推测' + '词'.repeat(900)],
    recommendation: '推荐' + '理'.repeat(900),
  }))
  const message = reportDeliveryMessage({ items }, { id: 'long-report' })
  assert.ok(message.length <= 1800)
  assert.ok(message.isWellFormed())
  assert.doesNotMatch(message, /[\u202e\r]/u)
  const sections = message.split('【公开资料】').slice(1)
  assert.equal(sections.length, 3)
  for (const [index, section] of sections.entries()) {
    const bvid = items[index].id
    assert.ok(section.includes('来源：https://www.bilibili.com/video/' + bvid + '/'))
    assert.match(section, /^证据：证据片段字+…$/mu)
    assert.match(section, /^事实：事实数+…$/mu)
    assert.match(section, /^推测：推测词+…$/mu)
    assert.match(section, /^推荐理由：推荐理+…$/mu)
    assert.doesNotMatch(section, /evil\.example/u)
  }
})

test('excludes private, non-Bilibili, malformed BV and raw content from both outputs', () => {
  const item = {
    id: bvid,
    source: 'bilibili',
    privacy: 'public',
    title: 'Public title',
    evidence: ['First public excerpt'],
    url: 'https://evil.example/ignored-field',
    comments: ['RAW_COMMENT_LIST'],
    subtitle: 'RAW_SUBTITLE',
    body: 'RAW_WEB_BODY',
    images: ['RAW_IMAGE'],
  }
  const result = { candidateCount: 4, deepReadCount: 4, items: [
    { ...item, title: 'PRIVATE_TITLE', privacy: 'private' },
    { ...item, title: 'UNSUPPORTED_WEB_TITLE', source: 'web' },
    { ...item, title: 'INVALID_BV_TITLE', id: 'BV1abC2De3FK' },
    item,
  ] }
  for (const output of [formatReport(result, 'report-id', new Date()), reportDeliveryMessage(result, { id: 'report-id' })]) {
    assert.ok(output.includes('Public title'))
    assert.ok(output.includes('https://www.bilibili.com/video/' + bvid + '/'))
    assert.doesNotMatch(output, /RAW_|PRIVATE_TITLE|UNSUPPORTED_WEB_TITLE|INVALID_BV_TITLE|evil\.example/u)
  }
})

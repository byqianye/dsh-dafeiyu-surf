import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { registerSurfHost } from '../lib/surf-host.mjs'

async function withHost({ toolNames = [], agentId = 'life-session', isBoundLifeMainSession } = {}, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'surf-host-test-'))
  const calls = []
  const agent = { id: agentId, status: 'idle' }
  const ctx = {
    agents: { get: (id) => id === agent.id ? agent : undefined },
    tools: {
      getAll: (target) => target === agent ? toolNames.map((name) => ({ name })) : [],
      async execute(input) {
        calls.push(input)
        return { results: [{ result: { isError: false, value: { ok: true } } }] }
      },
    },
  }
  const host = registerSurfHost(ctx, {
    dataRoot: root,
    ...(isBoundLifeMainSession ? { isBoundLifeMainSession } : {}),
  })
  try {
    await run({ host, calls, root, agent })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('does not infer Life or main-Session identity from globally visible Life tools', async () => {
  await withHost({ toolNames: [
    'bili_status',
    'bili_search',
    'bili_video_info',
    'bili_subtitle',
    'bili_growth_recall',
  ] }, async ({ host, calls }) => {
    const result = await host.start({ sessionId: 'life-session' })
    assert.equal(result.ok, false)
    assert.equal(result.errorCode, 'life-session-identity-unverifiable')
    assert.equal(calls.length, 0)

    const status = await host.status({ sessionId: 'life-session' })
    assert.equal(status.errorCode, 'life-session-identity-unverifiable')
    assert.equal(status.scheduleAvailable, false)
  })
})

test('never treats Life memory or growth tools as public-interest data', async () => {
  await withHost({ toolNames: [
    'bili_search',
    'bili_video_info',
    'bili_subtitle',
    'bili_growth_recall',
  ], isBoundLifeMainSession: () => true }, async ({ host, calls }) => {
    const config = await host.config({ sessionId: 'life-session' })
    assert.deepEqual(config.interestContext, [])
    assert.equal(config.scheduleAvailable, false)
    assert.equal(calls.length, 0)
  })
})

test('reports a missing Life tool separately from an unverifiable binding', async () => {
  await withHost({ toolNames: ['bili_status'] }, async ({ host }) => {
    const status = await host.status({ sessionId: 'life-session' })
    assert.equal(status.errorCode, 'life-missing')
  })
})

test('keeps local keywords editable while rejecting unapproved Schedule config writes', async () => {
  await withHost({ toolNames: [] }, async ({ host }) => {
    const edit = await host.updateConfig({ sessionId: 'other-session' }, { keywords: ['科学'], limits: { kept: 2 } })
    assert.equal(edit.ok, true)

    const unauthorizedSchedule = await host.updateConfig({ sessionId: 'other-session' }, {
      scheduleEnabled: true,
      scheduleTime: '09:00',
      timezone: 'Asia/Shanghai',
    })
    assert.equal(unauthorizedSchedule.ok, false)

    const config = await host.config({ sessionId: 'other-session' })
    assert.deepEqual(config.keywords, ['科学'])
    assert.equal(config.scheduleEnabled, false)
  })
})

test('requires public current-session identity for manual or scheduled starts', async () => {
  await withHost({ toolNames: [
    'bili_search',
    'bili_video_info',
    'bili_subtitle',
  ] }, async ({ host }) => {
    assert.equal((await host.start({ sessionId: 'life-session' })).errorCode, 'life-session-identity-unverifiable')
    assert.equal((await host.start({ sessionId: 'other-session' })).errorCode, 'main-session-invalid')
    assert.equal((await host.schedule({ sessionId: 'life-session' }, {
      enabled: true,
      time: '09:00',
      timezone: 'Asia/Shanghai',
    })).errorCode, 'life-session-identity-unverifiable')
  })
})

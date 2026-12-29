import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { registerSurfHost } from '../lib/surf-host.mjs'
import { createSurfStorage } from '../lib/surf-storage.mjs'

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

test('fails closed when report access has no verified current Life Agent', async (t) => {
  const toolNames = ['bili_search', 'bili_video_info', 'bili_subtitle']
  const scope = { sessionId: 'life-session' }
  const cases = [
    ['missing Session', undefined, () => true, 'main-session-invalid'],
    ['unknown Session', { sessionId: 'unknown-session' }, () => true, 'main-session-invalid'],
    ['no verifier despite matching state and tools', scope, undefined, 'life-session-identity-unverifiable'],
    ['negative proof', scope, () => false, 'life-session-identity-unverifiable'],
    ['verifier exception', scope, () => { throw new Error('internal verifier details') }, 'life-session-identity-unverifiable'],
  ]
  for (const [name, callerScope, isBoundLifeMainSession, code] of cases) {
    await t.test(name, async () => {
      await withHost({ toolNames, isBoundLifeMainSession }, async ({ host, calls, root }) => {
        const storage = createSurfStorage({ root })
        await storage.updateState((state) => ({ ...state, mainSessionId: scope.sessionId }))
        const { id } = await storage.saveReport({
          runId: 'daily-report', createdAt: new Date().toISOString(), markdown: '# Stub report',
        })
        const denied = { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] }
        const results = await Promise.all([host.history(callerScope), host.report(callerScope, id)])
        assert.deepEqual(results, [denied, denied])
        assert.equal(calls.length, 0)
      })
    })
  }
})

test('requires the stored main Session to match before returning reports to the verified Life Agent', async () => {
  let verifiedAgent
  await withHost({ isBoundLifeMainSession: (agent) => agent === verifiedAgent }, async ({ host, calls, root, agent }) => {
    verifiedAgent = agent
    const scope = { sessionId: agent.id }
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({ ...state, mainSessionId: 'previous-session' }))
    const markdown = '# Stub report'
    const metadata = await storage.saveReport({
      runId: 'daily-report', createdAt: new Date().toISOString(), markdown,
    })
    const code = 'main-session-invalid'
    const denied = { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] }
    const results = await Promise.all([host.history(scope), host.report(scope, metadata.id)])
    assert.deepEqual(results, [denied, denied])

    await storage.updateState((state) => ({ ...state, mainSessionId: agent.id }))
    assert.deepEqual(await host.history(scope), [metadata])
    assert.equal(await host.report(scope, metadata.id), markdown)
    assert.equal((await host.report(scope, 'absent-report')).errorCode, 'report-not-found')
    assert.equal(calls.length, 0)
  })
})

test('keeps reports without a stored Session binding out of history and report reads', async () => {
  await withHost({ isBoundLifeMainSession: () => true }, async ({ host, root, agent }) => {
    const scope = { sessionId: agent.id }
    const storage = createSurfStorage({ root })
    assert.deepEqual(await host.history(scope), [])

    const { id } = await storage.saveReport({
      runId: 'unbound-report', createdAt: new Date().toISOString(), markdown: '# Stub report',
    })
    const results = await Promise.all([host.history(scope), host.report(scope, id)])
    assert.deepEqual(results, [[], {
      ok: false, status: 'failed', errorCode: 'report-not-found', diagnostics: [{ code: 'report-not-found' }],
    }])
  })
})

test('returns a bounded failure when the report Session binding cannot be read', async () => {
  await withHost({ isBoundLifeMainSession: () => true }, async ({ host, root, agent }) => {
    const scope = { sessionId: agent.id }
    await writeFile(path.join(root, 'state.json'), 'invalid fixture state')

    const results = await Promise.all([host.history(scope), host.report(scope, 'daily-report')])
    const code = 'storage-failure'
    const denied = { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] }
    assert.deepEqual(results, [denied, denied])
  })
})

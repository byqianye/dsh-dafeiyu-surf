import assert from 'node:assert/strict'
import fs, { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { registerSurfHost } from '../lib/surf-host.mjs'
import { createSurfStorage } from '../lib/surf-storage.mjs'

async function withHost({ toolNames = [], agentId = 'life-session', isBoundLifeMainSession, agentLookup } = {}, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'surf-host-test-'))
  const calls = []
  const agent = { id: agentId, status: 'idle' }
  const ctx = {
    agents: {
      get: (id) => typeof agentLookup === 'function'
        ? agentLookup(id, agent)
        : id === agent.id ? agent : undefined,
    },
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

test('rejects enabling remote visual sampling even when watch tools are exposed', async () => {
  await withHost({ toolNames: [
    'bili_search', 'bili_video_info', 'bili_subtitle', 'bili_preview_vision', 'bili_watch_video',
  ], isBoundLifeMainSession: () => true }, async ({ host, calls, root, agent }) => {
    const scope = { sessionId: agent.id }
    const storage = createSurfStorage({ root })
    assert.equal((await host.updateConfig(scope, { remoteVisionEnabled: true })).errorCode, 'remote-vision-unavailable')
    assert.equal((await storage.readConfig()).remoteVisionEnabled, false)
    const diagnosis = await host.diagnose(scope)
    assert.equal(diagnosis.ok, true)
    assert.equal(diagnosis.remoteVisionAvailable, false)
    assert.deepEqual(calls, [])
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

test('hides run summaries from unverified, disposed, and different-owner Sessions', async () => {
  const toolNames = ['bili_search', 'bili_video_info', 'bili_subtitle']
  await withHost({ toolNames, isBoundLifeMainSession: () => true }, async ({ host, root, agent }) => {
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({
      ...state,
      mainSessionId: agent.id,
      runs: [{
        runId: 'visible-run', trigger: 'manual', state: 'done', candidateCount: 4,
        deepReadCount: 2, keptCount: 1, startedAt: new Date().toISOString(),
        deadlineAt: new Date().toISOString(), endedAt: new Date().toISOString(), errorCode: null,
      }],
    }))
    const visible = await host.status({ sessionId: agent.id })
    assert.equal(visible.lastRun.runId, undefined)
    assert.equal(visible.lastRun.state, 'done')

    const denied = await host.status({ sessionId: 'other-session' })
    assert.deepEqual(denied, {
      state: 'unavailable', lastRun: null, nextScheduleAt: null, scheduleAvailable: false,
      errorCode: 'main-session-invalid',
    })

    agent.status = 'disposed'
    const disposed = await host.status({ sessionId: agent.id })
    assert.deepEqual(disposed, {
      state: 'unavailable', lastRun: null, nextScheduleAt: null, scheduleAvailable: false,
      errorCode: 'main-session-invalid',
    })
  })

  await withHost({ toolNames, isBoundLifeMainSession: () => false }, async ({ host, root, agent }) => {
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({
      ...state,
      mainSessionId: agent.id,
      runs: [{
        runId: 'secret-run', trigger: 'manual', state: 'reading', candidateCount: 1,
        deepReadCount: 0, keptCount: 0, startedAt: new Date().toISOString(),
        deadlineAt: new Date().toISOString(), endedAt: null, errorCode: null,
      }],
    }))
    const denied = await host.status({ sessionId: agent.id })
    assert.deepEqual(denied, {
      state: 'unavailable', lastRun: null, nextScheduleAt: null, scheduleAvailable: false,
      errorCode: 'life-session-identity-unverifiable',
    })
  })

  await withHost({ toolNames, isBoundLifeMainSession: () => true }, async ({ host, root, agent }) => {
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({
      ...state,
      mainSessionId: 'different-owner',
      runs: [{
        runId: 'other-run', trigger: 'manual', state: 'done', candidateCount: 1,
        deepReadCount: 0, keptCount: 0, startedAt: new Date().toISOString(),
        deadlineAt: new Date().toISOString(), endedAt: new Date().toISOString(), errorCode: null,
      }],
    }))
    const denied = await host.status({ sessionId: agent.id })
    assert.deepEqual(denied, {
      state: 'unavailable', lastRun: null, nextScheduleAt: null, scheduleAvailable: false,
      errorCode: 'main-session-invalid',
    })
  })
})

test('rechecks the exact Life proof after report I/O before returning report data', async () => {
  let proofCalls = 0
  await withHost({ isBoundLifeMainSession: () => ++proofCalls === 1 }, async ({ host, root, agent }) => {
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({ ...state, mainSessionId: agent.id }))
    const metadata = await storage.saveReport({
      runId: 'race-report', createdAt: new Date().toISOString(), markdown: '# Secret report',
    })
    const code = 'life-session-identity-unverifiable'
    const denied = { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] }
    assert.deepEqual(await host.history({ sessionId: agent.id }), denied)
  })

  proofCalls = 0
  await withHost({ isBoundLifeMainSession: () => ++proofCalls === 1 }, async ({ host, root, agent }) => {
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({ ...state, mainSessionId: agent.id }))
    const metadata = await storage.saveReport({
      runId: 'race-report', createdAt: new Date().toISOString(), markdown: '# Secret report',
    })
    const code = 'life-session-identity-unverifiable'
    const denied = { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] }
    assert.deepEqual(await host.report({ sessionId: agent.id }, metadata.id), denied)
  })
})

test('rejects report data if Life proof is revoked during the final state read', async (t) => {
  for (const method of ['history', 'report']) {
    await t.test(method, async (subtest) => {
      let bound = true
      await withHost({ isBoundLifeMainSession: () => bound }, async ({ host, root, agent }) => {
        const storage = createSurfStorage({ root })
        await storage.updateState((state) => ({ ...state, mainSessionId: agent.id }))
        const { id } = await storage.saveReport({
          runId: 'state-read-report', createdAt: new Date().toISOString(), markdown: '# Fixture report',
        })
        const reportPath = path.join(root, 'reports', id + '.md')
        const statePath = path.join(root, 'state.json')
        let reportRead = false
        const readFile = fs.readFile
        const mockedRead = subtest.mock.method(fs, 'readFile', async (file, ...args) => {
          const value = await readFile(file, ...args)
          if (file === reportPath) reportRead = true
          if (file === statePath && reportRead) bound = false
          return value
        })
        syncBuiltinESMExports()
        try {
          const result = await host[method]({ sessionId: agent.id }, id)
          assert.equal(bound, false)
          const code = 'life-session-identity-unverifiable'
          assert.deepEqual(result, { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] })
        } finally {
          mockedRead.mock.restore()
          syncBuiltinESMExports()
        }
      })
    })
  }
})

test('rejects report data when the current Session resolves to a different Agent object', async () => {
  let currentAgent
  let proofCalls = 0
  await withHost({
    agentLookup: (id, original) => id === original.id ? currentAgent ?? original : undefined,
    isBoundLifeMainSession: (agent) => {
      proofCalls += 1
      if (proofCalls === 1) currentAgent = { id: agent.id, status: 'idle' }
      return true
    },
  }, async ({ host, root, agent }) => {
    const storage = createSurfStorage({ root })
    await storage.updateState((state) => ({ ...state, mainSessionId: agent.id }))
    const metadata = await storage.saveReport({
      runId: 'agent-swap-report', createdAt: new Date().toISOString(), markdown: '# Secret report',
    })
    const code = 'main-session-invalid'
    const denied = { ok: false, status: 'failed', errorCode: code, diagnostics: [{ code }] }
    assert.deepEqual(await host.report({ sessionId: agent.id }, metadata.id), denied)
  })
})

test('turns diagnose storage read errors into a stable storage failure result', async () => {
  await withHost({ isBoundLifeMainSession: () => true }, async ({ host, root }) => {
    await writeFile(path.join(root, 'state.json'), 'invalid fixture state')
    const diagnosis = await host.diagnose({ sessionId: 'life-session' })
    assert.equal(diagnosis.ok, false)
    assert.deepEqual(diagnosis.checks.find((check) => check.code === 'storage-failure'), {
      code: 'storage-failure', ok: false,
    })
  })
})

const lifeScope = { sessionId: 'life-session' }

async function withLifecycleHost(t, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'surf-lifecycle-test-'))
  const storage = createSurfStorage({ root })
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const toolCalls = []
  const deliveries = []
  const hosts = []
  let verified = true
  let onMessage = () => {}
  const agent = { id: lifeScope.sessionId, session: { id: lifeScope.sessionId }, followup: (message) => deliveries.push(message) }
  const ctx = {
    agents: { get: (id) => id === agent.id ? agent : undefined },
    sessions: { flush: async (session) => session === agent.session },
    tools: {
      getAll: () => ['bili_search', 'bili_video_info', 'bili_subtitle', 'web_search', 'web_fetch']
        .map((name) => ({ name })),
      async execute({ calls: [call], signal }) {
        toolCalls.push(call.name)
        entered.resolve(signal)
        await release.promise
        return { results: [{ result: { isError: false, value: { keyword: 'marine', count: 0, videos: [] } } }] }
      },
    },
  }
  const createHost = () => {
    const host = registerSurfHost(ctx, {
      dataRoot: root,
      isBoundLifeMainSession: (current) => verified && current === agent,
      createUserMessage(input) {
        onMessage()
        return input
      },
    })
    hosts.push(host)
    return host
  }
  const host = createHost()
  const starts = []
  function start(target = host) {
    const result = target.start(lifeScope)
    starts.push(result)
    return result
  }
  t.after(async () => {
    release.resolve()
    await Promise.allSettled(starts)
    for (const entry of hosts) entry.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await storage.writeConfig({ keywords: ['marine'], limits: { candidates: 1, minutes: 1 } })
  await run({ host, createHost, storage, entered, release, start, toolCalls, deliveries,
    onMessage: (fn) => { onMessage = fn }, revoke: () => { verified = false } })
}

test('attributes a manually requested report follow-up to Surf', async (t) => {
  await withLifecycleHost(t, async ({ start, release, deliveries }) => {
    release.resolve()
    const result = await start()
    assert.equal(result.ok, true)
    assert.equal(deliveries.length, 1)
    assert.deepEqual(deliveries[0].source, { kind: 'dsh-dafeiyu-surf' })
  })
})

test('diagnoses the blocked web routes without calling visible web tools during a verified run', async (t) => {
  await withLifecycleHost(t, async ({ host, release, start, toolCalls }) => {
    const diagnosis = await host.diagnose(lifeScope)
    assert.equal(diagnosis.ok, true)
    assert.deepEqual(diagnosis.checks.filter(({ code }) => code.startsWith('web-')), [
      { code: 'web-search-query-boundary-unverifiable', ok: false, required: false },
      { code: 'web-fetch-public-boundary-unverifiable', ok: false, required: false },
    ])
    assert.deepEqual(toolCalls, [])

    release.resolve()
    assert.equal((await start()).ok, true)
    assert.deepEqual(toolCalls, ['bili_search'])
  })
})

test('pauses the active run and lets an explicit manual start resume after it drains', async (t) => {
  await withLifecycleHost(t, async ({ host, storage, entered, release, start, deliveries }) => {
    const active = start()
    const signal = await entered.promise
    assert.equal((await host.pause(lifeScope)).status, 'paused')
    assert.equal(signal.aborted, true)
    assert.equal((await active).status, 'paused')
    assert.equal((await storage.readState()).runs[0].state, 'paused')
    assert.equal((await start()).status, 'skipped')
    assert.deepEqual(deliveries, [])

    release.resolve()
    await setImmediate()
    assert.equal((await start()).ok, true)
    assert.equal((await storage.readState()).paused, false)
    assert.equal(deliveries.length, 1)
  })
})

test('records an overlap without starting another read or replacing the active run status', async (t) => {
  await withLifecycleHost(t, async ({ host, storage, entered, release, start, toolCalls }) => {
    const active = start()
    await entered.promise
    assert.equal((await start()).status, 'skipped')
    assert.deepEqual(toolCalls, ['bili_search'])
    const state = await storage.readState()
    assert.equal(state.runs.at(-1).state, 'skipped')
    assert.equal(state.runs.at(-1).errorCode, 'overlap')
    assert.equal((await host.status(lifeScope)).state, 'discovering')
    release.resolve()
    assert.equal((await active).ok, true)
    assert.equal((await host.status(lifeScope)).state, 'done')
  })
})

test('the deadline settles promptly and keeps the read slot until an uncooperative read drains', async (t) => {
  await withLifecycleHost(t, async ({ host, storage, entered, release, start, toolCalls, deliveries }) => {
    let expire
    const realSetTimeout = globalThis.setTimeout
    t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
      if (ms > 30_000) expire = callback
      return realSetTimeout(callback, ms, ...args)
    })
    const active = start()
    const signal = await entered.promise
    expire()
    assert.equal(signal.aborted, true)
    const pending = Symbol('pending')
    const outcome = await Promise.race([active, setImmediate(pending)])
    if (outcome === pending) {
      // Terminal file writes are asynchronous even when cancellation is immediate.
      const { setTimeout: delay } = await import('node:timers/promises')
      assert.equal((await Promise.race([active, delay(1_000, {})])).errorCode, 'timeout')
    } else {
      assert.equal(outcome.errorCode, 'timeout')
    }
    assert.equal((await storage.readState()).runs[0].errorCode, 'timeout')
    assert.equal((await host.status(lifeScope)).state, 'failed')
    assert.equal((await start()).status, 'skipped')
    assert.deepEqual(toolCalls, ['bili_search'])
    assert.deepEqual(await storage.listReports(), [])
    assert.deepEqual(deliveries, [])

    release.resolve()
    await setImmediate()
    assert.equal((await start()).ok, true)
    assert.equal(deliveries.length, 1)
  })
})

test('disposal interrupts the run and a replacement host waits for the old read to drain', async (t) => {
  await withLifecycleHost(t, async ({ host, createHost, storage, entered, release, start, deliveries, toolCalls }) => {
    const active = start()
    const signal = await entered.promise
    host.dispose()
    assert.equal(signal.aborted, true)
    assert.equal((await active).errorCode, 'interrupted')
    assert.equal((await start()).errorCode, 'capability-missing')

    const replacement = createHost()
    assert.equal((await start(replacement)).status, 'skipped')
    assert.deepEqual(toolCalls, ['bili_search'])
    assert.deepEqual(await storage.listReports(), [])
    assert.deepEqual(deliveries, [])
    release.resolve()
    await setImmediate()
    assert.equal((await start(replacement)).ok, true)
    assert.equal(deliveries.length, 1)
  })
})

test('reconciles orphaned nonterminal records on restart without replaying any delivery', async (t) => {
  await withLifecycleHost(t, async ({ host, storage, toolCalls, deliveries }) => {
    const now = new Date()
    const startedAt = now.toISOString()
    const deadlineAt = new Date(now.getTime() + 60_000).toISOString()
    const phases = ['preparing', 'discovering', 'reading', 'composing', 'delivering']
    await storage.updateState((state) => ({
      ...state, mainSessionId: lifeScope.sessionId,
      runs: phases.map((phase) => ({ runId: phase, trigger: 'manual', state: phase, startedAt, deadlineAt })),
    }))
    assert.equal((await host.status(lifeScope)).state, 'failed')
    const { runs } = await storage.readState()
    assert.ok(runs.every((run) => run.state === 'failed' && run.endedAt))
    assert.deepEqual(runs.map((run) => run.errorCode), [...phases.slice(0, -1).map(() => 'interrupted'), 'delivery-unknown'])
    assert.deepEqual(toolCalls, [])
    assert.deepEqual(deliveries, [])
  })
})

test('revalidates the current Life proof immediately before handing a report to the Agent', async (t) => {
  await withLifecycleHost(t, async ({ start, release, onMessage, revoke, deliveries, storage }) => {
    release.resolve()
    onMessage(revoke)
    assert.equal((await start()).errorCode, 'life-session-identity-unverifiable')
    assert.deepEqual(deliveries, [])
    assert.equal((await storage.readState()).mainSessionId, lifeScope.sessionId)
  })
})

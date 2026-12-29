import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'
import { registerSurfHost } from '../lib/surf-host.mjs'
import { createSurfStorage } from '../lib/surf-storage.mjs'

const scope = Object.freeze({ sessionId: 'fixture-session' })
const noProof = 'life-session-identity-unverifiable'
const visibleTools = [
  'bili_search', 'bili_video_info', 'bili_subtitle', 'bili_status', 'bili_growth_recall',
].map((name) => ({ name }))

test('the Surf entry point rejects a start with visible tools and a locally configured topic', { timeout: 3000 }, async (t) => {
  const dshHome = await mkdtemp(path.join(os.tmpdir(), 'surf-life-contract-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storage = createSurfStorage({ root: path.join(dshHome, 'dsh-go', 'plugins', 'dsh-dafeiyu-surf', 'data') })
  await storage.writeConfig({ keywords: ['marine'] })
  await storage.updateState((state) => ({ ...state, mainSessionId: scope.sessionId }))
  const agent = { id: scope.sessionId }
  const calls = []
  const cleanup = []
  const settled = Promise.withResolvers()
  let refreshes = 0
  let panel
  let command
  const ctx = {
    config: { dshHome },
    agents: { get: (id) => id === agent.id ? agent : undefined },
    tools: { getAll: () => visibleTools, execute: async (input) => calls.push(input) },
    dshGo: {
      on(_id, handler) { command = handler },
      panel(_id, definition) { panel = definition },
      refresh() { if (++refreshes === 2) settled.resolve() },
    },
    inject(_services, callback) { callback(ctx) },
    effect(register) { cleanup.push(register()) },
  }
  t.after(() => cleanup.reverse().forEach((dispose) => dispose()))
  apply(ctx)

  await command(scope, { surface: 'composer.commands', value: { args: 'run' } })
  // The immediate refresh acknowledges dispatch. The second follows the start result.
  await settled.promise
  let snapshot
  await panel.data(scope, (value) => { snapshot = value })
  assert.deepEqual(snapshot.keywords, ['marine'])
  assert.equal(snapshot.scheduleReadOnly, true)
  assert.deepEqual(snapshot.reports, [])
  assert.deepEqual((await storage.readState()).runs, [])
  assert.deepEqual(calls, [])
})

test('Surf discards an in-flight read when its stubbed Life authorization stops accepting the Agent', async (t) => {
  const cases = [
    ['owner revokes consent', (fixture) => { fixture.consent = false }, noProof],
    ['authorization expires', (fixture) => { fixture.now = fixture.expiresAt }, noProof],
    ['owner rebinds to another Session', (fixture) => { fixture.bound = { id: 'other-session' } }, noProof],
    ['host replaces the Agent at the same Session ID', (fixture) => { fixture.live = { id: scope.sessionId } }, 'main-session-invalid'],
    ['Life switches accounts', (fixture) => { fixture.account = 'other-account' }, noProof],
  ]
  for (const [name, invalidate, code] of cases) {
    await t.test(name, async (sub) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'surf-life-contract-'))
      const storage = createSurfStorage({ root })
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      const reads = []
      const deliveries = []
      const agent = { id: scope.sessionId, followup: (message) => deliveries.push(message) }
      const fixture = { live: agent, bound: agent, consent: true, now: 1, expiresAt: 2, account: 'fixture-account' }
      const host = registerSurfHost({
        agents: { get: (id) => id === agent.id ? fixture.live : undefined },
        tools: {
          getAll: () => visibleTools,
          async execute({ agent: target, calls: [call] }) {
            reads.push({ target, name: call.name })
            entered.resolve()
            await release.promise
            return { results: [{ result: { isError: false, value: { keyword: 'marine', count: 0, videos: [] } } }] }
          },
        },
      }, {
        dataRoot: root,
        isBoundLifeMainSession: (target) => target === fixture.bound && fixture.consent
          && fixture.now < fixture.expiresAt && fixture.account === 'fixture-account',
        createUserMessage: (input) => input,
      })
      let pending
      sub.after(async () => {
        release.resolve()
        host.dispose()
        await pending
        await rm(root, { recursive: true, force: true })
      })
      await storage.writeConfig({ keywords: ['marine'], limits: { candidates: 1 } })
      pending = host.start(scope)
      await Promise.race([
        entered.promise,
        pending.then((result) => assert.fail('Expected the stub to enter a read, got ' + result.errorCode)),
      ])

      invalidate(fixture)
      release.resolve()
      assert.equal((await pending).errorCode, code)
      assert.deepEqual(reads, [{ target: agent, name: 'bili_search' }])
      assert.deepEqual(await storage.listReports(), [])
      assert.deepEqual(deliveries, [])
      assert.equal((await storage.readState()).runs.at(-1).state, 'failed')
    })
  }
})

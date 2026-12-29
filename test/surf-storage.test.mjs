import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDedupeKey, createSurfStorage } from '../lib/surf-storage.mjs'

async function withStorage(run, now = () => new Date()) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'surf-storage-test-'))
  const storage = createSurfStorage({ root, now })

  try {
    await run(storage, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('uses the v4 defaults and persists only accepted configuration fields', async () => {
  await withStorage(async (storage) => {
    assert.deepEqual(await storage.readConfig(), {
      keywords: [],
      scheduleEnabled: false,
      scheduleTime: '09:00',
      timezone: 'Asia/Shanghai',
      limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
      remoteVisionEnabled: false,
      retention: { reportsDays: 30, errorsDays: 7, runsDays: 30, dedupeDays: 90 },
    })

    const saved = await storage.writeConfig({
      keywords: ['  科学  ', '科学', '城市', 'x'.repeat(100)],
      scheduleEnabled: true,
      scheduleTime: '20:45',
      timezone: 'invalid/zone',
      limits: { candidates: 50, deepReads: 3, kept: 2, minutes: 20 },
      remoteVisionEnabled: true,
      retention: { reportsDays: 500, errorsDays: 1, runsDays: 30, dedupeDays: 90 },
      secret: 'must not persist',
    })

    assert.deepEqual(saved, {
      keywords: ['科学', '城市'],
      scheduleEnabled: true,
      scheduleTime: '20:45',
      timezone: 'Asia/Shanghai',
      limits: { candidates: 10, deepReads: 3, kept: 2, minutes: 15 },
      remoteVisionEnabled: true,
      retention: { reportsDays: 30, errorsDays: 1, runsDays: 30, dedupeDays: 90 },
    })
    assert.deepEqual(await storage.readConfig(), saved)
  })
})

test('normalizes and persists only allowlisted Session state fields', async () => {
  await withStorage(async (storage, root) => {
    const run = {
      runId: 'run-2029-04-03',
      trigger: 'manual',
      state: 'done',
      startedAt: '2029-04-03T09:00:00.000Z',
      endedAt: '2029-04-03T09:02:00.000Z',
      deadlineAt: '2029-04-03T09:15:00.000Z',
      candidateCount: 10,
      deepReadCount: 3,
      keptCount: 3,
      errorCode: null,
      prompt: 'must not persist',
    }
    const saved = await storage.writeState({
      paused: true,
      mainSessionId: 'session-abc',
      scheduleId: 'schedule-abc',
      runs: [run, { ...run, runId: '../outside' }],
      seenKeys: [
        { key: createDedupeKey('BV1example'), at: '2029-04-03T09:02:00.000Z' },
        { key: '../private', at: '2029-04-03T09:02:00.000Z' },
      ],
      privateBody: 'must not persist',
    })

    assert.equal(saved.paused, true)
    assert.equal(saved.mainSessionId, 'session-abc')
    assert.equal(saved.scheduleId, 'schedule-abc')
    assert.deepEqual(saved.runs, [{
      runId: 'run-2029-04-03',
      trigger: 'manual',
      state: 'done',
      startedAt: '2029-04-03T09:00:00.000Z',
      endedAt: '2029-04-03T09:02:00.000Z',
      deadlineAt: '2029-04-03T09:15:00.000Z',
      candidateCount: 10,
      deepReadCount: 3,
      keptCount: 3,
      errorCode: null,
    }])
    assert.equal(saved.seenKeys.length, 1)

    const rawState = await readFile(path.join(root, 'state.json'), 'utf8')
    assert.doesNotMatch(rawState, /must not persist|privateBody/)
    assert.deepEqual(await storage.readState(), saved)
  })
})

test('hashes canonical identifiers without preserving source URLs', () => {
  assert.equal(
    createDedupeKey('https://example.com/video?id=1#frame'),
    createDedupeKey('https://EXAMPLE.com/video?id=1#other'),
  )
  assert.match(createDedupeKey('BV1example'), /^[a-f0-9]{64}$/)
  assert.equal(createDedupeKey('bilibili:BV1example'), createDedupeKey('https://www.bilibili.com/video/BV1example/?spm=1'))
  assert.notEqual(createDedupeKey('BV1example'), createDedupeKey('BV1Example'))
  assert.notEqual(createDedupeKey('BV1example'), createDedupeKey('https://example.com/video/BV1example/'))
  assert.throws(() => createDedupeKey('   '), (error) => error.code === 'invalid-dedupe-value')
})

test('serializes read-modify-write updates so concurrent operations do not lose state', async () => {
  await withStorage(async (storage) => {
    await Promise.all([
      storage.updateState((state) => ({ ...state, mainSessionId: 'life-session' })),
      storage.updateState((state) => ({ ...state, scheduleId: 'daily-surf' })),
    ])
    const state = await storage.readState()
    assert.equal(state.mainSessionId, 'life-session')
    assert.equal(state.scheduleId, 'daily-surf')
  })
})

test('writes configuration and state by atomic replacement without temp-file residue', async () => {
  await withStorage(async (storage, root) => {
    await storage.writeConfig({ keywords: ['机器学习'] })
    await storage.writeState({ paused: false, runs: [] })

    const files = await readdir(root)
    assert.ok(files.includes('config.json'))
    assert.ok(files.includes('state.json'))
    assert.equal(files.some((name) => name.endsWith('.tmp')), false)
    assert.deepEqual(await storage.readConfig().then((config) => config.keywords), ['机器学习'])
  })
})

test('saves one bounded Markdown report per run and is idempotent for retries', async () => {
  await withStorage(async (storage) => {
    const input = {
      runId: 'run-2029-04-03',
      createdAt: '2029-04-03T09:02:00.000Z',
      markdown: '# 冲浪日报\n\n有公开证据。',
    }

    const first = await storage.saveReport(input)
    const retry = await storage.saveReport(input)
    assert.deepEqual(retry, first)
    assert.equal(await storage.readReport(input.runId), input.markdown)
    assert.deepEqual(await storage.listReports(), [{
      id: input.runId,
      runId: input.runId,
      createdAt: input.createdAt,
    }])
    await assert.rejects(
      storage.saveReport({ ...input, markdown: '# 与重试内容不同' }),
      (error) => error.code === 'report-conflict',
    )
  })
})

test('rejects path traversal and oversized reports', async () => {
  await withStorage(async (storage) => {
    const validDate = '2029-04-03T09:02:00.000Z'
    await assert.rejects(
      storage.saveReport({ runId: '../state', createdAt: validDate, markdown: '# test' }),
      (error) => error.code === 'invalid-run-id',
    )
    await assert.rejects(storage.readReport('../state'), (error) => error.code === 'invalid-run-id')
    await assert.rejects(
      storage.saveReport({ runId: 'valid-run', createdAt: validDate, markdown: 'x'.repeat(70 * 1024) }),
      (error) => error.code === 'report-too-large',
    )
  })
})

test('removes reports after 30 days and returns newest reports first', async () => {
  const current = new Date('2029-04-03T09:02:00.000Z')
  await withStorage(async (storage, root) => {
    await storage.saveReport({
      runId: 'recent-run',
      createdAt: new Date(current.getTime() - 29 * 86400000).toISOString(),
      markdown: '# recent',
    })
    const expiredPath = path.join(root, 'reports', 'expired-run.md')
    await writeFile(expiredPath, [
      '<!-- surf-report',
      'runId: expired-run',
      'createdAt: ' + new Date(current.getTime() - 31 * 86400000).toISOString(),
      '-->',
      '',
      '# expired',
    ].join('\n'))

    const reports = await storage.listReports()
    assert.deepEqual(reports.map((report) => report.id), ['recent-run'])
    await assert.rejects(readFile(expiredPath), (error) => error.code === 'ENOENT')
  }, () => current)
})

test('rejects listing and reading through a linked reports directory', async () => {
  const current = new Date('2029-04-03T09:02:00.000Z')
  await withStorage(async (_, fixtureRoot) => {
    const root = path.join(fixtureRoot, 'plugin-data')
    const outsideRoot = path.join(fixtureRoot, 'outside')
    const outsideStorage = createSurfStorage({ root: outsideRoot, now: () => current })
    const report = { runId: 'outside-run', createdAt: current, markdown: '# Fixture report' }
    await outsideStorage.saveReport(report)
    assert.equal(await outsideStorage.readReport(report.runId), report.markdown)

    const reportsRoot = path.join(root, 'reports')
    await mkdir(root)
    await symlink(path.join(outsideRoot, 'reports'), reportsRoot, 'junction')
    try {
      const storage = createSurfStorage({ root, now: () => current })
      await assert.rejects(storage.listReports(), { code: 'storage-unsafe-directory' })
      await assert.rejects(storage.readReport(report.runId), { code: 'storage-unsafe-directory' })
    } finally {
      await unlink(reportsRoot)
    }
  })
})
test('keeps error records for seven days and never persists caller-supplied detail', async () => {
  const current = new Date('2029-04-03T09:02:00.000Z')
  const now = () => current
  const root = await mkdtemp(path.join(os.tmpdir(), 'surf-storage-test-'))
  const storage = createSurfStorage({ root, now })
  try {
    await storage.appendError({
      code: 'rate-limited',
      message: 'SESSDATA=private cookie and DM body',
      at: new Date(current.getTime() - 8 * 86400000).toISOString(),
    })
    await storage.appendError({
      code: 'timeout',
      message: 'private subtitle or path must not be persisted',
      at: new Date(current.getTime() - 86400000).toISOString(),
    })

    const errors = await storage.readErrors()
    assert.equal(errors.length, 1)
    assert.equal(errors[0].code, 'timeout')
    assert.doesNotMatch(JSON.stringify(errors), /SESSDATA|DM body|private subtitle/)
    const raw = await readFile(path.join(root, 'errors.json'), 'utf8')
    assert.doesNotMatch(raw, /SESSDATA|DM body|private subtitle/)
    await assert.rejects(
      storage.appendError({ code: 'RATE_LIMITED', message: 'invalid code' }),
      (error) => error.code === 'invalid-error-code',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('reports corrupted JSON with a stable, actionable storage code', async () => {
  await withStorage(async (storage, root) => {
    await writeFile(path.join(root, 'state.json'), '{not valid JSON')
    await assert.rejects(storage.readState(), (error) => {
      assert.equal(error.code, 'storage-invalid-json')
      return true
    })
  })
})

test('applies configured retention to run history and hashed dedupe keys', async () => {
  const current = new Date('2029-04-03T09:02:00.000Z')
  await withStorage(async (storage) => {
    await storage.writeConfig({
      retention: { reportsDays: 30, errorsDays: 7, runsDays: 7, dedupeDays: 10 },
    })
    const buildRun = (runId, startedAt) => ({
      runId,
      trigger: 'manual',
      state: 'done',
      startedAt,
      endedAt: startedAt,
      deadlineAt: new Date(new Date(startedAt).getTime() + 15 * 60000).toISOString(),
      candidateCount: 1,
      deepReadCount: 1,
      keptCount: 1,
      errorCode: null,
    })
    await storage.writeState({
      runs: [
        buildRun('retained-run', new Date(current.getTime() - 6 * 86400000).toISOString()),
        buildRun('expired-run', new Date(current.getTime() - 8 * 86400000).toISOString()),
      ],
      seenKeys: [
        { key: createDedupeKey('BV1seen'), at: new Date(current.getTime() - 9 * 86400000).toISOString() },
        { key: createDedupeKey('BV1expired'), at: new Date(current.getTime() - 11 * 86400000).toISOString() },
      ],
    })

    const state = await storage.readState()
    assert.deepEqual(state.runs.map((run) => run.runId), ['retained-run'])
    assert.deepEqual(state.seenKeys, [{
      key: createDedupeKey('BV1seen'),
      at: new Date(current.getTime() - 9 * 86400000).toISOString(),
    }])
  }, () => current)
})

for (const readBeforeExtending of [true, false]) {
  const operation = readBeforeExtending ? 'reading state' : 'extending retention'
  test(operation + ' durably removes expired runs and dedupe keys', async () => {
    let current = new Date('2029-04-01T09:02:00.000Z')
    const now = () => current
    await withStorage(async (storage, root) => {
      await storage.writeConfig({ retention: { runsDays: 1, dedupeDays: 1 } })
      const run = {
        runId: 'expired-run',
        trigger: 'manual',
        state: 'done',
        startedAt: current.toISOString(),
        deadlineAt: '2029-04-01T09:15:00.000Z',
      }
      const entry = { key: createDedupeKey('BV1expired'), at: current.toISOString() }
      const saved = await storage.writeState({ runs: [run], seenKeys: [entry] })
      assert.equal(saved.runs.length, 1)
      assert.equal(saved.seenKeys.length, 1)

      current = new Date('2029-04-03T09:02:00.000Z')
      const expected = { ...saved, runs: [], seenKeys: [] }
      const readPersistedState = async () => JSON.parse(await readFile(path.join(root, 'state.json'), 'utf8'))
      if (readBeforeExtending) {
        assert.deepEqual(await storage.readState(), expected)
        assert.deepEqual(await readPersistedState(), expected)
      }

      await storage.writeConfig({ retention: { runsDays: 7, dedupeDays: 7 } })
      assert.deepEqual(await readPersistedState(), expected)
      const reopened = createSurfStorage({ root, now })
      assert.deepEqual((await reopened.readConfig()).retention, {
        reportsDays: 30,
        errorsDays: 7,
        runsDays: 7,
        dedupeDays: 7,
      })
      assert.deepEqual(await reopened.readState(), expected)
    }, now)
  })
}

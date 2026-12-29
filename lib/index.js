import { registerSurfControls } from './surf-controls.mjs'

const CAPABILITY_FAILURE = Object.freeze({ ok: false, errorCode: 'capability-missing' })

const failClosedActions = Object.freeze({
  status: async () => ({ ...CAPABILITY_FAILURE, state: 'idle' }),
  start: async () => ({ ...CAPABILITY_FAILURE, state: 'failed' }),
  pause: async () => ({ ...CAPABILITY_FAILURE, state: 'paused' }),
  history: async () => CAPABILITY_FAILURE,
  report: async () => CAPABILITY_FAILURE,
  diagnose: async () => ({
    ...CAPABILITY_FAILURE,
    checks: [{ code: 'capability-missing', ok: false }],
  }),
  config: async () => ({
    scheduleAvailable: false,
    scheduleEnabled: false,
    scheduleTime: '09:00',
    timezone: 'Asia/Shanghai',
    interestContext: [],
  }),
  updateConfig: async () => CAPABILITY_FAILURE,
  schedule: async () => CAPABILITY_FAILURE,
})

export const name = 'dsh-dafeiyu-surf'

export function apply(ctx) {
  ctx.inject(['dshGo'], (hostCtx) => {
    registerSurfControls(hostCtx.dshGo, failClosedActions)
  })
}

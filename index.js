import { randomUUID } from 'node:crypto'
import { registerSurfHost, safeErrorCode } from './lib/surf-host.mjs'
import { registerSurfControls } from './lib/surf-controls.mjs'

export const name = 'dsh-dafeiyu-surf'

let hostCreateUserMessage = null
let hostCreateUserMessagePromise

function fallbackUserMessage(input) {
  return {
    id: randomUUID(),
    role: 'user',
    ...input,
  }
}

function resolveHostCreateUserMessage() {
  if (!hostCreateUserMessagePromise) {
    hostCreateUserMessagePromise = import('@deepseek-ai/dsh-llm')
      .then((module) => {
        const factory = typeof module?.createUserMessage === 'function'
          ? module.createUserMessage
          : typeof module?.default?.createUserMessage === 'function'
            ? module.default.createUserMessage
            : null
        hostCreateUserMessage = factory
        return factory
      })
      .catch(() => null)
  }
  return hostCreateUserMessagePromise
}

function createUserMessage(input) {
  if (typeof hostCreateUserMessage === 'function') {
    try {
      return hostCreateUserMessage(input)
    } catch {
      hostCreateUserMessage = null
    }
  }
  void resolveHostCreateUserMessage()
  return fallbackUserMessage(input)
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (pluginCtx) => {
    let host
    const actions = {
      status(scope) {
        return host ? host.status(scope) : capabilityFailure()
      },
      start(scope) {
        return host ? host.start(scope) : capabilityFailure()
      },
      pause(scope) {
        return host ? host.pause(scope) : capabilityFailure()
      },
      history(scope) {
        return host ? host.history(scope) : capabilityFailure()
      },
      report(scope, id) {
        return host ? host.report(scope, id) : capabilityFailure()
      },
      diagnose(scope) {
        return host ? host.diagnose(scope) : capabilityFailure()
      },
      config(scope) {
        return host ? host.config(scope) : defaultConfig()
      },
      updateConfig(scope, patch) {
        return host ? host.updateConfig(scope, patch) : capabilityFailure()
      },
      schedule(scope, input) {
        return host ? host.schedule(scope, input) : capabilityFailure()
      },
    }

    const disposeControls = registerSurfControls(pluginCtx.dshGo, actions)
    pluginCtx.inject(['agents', 'tools'], (runtimeCtx) => {
      host = registerSurfHost(runtimeCtx, {
        createUserMessage,
      })
      if (host?.ok === false) {
        host = null
        return
      }
      runtimeCtx.effect(() => () => {
        host?.dispose()
        host = null
      }, 'dsh-dafeiyu-surf: release scoped Life tools')
    })

    pluginCtx.effect(() => () => {
      disposeControls()
      host?.dispose()
      host = null
    }, 'dsh-dafeiyu-surf: dispose native controls and scoped tools')
  })
}
function capabilityFailure() {
  return { ok: false, errorCode: 'capability-missing' }
}

function defaultConfig() {
  return {
    keywords: [],
    scheduleEnabled: false,
    scheduleTime: '09:00',
    timezone: 'Asia/Shanghai',
    limits: { candidates: 10, deepReads: 3, kept: 3, minutes: 15 },
    remoteVisionEnabled: false,
    retention: { reportsDays: 30, errorsDays: 7, runsDays: 30, dedupeDays: 90 },
    scheduleAvailable: false,
  }
}

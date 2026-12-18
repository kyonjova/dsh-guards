/**
 * DeepSeek Harness (DSH) Cordis plugin entry point for `dsh-guards`.
 */

import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { createActionGuardHandler } from './action-guard.js'
import { buildSchemasteryConfig, createLiveConfig } from './config.js'
import { createGuardsCommandDefinition } from './commands.js'
import { guardTrimProjection, planRampRepair, TRIM_RECORD_TYPE } from './projection.js'
import {
  buildGuardsProjectionDefinition,
  createInitialProjectionState,
  createTurnRuntimeState,
  PROJECTION_KEY,
} from './state.js'
import { createStreamGuardHandler } from './stream-guard.js'
import { createTurnGuardHandlers, registerOutermostPreStep } from './turn-guard.js'

export const name = 'guards'
export const inject = ['llm', 'agents', 'sessions', 'sessionProjections']

export const Config = buildSchemasteryConfig(z)

/**
 * Resolve `appendPluginRecord` from `@deepseek-ai/dsh-session-store` (DSH >=0.3.0)
 * with fallback to `@deepseek-ai/dsh-session` (DSH 0.2.x).
 */
async function loadAppendPluginRecord() {
  for (const specifier of ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']) {
    try {
      const mod = await import(specifier)
      if (typeof mod?.appendPluginRecord === 'function') return mod.appendPluginRecord
    } catch {
      // Fall through to legacy package path.
    }
  }
  throw new Error('dsh-guards: unable to resolve appendPluginRecord from @deepseek-ai/dsh-session-store or @deepseek-ai/dsh-session')
}

/**
 * Install the `dsh-guards` Cordis plugin.
 *
 * @param {any} ctx - Cordis context.
 * @param {Record<string, any>} [rawConfig]
 * @param {{ createUserMessage?: any, isAgentLoopRequest?: any, appendPluginRecord?: any, delayFn?: any, nowFn?: any }} [internals]
 */
export async function apply(ctx, rawConfig = {}, internals = {}) {
  const config = createLiveConfig(rawConfig)
  const logger = ctx.logger
  const createMsg = internals.createUserMessage ?? createUserMessage
  const isLoopReq = internals.isAgentLoopRequest ?? isAgentLoopRequest
  const writeRecord = internals.appendPluginRecord ?? (await loadAppendPluginRecord())

  const turnStates = new Map() // SessionId -> TurnRuntimeState

  function getTurnState(agent, turn) {
    const id = agent.id
    let state = turnStates.get(id)
    if (!state || (turn > 0 && state.turn !== turn)) {
      state = createTurnRuntimeState(turn, config.budgets)
      turnStates.set(id, state)
    }
    return state
  }

  function getExistingTurnState(agent) {
    return turnStates.get(agent.id) ?? null
  }

  const projectionHandle = await ctx.sessionProjections.register(buildGuardsProjectionDefinition(zod, config))
  const disposeTrimProjection =
    typeof ctx.sessions?.registerMessageProjection === 'function'
      ? ctx.sessions.registerMessageProjection(guardTrimProjection)
      : undefined

  function getProjectionState(session) {
    try {
      return projectionHandle.stateOf(session)
    } catch {
      return createInitialProjectionState()
    }
  }

  const streamHandler = createStreamGuardHandler({
    config,
    getAgent: () => {
      try {
        return ctx.agents.currentInitiator()
      } catch {
        return undefined
      }
    },
    getProjectionState,
    getTurnState,
    isAgentLoopRequest: isLoopReq,
    appendPluginRecord: writeRecord,
    logger,
    nowFn: internals.nowFn,
  })

  let compactionService
  let goalsService
  let toolsService

  ctx.inject(['compaction'], (compCtx) => {
    compactionService = compCtx.compaction
    compCtx.effect(() => () => {
      if (compactionService === compCtx.compaction) compactionService = undefined
    }, 'dsh-guards: clear compaction ref')
  })

  ctx.inject(['goals'], (goalCtx) => {
    goalsService = goalCtx.goals
    goalCtx.effect(() => () => {
      if (goalsService === goalCtx.goals) goalsService = undefined
    }, 'dsh-guards: clear goals ref')
  })

  const turnHandlers = createTurnGuardHandlers({
    config,
    getProjectionState,
    getTurnState,
    getCompaction: () => compactionService,
    getGoals: () => goalsService,
    getTools: () => toolsService,
    createUserMessage: createMsg,
    appendPluginRecord: writeRecord,
    logger,
    delayFn: internals.delayFn,
    nowFn: internals.nowFn,
  })

  const actionHandler = createActionGuardHandler({
    config,
    getProjectionState,
    getTurnState,
    createUserMessage: createMsg,
    appendPluginRecord: writeRecord,
    logger,
  })

  const disposers = [
    ctx.on('llm/stream', streamHandler),
    registerOutermostPreStep(ctx, turnHandlers.onPreStep),
    ctx.on('agent/request-error', turnHandlers.onRequestError),
    ctx.on('agent/turn-stopping', turnHandlers.onTurnStopping),
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent?.id) turnStates.delete(agent.id)
    }),
  ]

  ctx.inject(['tools'], (toolCtx) => {
    toolsService = toolCtx.tools
    toolCtx.on('tools/post-execute', actionHandler)
    toolCtx.effect(() => () => {
      if (toolsService === toolCtx.tools) toolsService = undefined
    }, 'dsh-guards: clear tools ref')
  })

  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.commands.register(
      createGuardsCommandDefinition({
        config,
        getProjectionState,
        getExistingTurnState,
        appendPluginRecord: writeRecord,
        logger,
      }),
    )
  })

  ctx.effect(() => async () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // Ignore teardown errors.
      }
    }
    turnStates.clear()
    try {
      await disposeTrimProjection?.()
    } catch {
      // Ignore message-projection teardown errors.
    }
    try {
      await projectionHandle.dispose()
    } catch {
      // Ignore projection teardown errors.
    }
  }, 'dsh-guards: dispose listeners and projection')

  logger?.info?.(
    `dsh-guards active (observeOnly=${config.observeOnly}, trimMode=${config.trimMode}, projection=${PROJECTION_KEY})`,
  )
}

export { createLiveConfig, readVolatile, resolveConfig } from './config.js'
export { ACTION_SIGNATURES, canonicalToolKey, createTurnActionTracker } from './detectors/action.js'
export { createChannelLoopDetector, createStreamLoopDetectors, LOOP_SIGNATURES } from './detectors/loop.js'
export { createReasoningBudgetDetector, estimateReasoningTokens, REASONING_SIGNATURES } from './detectors/reasoning.js'
export { classifyStall, STALL_SIGNATURES } from './detectors/stall.js'
export { evaluateStopGuard, isExplicitContinuation } from './detectors/stop.js'
export { guardTrimProjection, planRampRepair, TRIM_RECORD_TYPE } from './projection.js'

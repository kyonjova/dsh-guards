/**
 * `tools/post-execute` waterfall handler for the Action Guard.
 *
 * Delegates downstream first, tracks canonical `(tool_name, normalized_arguments)`
 * and result-hash streaks per turn, attaches advisory steers via
 * `PostToolDecision.additionalContexts`, and optionally replaces large
 * byte-identical tool results with a compact stub while preserving canonical values.
 */

import { ACTION_SIGNATURES } from './detectors/action.js'
import {
  ACTION_FIRM_CALL_TEXT,
  ACTION_LARGE_DUPLICATE_TEXT,
  ACTION_RESULT_STREAK_TEXT,
  ACTION_UNCHANGED_READ_TEXT,
  ACTION_WARN_CALL_TEXT,
  formatLargeDuplicateStub,
} from './prompts.js'
import { EVENT_RECORD_TYPE, extractBlockText, recordPluginData, resolveEffectiveSettings } from './state.js'

function buildAdvisoryMessage(createUserMessage, text, summary) {
  const input = {
    content: [{ type: 'text', text }],
    source: {
      kind: 'dsh-guards',
      form: 'notice',
      summary,
    },
  }
  if (typeof createUserMessage === 'function') {
    return createUserMessage(input)
  }
  return { role: 'user', id: `dsh-guards-act-${Date.now()}-${Math.random().toString(36).slice(2)}`, ...input }
}

function advisoryTextForHit(hit) {
  switch (hit.signature) {
    case ACTION_SIGNATURES.IDENTICAL_CALL_FIRM:
      return ACTION_FIRM_CALL_TEXT
    case ACTION_SIGNATURES.IDENTICAL_CALL_WARN:
      return ACTION_WARN_CALL_TEXT
    case ACTION_SIGNATURES.IDENTICAL_RESULT_STREAK:
      return ACTION_RESULT_STREAK_TEXT
    case ACTION_SIGNATURES.UNCHANGED_READ:
      return ACTION_UNCHANGED_READ_TEXT
    case ACTION_SIGNATURES.LARGE_DUPLICATE_RESULT:
      return ACTION_LARGE_DUPLICATE_TEXT
    default:
      return ACTION_WARN_CALL_TEXT
  }
}

/**
 * Create the `tools/post-execute` waterfall handler.
 *
 * @param {{
 *   config: ReturnType<typeof import('./config.js').resolveConfig>,
 *   getProjectionState: (session: any) => any,
 *   getTurnState: (agent: any, turn: number) => any,
 *   createUserMessage: any,
 *   appendPluginRecord: any,
 *   logger?: any,
 * }} deps
 */
export function createActionGuardHandler(deps) {
  const { config, getProjectionState, getTurnState, createUserMessage, appendPluginRecord, logger } = deps

  return async function handlePostExecute(exec, result, next) {
    const decision = await next()

    // Skip agentless calls, nested PTC sub-dispatches, or blocked outcomes.
    const agent = exec?.agent
    if (!agent || exec?.parent || !decision || decision.kind !== 'accept') {
      return decision
    }

    const projState = getProjectionState(agent.session)
    const settings = resolveEffectiveSettings(config, projState)
    if (!settings.action) {
      return decision
    }

    const turn = projState?.currentTurn ?? 0
    const step = projState?.currentStep ?? 0
    const turnState = getTurnState(agent, turn)

    const blocks = decision.content ?? result?.content ?? []
    const resultText = extractBlockText(blocks, 'text')

    const hit = turnState.actionTracker.record({
      toolName: exec.name,
      args: exec.arguments,
      resultText,
      isError: Boolean(result?.isError),
    })

    if (!hit) return decision

    if (settings.observeOnly) {
      recordPluginData(
        appendPluginRecord,
        agent.session,
        EVENT_RECORD_TYPE,
        {
          guard: 'action',
          signature: hit.signature,
          channel: 'tool',
          turn,
          step,
          trimAt: null,
          fireCount: turnState.actionTracker.totalHits,
          compactionRounds: turnState.compactionRounds,
          action: 'observe',
          detail: hit.detail,
        },
        logger,
      )
      return decision
    }

    const willStub = Boolean(hit.stubEligible && decision.value === undefined)
    recordPluginData(
      appendPluginRecord,
      agent.session,
      EVENT_RECORD_TYPE,
      {
        guard: 'action',
        signature: hit.signature,
        channel: 'tool',
        turn,
        step,
        trimAt: null,
        fireCount: turnState.actionTracker.totalHits,
        compactionRounds: turnState.compactionRounds,
        action: willStub ? 'stub' : 'steer',
        detail: hit.detail,
      },
      logger,
    )

    const advisory = buildAdvisoryMessage(
      createUserMessage,
      advisoryTextForHit(hit),
      `Action guard advisory (${hit.signature}: ${hit.detail})`,
    )

    const nextContexts = [...(decision.additionalContexts ?? []), advisory]

    if (willStub) {
      return {
        kind: 'accept',
        content: [{ type: 'text', text: formatLargeDuplicateStub(hit, resultText) }],
        additionalContexts: nextContexts,
      }
    }

    return {
      ...decision,
      additionalContexts: nextContexts,
    }
  }
}

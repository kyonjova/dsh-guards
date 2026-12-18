/**
 * `llm/stream` waterfall wrapper implementing:
 * - live per-channel loop detection (text, reasoning, per-index tool-call JSON),
 * - tool-call block buffering until `block-end` so a mid-stream loop cut can
 *   never leak an incomplete tool-call block downstream to BlockAssembler,
 * - no-finish stream reconciliation (mapping silent drops to retryable STREAM_NO_FINISH).
 */

import { createStreamLoopDetectors } from './detectors/loop.js'
import { createReasoningBudgetDetector } from './detectors/reasoning.js'
import { EVENT_RECORD_TYPE, recordPluginData, resolveEffectiveSettings } from './state.js'

export const STREAM_NO_FINISH_CODE = 'STREAM_NO_FINISH'

function stripReplayStateFromFinish(chunk) {
  if (!chunk || typeof chunk !== 'object' || !('replayState' in chunk)) return chunk
  const { replayState: _removed, ...rest } = chunk
  return rest
}

/**
 * Create the `llm/stream` waterfall handler.
 *
 * @param {{
 *   config: ReturnType<typeof import('./config.js').resolveConfig>,
 *   getAgent: () => any,
 *   getProjectionState: (session: any) => any,
 *   getTurnState: (agent: any, turn: number) => any,
 *   isAgentLoopRequest: (options: any) => boolean,
 *   appendPluginRecord: any,
 *   logger?: any,
 * }} deps
 */
export function createStreamGuardHandler(deps) {
  const {
    config,
    getAgent,
    getProjectionState,
    getTurnState,
    isAgentLoopRequest,
    appendPluginRecord,
    logger,
    nowFn,
  } = deps
  const now = typeof nowFn === 'function' ? nowFn : () => Date.now()

  return function handleLlmStream(options, next) {
    const isLoopCall = isAgentLoopRequest(options)
    const agent = getAgent()

    // Auxiliary calls unrelated to an active agent pass straight through.
    // Compaction summaries run under the agent's initiator with `turnState.isCompacting === true`;
    // loop detection remains active on compaction summaries.
    if (!agent) return next()

    const projState = getProjectionState(agent.session)
    const turn = projState?.currentTurn ?? 0
    const step = projState?.currentStep ?? 0
    const turnState = getTurnState(agent, turn)
    const settings = resolveEffectiveSettings(config, projState)

    const runLoopGuard = settings.loop && !turnState.halted && (isLoopCall || turnState.isCompacting)
    const runReasoningGuard = settings.reasoning && !turnState.halted && isLoopCall
    const runNoFinishCheck = isLoopCall

    if (!runLoopGuard && !runReasoningGuard && !runNoFinishCheck) {
      return next()
    }

    const upstream = next()

    return (async function* guardedStream() {
      const detectors = runLoopGuard ? createStreamLoopDetectors() : null
      const reasoningBudget = runReasoningGuard
        ? createReasoningBudgetDetector({
            budgetTokens: config.budgets.reasoningBudgetTokens,
            timeBudgetMs: config.budgets.reasoningTimeBudgetMs,
            nowFn: now,
          })
        : null
      const bufferToolBlocks = (runLoopGuard || runReasoningGuard) && !settings.observeOnly
      // While any tool-call block is open, buffer it and any interleaved chunks in arrival
      // order until every open tool-call block receives `block-end`. This preserves exact
      // provider block order and ensures neither a loop cut nor an unclosed finish can leak
      // an incomplete tool-call block downstream to BlockAssembler.
      const openToolBlockIndices = new Set()
      const pendingChunks = []
      let sawFinish = false
      let observedLoopThisAttempt = false
      let observedReasoningThisAttempt = false

      const iterator = upstream[Symbol.asyncIterator]()
      try {
        while (true) {
          const { value: chunk, done } = await iterator.next()
          if (done) break
          if (!chunk || typeof chunk !== 'object') continue

          if (chunk.type === 'finish') {
            let outChunk = chunk
            if (openToolBlockIndices.size > 0) {
              // Drop only unclosed tool-call blocks, preserving closed sibling blocks in order,
              // and strip index-aligned replayState because provider block indices changed.
              const kept = pendingChunks.filter((q) => !openToolBlockIndices.has(q.index))
              pendingChunks.length = 0
              openToolBlockIndices.clear()
              for (const q of kept) yield q
              outChunk = stripReplayStateFromFinish(chunk)
            }
            sawFinish = true
            yield outChunk
            continue
          }

          if (chunk.type === 'block-start') {
            if (bufferToolBlocks && chunk.blockType === 'tool-call') {
              openToolBlockIndices.add(chunk.index)
              pendingChunks.push(chunk)
              continue
            }
            if (openToolBlockIndices.size > 0) {
              pendingChunks.push(chunk)
              continue
            }
            yield chunk
            continue
          }

          if (chunk.type === 'block-end') {
            if (openToolBlockIndices.size > 0) {
              pendingChunks.push(chunk)
              openToolBlockIndices.delete(chunk.index)
              if (openToolBlockIndices.size === 0) {
                const toFlush = pendingChunks.splice(0, pendingChunks.length)
                for (const q of toFlush) yield q
              }
              continue
            }
            yield chunk
            continue
          }

          // Inspect live deltas on text, reasoning, and tool-input channels.
          let hit = null
          if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
            if (detectors && !observedLoopThisAttempt) {
              hit = detectors.reasoning.push(chunk.text)
            }
            if (!hit && reasoningBudget && !observedReasoningThisAttempt) {
              hit = reasoningBudget.push(chunk.text)
            }
          } else if (detectors && !observedLoopThisAttempt) {
            if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
              hit = detectors.text.push(chunk.text)
            } else if (chunk.type === 'tool-call-delta' && typeof chunk.argumentsDelta === 'string') {
              hit = detectors.forToolCall(chunk.index).push(chunk.argumentsDelta)
            }
          }

          if (hit) {
            const guardType = hit.guard === 'reasoning' ? 'reasoning' : 'loop'
            if (settings.observeOnly) {
              if (guardType === 'reasoning') observedReasoningThisAttempt = true
              else observedLoopThisAttempt = true
              const fireCount =
                (guardType === 'reasoning' ? turnState.totalReasoningFires : turnState.totalLoopFires) + 1
              recordPluginData(
                appendPluginRecord,
                agent.session,
                EVENT_RECORD_TYPE,
                {
                  guard: guardType,
                  signature: hit.signature,
                  channel: hit.channel,
                  turn,
                  step,
                  trimAt: hit.trimAt ?? null,
                  fireCount,
                  compactionRounds: turnState.compactionRounds,
                  action: 'observe',
                  detail: hit.detail,
                  ...(guardType === 'reasoning'
                    ? {
                        trigger: hit.trigger,
                        reasoningChars: hit.reasoningChars,
                        tokenEstimate: hit.tokenEstimate,
                        elapsedMs: hit.elapsedMs,
                      }
                    : {}),
                },
                logger,
              )
              yield chunk
              continue
            }

            // Active cut: abort upstream and discard all buffered unclosed blocks.
            pendingChunks.length = 0
            openToolBlockIndices.clear()
            try {
              await iterator.return?.()
            } catch {
              // Ignore upstream abort cleanup errors.
            }

            const wasToolInput = hit.channel === 'tool-input'

            if (isLoopCall) {
              turnState.pendingLoopHit = {
                ...hit,
                guard: guardType,
                turn,
                step,
                wasToolInput,
              }
            } else {
              // Compaction summary loop cut: abort compaction with a non-retryable guard
              // error so the next step resumes without a poisoned summary.
              recordPluginData(
                appendPluginRecord,
                agent.session,
                EVENT_RECORD_TYPE,
                {
                  guard: 'loop',
                  signature: hit.signature,
                  channel: hit.channel,
                  turn,
                  step,
                  trimAt: hit.trimAt,
                  fireCount: turnState.totalLoopFires + 1,
                  compactionRounds: turnState.compactionRounds,
                  action: 'abort',
                  detail: `compaction summary loop: ${hit.detail}`,
                },
                logger,
              )
              sawFinish = true
              yield {
                type: 'finish',
                reason: {
                  kind: 'error',
                  failure: {
                    code: 'GUARD_COMPACTION_LOOP',
                    message: `Compaction summary interrupted by loop guard (${hit.signature})`,
                  },
                },
              }
              return
            }

            // All incomplete tool-call blocks were discarded above; emit clean `stop`
            // finish so AgentLoop closes the step without dispatching truncated tool calls.
            sawFinish = true
            yield {
              type: 'finish',
              reason: { kind: 'stop' },
            }
            return
          }

          if (openToolBlockIndices.size > 0) {
            pendingChunks.push(chunk)
            continue
          }

          yield chunk
        }

        // No-finish reconcile: upstream stream drained with no terminal `finish` chunk.
        if (runNoFinishCheck && !sawFinish && !options?.signal?.aborted) {
          pendingChunks.length = 0
          openToolBlockIndices.clear()
          if (settings.observeOnly) {
            recordPluginData(
              appendPluginRecord,
              agent.session,
              EVENT_RECORD_TYPE,
              {
                guard: 'liveness',
                signature: 'stream-no-finish',
                channel: 'turn',
                turn,
                step,
                trimAt: null,
                fireCount: turnState.noFinishRetries + 1,
                compactionRounds: turnState.compactionRounds,
                action: 'observe',
                detail: 'provider stream drained without terminal finish chunk',
              },
              logger,
            )
          } else {
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: {
                  code: STREAM_NO_FINISH_CODE,
                  message: 'Provider stream ended without a terminal finish chunk',
                },
              },
            }
          }
        }
      } finally {
        pendingChunks.length = 0
        openToolBlockIndices.clear()
        if (!sawFinish) {
          try {
            await iterator.return?.()
          } catch {
            // Ignore cleanup errors.
          }
        }
      }
    })()
  }
}

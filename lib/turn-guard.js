/**
 * Step-loop coordinator for `agent/pre-step`, `agent/request-error`, and `agent/turn-stopping`.
 *
 * Implements:
 * - bounded loop/stall escalation (steer -> compact -> compact -> halt),
 * - post-stream stall classification and recovery,
 * - todo-list stop gate with progress resets and closeout,
 * - no-finish stream retry handling.
 */

import { classifyStall, STALL_SIGNATURES } from './detectors/stall.js'
import { evaluateStopGuard, isExplicitContinuation, openTodoItems } from './detectors/stop.js'
import { planRampRepair, TRIM_RECORD_TYPE } from './projection.js'
import {
  formatStopCloseoutText,
  formatStopContinuationText,
  formatTodoNudgeText,
  LOOP_POST_COMPACTION_STEER_TEXT,
  LOOP_STEER_TEXT,
  LOOP_TOOL_INPUT_STEER_TEXT,
  REASONING_POST_COMPACTION_STEER_TEXT,
  REASONING_RUNAWAY_STEER_TEXT,
  STALL_EATEN_CALL_TEXT,
  STALL_EVALUATE_AND_RESUME_TEXT,
  TODO_NUDGE_SUMMARY,
} from './prompts.js'
import { EVENT_RECORD_TYPE, recordPluginData, resolveEffectiveSettings } from './state.js'
import { STREAM_NO_FINISH_CODE } from './stream-guard.js'

function cancellableDelay(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve(true)
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/**
 * Build a DSH UserMessage carrying `dsh-guards` notice attribution.
 */
function buildSteerMessage(createUserMessage, text, summary) {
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
  return { role: 'user', id: `dsh-guards-${Date.now()}-${Math.random().toString(36).slice(2)}`, ...input }
}

/**
 * Register an `agent/pre-step` waterfall listener outermost (`{ prepend: true }`) and keep it
 * outermost whenever a later plugin (such as preset-scoped `dsh-tool-todo`) prepends its own
 * `agent/pre-step` listener.
 *
 * @param {any} ctx - Cordis context supporting `ctx.on(...)`.
 * @param {Function} listener - `agent/pre-step` waterfall handler.
 * @returns {() => void} disposer detaching both the listener and the order guard.
 */
export function registerOutermostPreStep(ctx, listener) {
  let disposed = false
  // Note: Cordis wraps listeners via `ctx.reflect.bind` (Proxy) before emitting `internal/listener`,
  // so `rebinding` (not `addedListener === listener`) is load-bearing to prevent self-rebind loops.
  let rebinding = false
  let rebindScheduled = false
  let disposeListener = ctx.on('agent/pre-step', listener, { prepend: true })
  const disposeOrderGuard = ctx.on(
    'internal/listener',
    (eventName, addedListener, options) => {
      if (
        disposed ||
        rebinding ||
        rebindScheduled ||
        eventName !== 'agent/pre-step' ||
        addedListener === listener ||
        !options?.prepend
      ) {
        return
      }
      rebindScheduled = true
      queueMicrotask(() => {
        rebindScheduled = false
        if (disposed) return
        // Cordis FiberState.UNLOADING === 5 (entered synchronously on restart/update while uid is still non-null).
        if (ctx.fiber && (ctx.fiber.uid === null || ctx.fiber.state === 5)) return
        rebinding = true
        try {
          const nextDispose = ctx.on('agent/pre-step', listener, { prepend: true })
          const prevDispose = disposeListener
          disposeListener = nextDispose
          prevDispose?.()
        } catch (err) {
          if (err?.code === 'INACTIVE_EFFECT') return
          throw err
        } finally {
          rebinding = false
        }
      })
    },
    { global: true },
  )

  return () => {
    disposed = true
    disposeOrderGuard?.()
    disposeListener?.()
  }
}

/**
 * Create the turn-level hook handlers (`preStep`, `requestError`, `turnStopping`).
 *
 * @param {{
 *   config: ReturnType<typeof import('./config.js').resolveConfig>,
 *   getProjectionState: (session: any) => any,
 *   getTurnState: (agent: any, turn: number) => any,
 *   getCompaction: () => any,
 *   getGoals: () => any,
 *   getTools?: () => any,
 *   createUserMessage: any,
 *   appendPluginRecord: any,
 *   logger?: any,
 *   delayFn?: (ms: number, signal?: AbortSignal) => Promise<boolean>,
 *   nowFn?: () => number,
 * }} deps
 */
export function createTurnGuardHandlers(deps) {
  const {
    config,
    getProjectionState,
    getTurnState,
    getCompaction,
    getGoals,
    getTools,
    createUserMessage,
    appendPluginRecord,
    logger,
    delayFn = cancellableDelay,
    nowFn = () => Date.now(),
  } = deps

  function hasTodoWriteTool(agent) {
    const tools = getTools?.()
    if (!tools || typeof tools.get !== 'function') return false
    try {
      return tools.get('todo_write', agent) !== undefined
    } catch {
      return false
    }
  }

  function maybeBuildTodoNudge({ agent, turn, step, projState, turnState }) {
    if (!hasTodoWriteTool(agent)) return null
    const todos = projState?.todos
    if (!Array.isArray(todos) || openTodoItems(todos).length === 0) return null

    const isCurrentTurnList = projState.todosUpdatedTurn === turn
    const isContinuation = isExplicitContinuation(projState.userPromptText)
    if (!isCurrentTurnList && !isContinuation) return null

    const stepsSince = Number(projState.todoStepsSinceAnchor ?? 0)
    const stepTriggered = stepsSince >= config.budgets.todoIntervalSteps
    const intervalMs = config.budgets.todoIntervalMinutes * 60_000
    const anchorTime = projState.todoLastAnchorTime
    const timeTriggered =
      !stepTriggered &&
      intervalMs > 0 &&
      stepsSince >= 1 &&
      typeof anchorTime === 'number' &&
      Number.isFinite(anchorTime) &&
      nowFn() - anchorTime >= intervalMs

    if (!stepTriggered && !timeTriggered) return null

    const signature = stepTriggered ? 'stale-steps' : 'stale-time'
    turnState.todoNudgesUsed += 1
    recordPluginData(
      appendPluginRecord,
      agent.session,
      EVENT_RECORD_TYPE,
      {
        guard: 'todo',
        signature,
        channel: 'turn',
        turn,
        step,
        trimAt: null,
        fireCount: turnState.todoNudgesUsed,
        compactionRounds: turnState.compactionRounds,
        action: 'nudge',
      },
      logger,
    )
    const text = formatTodoNudgeText(todos, config.budgets.todoMaxReminderChars)
    return buildSteerMessage(createUserMessage, text, TODO_NUDGE_SUMMARY)
  }

  async function onPreStep(payload, next) {
    const { agent, turn, step, signal } = payload
    // Initialize/rotate turn state when a new turn starts.
    const turnState = getTurnState(agent, turn)

    // Let downstream pre-step gates (archived session, liveshare, subagent) run first
    // so a rejected step never charges loop budget or sets lastActedStep without delivering a steer.
    const decision = await next()
    if (!decision || decision.kind !== 'enter') {
      return decision
    }

    const projState = getProjectionState(agent.session)
    const settings = resolveEffectiveSettings(config, projState)

    // Process any loop hit from the immediately preceding step that bypassed
    // `agent/turn-stopping` (e.g., because a completed tool call ran and kept
    // the turn alive); stale hits from earlier steps/turns are discarded inside.
    let preStepSteer = null
    const handledLoopHit = await handlePendingLoopHit({
      agent,
      turn,
      signal,
      projState,
      settings,
      turnState,
      requireLastAssistant: true,
      deliverSteer: (msg) => {
        preStepSteer = msg
      },
    })

    // Real progress (tool result without a loop cut on that step) disarms consecutive signature tracking.
    if (!handledLoopHit && projState?.hadToolResultSinceStepStart) {
      turnState.lastLoopSignature = null
    }

    const existingMessages = Array.isArray(decision.messages) ? decision.messages : []

    if (preStepSteer) {
      return {
        ...decision,
        messages: [...existingMessages, preStepSteer],
      }
    }

    // Advisory mid-turn stale-todo nudge (independent of observeOnly; controlled solely by settings.todo).
    // Yield whenever upstream `todo-reminder` or any higher-priority `dsh-guards` steer/advisory
    // (loop, stall, stop, action) is already queued for this step; the counter stays armed for the
    // next unsteered step.
    const hasHigherPriorityMessage = existingMessages.some(
      (msg) => msg?.source?.kind === 'todo-reminder' || msg?.source?.kind === 'dsh-guards',
    )
    if (settings.todo && !signal?.aborted && !turnState.halted && !hasHigherPriorityMessage) {
      const currentStep = typeof step === 'number' ? step : (projState?.currentStep ?? 0)
      const todoNudge = maybeBuildTodoNudge({
        agent,
        turn,
        step: currentStep,
        projState,
        turnState,
      })
      if (todoNudge) {
        return {
          ...decision,
          messages: [...existingMessages, todoNudge],
        }
      }
    }
    return decision
  }

  async function onRequestError(payload, next) {
    const { agent, turn, step, failure, signal } = payload
    if (!failure || failure.code !== STREAM_NO_FINISH_CODE) {
      return next()
    }

    const projState = getProjectionState(agent.session)
    const settings = resolveEffectiveSettings(config, projState)
    if (settings.observeOnly || signal?.aborted) {
      return next()
    }

    const turnState = getTurnState(agent, turn)
    if (turnState.noFinishRetries >= config.budgets.maxNoFinishRetries) {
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
          fireCount: turnState.noFinishRetries,
          compactionRounds: turnState.compactionRounds,
          action: 'halt',
          detail: `no-finish retry budget exhausted (${turnState.noFinishRetries}/${config.budgets.maxNoFinishRetries})`,
        },
        logger,
      )
      return next()
    }

    turnState.noFinishRetries += 1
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
        fireCount: turnState.noFinishRetries,
        compactionRounds: turnState.compactionRounds,
        action: 'retry',
        detail: `retrying stream after no-finish drain (${turnState.noFinishRetries}/${config.budgets.maxNoFinishRetries})`,
      },
      logger,
    )

    const delayMs = Math.min(1000 * 2 ** (turnState.noFinishRetries - 1), 4000)
    const waited = await delayFn(delayMs, signal)
    if (!waited || signal?.aborted) return undefined
    return { kind: 'retry' }
  }

  /**
   * Shared escalation helper for loop and stall guards:
   * - Fires 1..firesPerCompaction-1: steer
   * - Fire = firesPerCompaction (when compactionRounds < maxCompactionRounds): compact + reset counters + steer
   * - Fire >= haltFire (or compaction rounds exhausted after post-compaction steers): halt cleanly
   */
  async function escalateLoopOrStall({
    agent,
    turn,
    step,
    signal,
    turnState,
    guardType,
    hit,
    steerText,
    postCompactSteerText,
    forceCompact = false,
    actionLabel = 'steer',
    deliverSteer = (msg) => agent.steer(msg),
  }) {
    const budgets = config.budgets
    const haltLimit =
      guardType === 'loop'
        ? budgets.loopHaltFire
        : guardType === 'reasoning'
          ? budgets.reasoningHaltFire
          : budgets.stallHaltFire

    if (guardType === 'loop') {
      turnState.loopFiresSinceCompaction += 1
      turnState.totalLoopFires += 1
    } else if (guardType === 'reasoning') {
      turnState.reasoningFiresSinceCompaction += 1
      turnState.totalReasoningFires += 1
    } else {
      turnState.stallFiresSinceCompaction += 1
      turnState.totalStallFires += 1
    }

    const totalFires =
      guardType === 'loop'
        ? turnState.totalLoopFires
        : guardType === 'reasoning'
          ? turnState.totalReasoningFires
          : turnState.totalStallFires
    const firesSinceCompact =
      guardType === 'loop'
        ? turnState.loopFiresSinceCompaction
        : guardType === 'reasoning'
          ? turnState.reasoningFiresSinceCompaction
          : turnState.stallFiresSinceCompaction

    // Halt ceiling reached.
    const hitCompactThreshold = forceCompact || firesSinceCompact >= budgets.firesPerCompaction
    const canCompact =
      hitCompactThreshold &&
      turnState.compactionRounds < budgets.maxCompactionRounds &&
      typeof getCompaction()?.compactIfNeeded === 'function'

    if (totalFires >= haltLimit) {
      turnState.halted = true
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
          fireCount: totalFires,
          compactionRounds: turnState.compactionRounds,
          action: 'halt',
          detail: `${guardType} guard halted turn after ${totalFires} fires (${hit.signature})`,
        },
        logger,
      )
      return
    }

    if (canCompact) {
      turnState.compactionRounds += 1
      turnState.isCompacting = true
      try {
        await getCompaction().compactIfNeeded(agent, 'context-overflow', signal)
      } catch (err) {
        logger?.warn?.(`dsh-guards: escalation compaction failed: %o`, err)
      } finally {
        turnState.isCompacting = false
      }
      if (signal?.aborted) return

      // Compaction resets fire counters for both loop and stall guards.
      turnState.loopFiresSinceCompaction = 0
      turnState.stallFiresSinceCompaction = 0
      turnState.reasoningFiresSinceCompaction = 0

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
          fireCount: totalFires,
          compactionRounds: turnState.compactionRounds,
          action: 'compact',
          detail: `${guardType} guard triggered compaction round ${turnState.compactionRounds}/${budgets.maxCompactionRounds}`,
        },
        logger,
      )

      const msg = buildSteerMessage(
        createUserMessage,
        postCompactSteerText,
        `Guards compacted context after repeated ${guardType} hits (${hit.signature}, round ${turnState.compactionRounds}/${budgets.maxCompactionRounds})`,
      )
      deliverSteer(msg)
      return
    }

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
        fireCount: totalFires,
        compactionRounds: turnState.compactionRounds,
        action: actionLabel,
        detail: hit.detail,
      },
      logger,
    )

    const msg = buildSteerMessage(
      createUserMessage,
      steerText,
      `${guardType === 'loop' ? 'Loop' : guardType === 'reasoning' ? 'Reasoning' : 'Stall'} guard redirected generation (${hit.signature}, fire ${totalFires}/${haltLimit})`,
    )
    deliverSteer(msg)
  }

  /**
   * Consume and account for a pending mid-stream loop hit once its step has closed.
   * Called from `agent/turn-stopping` (no tool calls or concluding batch) and from
   * `agent/pre-step` (non-concluding tool batch that bypassed `turn-stopping`).
   */
  async function handlePendingLoopHit({
    agent,
    turn,
    signal,
    projState,
    settings,
    turnState,
    requireLastAssistant = false,
    deliverSteer,
  }) {
    if (!turnState.pendingLoopHit) return false
    const hit = turnState.pendingLoopHit
    turnState.pendingLoopHit = null

    const last = projState?.lastAssistant
    const stepMatches =
      hit.turn === turn &&
      (requireLastAssistant
        ? Boolean(last && last.turn === turn && last.step === hit.step)
        : last === null || last === undefined || (last.turn === turn && last.step === hit.step))

    if (!stepMatches) return false
    if (turnState.lastActedStep === hit.step && hit.step > 0) return false

    turnState.lastActedStep = hit.step
    const guardType = hit.guard === 'reasoning' ? 'reasoning' : 'loop'
    if (guardType === 'loop' ? !settings.loop || turnState.halted : !settings.reasoning || turnState.halted) {
      return true
    }

    let forceCompact = false
    let actionLabel = 'steer'

    if (guardType === 'reasoning') {
      if (settings.trimMode === 'projection' && last && last.turn === turn && last.step === hit.step) {
        recordPluginData(
          appendPluginRecord,
          agent.session,
          TRIM_RECORD_TYPE,
          {
            targets: [{ seq: last.seq, op: 'drop-reasoning' }],
          },
          logger,
        )
      }
    } else {
      const isRepeatSignature = turnState.lastLoopSignature === hit.signature
      turnState.lastLoopSignature = hit.signature

      if (settings.trimMode === 'projection') {
        if (isRepeatSignature) {
          if (!turnState.rampRepairedSignatures.has(hit.signature)) {
            const ramp = planRampRepair(projState?.turnAssistants ?? [], hit.repeatedUnit)
            if (ramp.repaired) {
              turnState.rampRepairedSignatures.add(hit.signature)
              recordPluginData(appendPluginRecord, agent.session, TRIM_RECORD_TYPE, { targets: ramp.targets }, logger)
              actionLabel = 'ramp-repair'
            } else {
              // No ramp found on repeated signature -> escalate to early auto-compaction.
              forceCompact = true
            }
          } else {
            // Same signature survived ramp repair -> escalate to early auto-compaction.
            forceCompact = true
          }
        } else if (
          last &&
          last.turn === turn &&
          last.step === hit.step &&
          (hit.channel === 'text' || hit.channel === 'reasoning') &&
          typeof hit.trimAt === 'number'
        ) {
          recordPluginData(
            appendPluginRecord,
            agent.session,
            TRIM_RECORD_TYPE,
            {
              targets: [
                {
                  seq: last.seq,
                  op: 'trim-channel',
                  channel: hit.channel,
                  trimAt: hit.trimAt,
                },
              ],
            },
            logger,
          )
        }
      }
    }

    const isReasoning = guardType === 'reasoning'
    await escalateLoopOrStall({
      agent,
      turn,
      step: hit.step,
      signal,
      turnState,
      guardType,
      hit,
      steerText: isReasoning
        ? REASONING_RUNAWAY_STEER_TEXT
        : hit.wasToolInput
          ? LOOP_TOOL_INPUT_STEER_TEXT
          : LOOP_STEER_TEXT,
      postCompactSteerText: isReasoning ? REASONING_POST_COMPACTION_STEER_TEXT : LOOP_POST_COMPACTION_STEER_TEXT,
      forceCompact: isReasoning ? false : forceCompact,
      actionLabel: isReasoning ? 'steer' : actionLabel,
      ...(deliverSteer ? { deliverSteer } : {}),
    })
    return true
  }

  async function onTurnStopping(payload) {
    const { agent, turn, signal } = payload
    if (signal?.aborted) return

    const projState = getProjectionState(agent.session)
    const settings = resolveEffectiveSettings(config, projState)
    const turnState = getTurnState(agent, turn)
    const last = projState?.lastAssistant
    const step = last?.step ?? projState?.currentStep ?? 0

    // One-action-per-step idempotence guard.
    if (turnState.lastActedStep === step && step > 0) return

    // 1. Pending mid-stream loop hit (only present when loop guard was enabled & active).
    if (
      await handlePendingLoopHit({
        agent,
        turn,
        signal,
        projState,
        settings,
        turnState,
      })
    ) {
      return
    }

    // 2. Post-stream stall guard.
    if (settings.stall && !turnState.halted && last && last.turn === turn) {
      const stallHit = classifyStall({
        finishReason: last.finishKind,
        text: last.text,
        reasoning: last.reasoning,
        hadToolCall: last.hadToolCall,
        hadError: false,
        hadAbort: last.interrupted || Boolean(signal?.aborted),
        isCompactionSummary: turnState.isCompacting,
        isContinuationStep: last.wasPostCompaction,
      })

      if (stallHit) {
        turnState.lastActedStep = step
        if (settings.observeOnly) {
          recordPluginData(
            appendPluginRecord,
            agent.session,
            EVENT_RECORD_TYPE,
            {
              guard: 'stall',
              signature: stallHit.signature,
              channel: stallHit.channel,
              turn,
              step,
              trimAt: stallHit.trimAt ?? null,
              fireCount: turnState.totalStallFires + 1,
              compactionRounds: turnState.compactionRounds,
              action: 'observe',
              detail: stallHit.detail,
            },
            logger,
          )
          return
        }

        if (
          settings.trimMode === 'projection' &&
          typeof stallHit.trimAt === 'number' &&
          (stallHit.channel === 'text' || stallHit.channel === 'reasoning')
        ) {
          recordPluginData(
            appendPluginRecord,
            agent.session,
            TRIM_RECORD_TYPE,
            {
              targets: [
                {
                  seq: last.seq,
                  op: 'trim-channel',
                  channel: stallHit.channel,
                  trimAt: stallHit.trimAt,
                },
              ],
            },
            logger,
          )
        }

        const steerText =
          stallHit.signature === STALL_SIGNATURES.EATEN_CALL
            ? STALL_EATEN_CALL_TEXT
            : STALL_EVALUATE_AND_RESUME_TEXT

        await escalateLoopOrStall({
          agent,
          turn,
          step,
          signal,
          turnState,
          guardType: 'stall',
          hit: stallHit,
          steerText,
          postCompactSteerText: STALL_EVALUATE_AND_RESUME_TEXT,
        })
        return
      }
    }

    // 3. Todo-gated stop guard (yields when an active same-session goal is armed).
    if (settings.stop && last && last.turn === turn) {
      let hasActiveGoal = false
      try {
        const goal = getGoals()?.get?.(agent)
        if (goal && goal.phase === 'active' && goal.activation === 'armed') {
          hasActiveGoal = true
        }
      } catch {
        hasActiveGoal = false
      }

      const stopResult = evaluateStopGuard({
        enabled: settings.stop,
        finishReason: last.finishKind,
        hadError: false,
        hadAbort: last.interrupted || Boolean(signal?.aborted),
        isCompactionTurn: turnState.isCompacting,
        hasActiveGoal,
        todos: projState?.todos ?? null,
        todosUpdatedThisTurn: projState?.todosUpdatedTurn === turn,
        userPromptText: projState?.userPromptText ?? '',
        state: turnState.stopState,
        budgets: config.budgets,
      })

      if (stopResult.decision === 'allow') return

      turnState.lastActedStep = step

      if (settings.observeOnly) {
        recordPluginData(
          appendPluginRecord,
          agent.session,
          EVENT_RECORD_TYPE,
          {
            guard: 'stop',
            signature: stopResult.reason,
            channel: 'turn',
            turn,
            step,
            trimAt: null,
            fireCount: stopResult.nextState.continuationsUsed,
            compactionRounds: turnState.compactionRounds,
            resetCount: stopResult.nextState.resetsUsed,
            closeoutCount: stopResult.nextState.closeoutsUsed,
            action: 'observe',
            firstOpenTodo: stopResult.firstOpenTodo,
          },
          logger,
        )
        return
      }

      turnState.stopState = stopResult.nextState

      recordPluginData(
        appendPluginRecord,
        agent.session,
        EVENT_RECORD_TYPE,
        {
          guard: 'stop',
          signature: stopResult.reason,
          channel: 'turn',
          turn,
          step,
          trimAt: null,
          fireCount: stopResult.nextState.continuationsUsed,
          compactionRounds: turnState.compactionRounds,
          resetCount: stopResult.nextState.resetsUsed,
          closeoutCount: stopResult.nextState.closeoutsUsed,
          action: stopResult.decision === 'continue' ? 'steer' : stopResult.decision,
          firstOpenTodo: stopResult.firstOpenTodo,
        },
        logger,
      )

      if (stopResult.decision === 'continue') {
        const msg = buildSteerMessage(
          createUserMessage,
          formatStopContinuationText(stopResult.openItems),
          `Stop guard continued turn (${stopResult.nextState.continuationsUsed}/${stopResult.nextState.activeCap}, open: ${stopResult.firstOpenTodo})`,
        )
        agent.steer(msg)
      } else if (stopResult.decision === 'closeout') {
        const msg = buildSteerMessage(
          createUserMessage,
          formatStopCloseoutText(stopResult.openItems),
          `Stop guard closeout ${stopResult.nextState.closeoutsUsed}/${config.budgets.stopCloseoutTurns} (open: ${stopResult.firstOpenTodo})`,
        )
        agent.steer(msg)
      }
      // `terminal`: do not steer — let turn/end close cleanly.
    }
  }

  return {
    onPreStep,
    onRequestError,
    onTurnStopping,
  }
}

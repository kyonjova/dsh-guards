/**
 * Durable `plugin:dsh-guards/*` records, session projection fold, and
 * process-local per-turn escalation state.
 */

import { createTurnActionTracker } from './detectors/action.js'
import { createTurnStopState, openTodoItems } from './detectors/stop.js'
import { TODO_NUDGE_SUMMARY } from './prompts.js'

export const CONFIG_RECORD_TYPE = 'plugin:dsh-guards/config'
export const EVENT_RECORD_TYPE = 'plugin:dsh-guards/event'
export const PROJECTION_KEY = 'guards'

function validEventTime(event) {
  const t = event?.time
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null
}

/**
 * Extract plain text from a DSH Message content block array.
 * @param {readonly any[] | undefined} blocks
 * @param {'text' | 'reasoning'} blockType
 * @returns {string}
 */
export function extractBlockText(blocks, blockType = 'text') {
  if (!Array.isArray(blocks)) return ''
  let out = ''
  for (const b of blocks) {
    if (b && b.type === blockType && typeof b.text === 'string') {
      out += b.text
    }
  }
  return out
}

/**
 * Inspect an `assistant/message` event's embedded stream to determine its terminal FinishReason kind.
 * @param {any} event
 * @returns {string}
 */
export function extractAssistantFinishKind(event) {
  const stream = event?.data?.stream
  if (Array.isArray(stream)) {
    for (let i = stream.length - 1; i >= 0; i--) {
      const rec = stream[i]
      const chunk = rec?.chunk ?? rec
      if (chunk && chunk.type === 'finish') {
        if (typeof chunk.reason === 'string') return chunk.reason
        if (chunk.reason && typeof chunk.reason.kind === 'string') return chunk.reason.kind
      }
    }
  }
  return 'stop'
}

/**
 * Create the initial folded state for the `guards` session projection.
 */
export function createInitialProjectionState() {
  return {
    configOverrides: null,
    currentTurn: 0,
    currentStep: 0,
    userPromptText: '',
    todos: null,
    todosUpdatedTurn: null,
    todoStepsSinceAnchor: 0,
    todoLastAnchorTime: null,
    postCompaction: false,
    hadToolResultSinceStepStart: false,
    turnAssistants: [],
    lastAssistant: null,
    lastEvent: null,
  }
}

/**
 * Pure fold function for the `guards` session projection.
 * Must return the exact same state reference when uninterested in `event`.
 *
 * @param {ReturnType<typeof createInitialProjectionState>} state
 * @param {any} event
 */
export function foldGuardsSessionEvent(state, event) {
  if (!event || typeof event.type !== 'string') return state

  switch (event.type) {
    case CONFIG_RECORD_TYPE: {
      const d = event.data
      if (!d || typeof d !== 'object') return state
      const prev = state.configOverrides ?? {}
      return {
        ...state,
        configOverrides: {
          observeOnly: typeof d.observeOnly === 'boolean' ? d.observeOnly : prev.observeOnly,
          trimMode: d.trimMode === 'bounded-cut' || d.trimMode === 'projection' ? d.trimMode : prev.trimMode,
          loop: typeof d.loop === 'boolean' ? d.loop : prev.loop,
          stall: typeof d.stall === 'boolean' ? d.stall : prev.stall,
          stop: typeof d.stop === 'boolean' ? d.stop : prev.stop,
          reasoning: typeof d.reasoning === 'boolean' ? d.reasoning : prev.reasoning,
          action: typeof d.action === 'boolean' ? d.action : prev.action,
          todo: typeof d.todo === 'boolean' ? d.todo : prev.todo,
        },
      }
    }

    case EVENT_RECORD_TYPE: {
      const d = event.data
      if (!d || typeof d !== 'object') return state
      const nextTurn = Number(d.turn ?? 0)
      const nextAction = String(d.action ?? '')
      // Do not let a routine advisory todo nudge mask a higher-severity event from the same turn.
      if (
        nextAction === 'nudge' &&
        state.lastEvent &&
        state.lastEvent.turn === nextTurn &&
        state.lastEvent.action !== 'nudge'
      ) {
        return state
      }
      return {
        ...state,
        lastEvent: {
          guard: String(d.guard ?? ''),
          signature: String(d.signature ?? ''),
          channel: String(d.channel ?? ''),
          turn: nextTurn,
          step: Number(d.step ?? 0),
          action: nextAction,
          fireCount: Number(d.fireCount ?? 0),
          time: Number(event.time ?? 0),
        },
      }
    }

    case 'turn/start': {
      const turn = Number(event.data?.turn ?? state.currentTurn + 1)
      const hasOpenTodos = openTodoItems(state.todos).length > 0
      return {
        ...state,
        currentTurn: turn,
        currentStep: 0,
        userPromptText: '',
        todoStepsSinceAnchor: 0,
        todoLastAnchorTime: hasOpenTodos ? validEventTime(event) : null,
        postCompaction: false,
        hadToolResultSinceStepStart: false,
        turnAssistants: [],
        lastAssistant: null,
      }
    }

    case 'step/start': {
      return {
        ...state,
        currentTurn: Number(event.data?.turn ?? state.currentTurn),
        currentStep: Number(event.data?.step ?? state.currentStep + 1),
        hadToolResultSinceStepStart: false,
      }
    }

    case 'user/message': {
      const source = event.data?.source
      const sourceKind = source?.kind
      // Reset stale-todo anchor on either our own todo-nudge or upstream dsh-tool-todo reminder.
      if (
        sourceKind === 'todo-reminder' ||
        (sourceKind === 'dsh-guards' && source?.summary === TODO_NUDGE_SUMMARY)
      ) {
        const anchorTime = validEventTime(event)
        if (state.todoStepsSinceAnchor === 0 && state.todoLastAnchorTime === anchorTime) {
          return state
        }
        return {
          ...state,
          todoStepsSinceAnchor: 0,
          todoLastAnchorTime: anchorTime,
        }
      }
      // Capture only the first ordinary human user prompt of the turn for Stop Guard continuation detection.
      if (sourceKind === 'user' && state.userPromptText === '') {
        const text = extractBlockText(event.data?.content, 'text').trim()
        if (text) {
          return {
            ...state,
            userPromptText: text,
          }
        }
      }
      return state
    }

    case 'todo/write': {
      const todos = Array.isArray(event.data?.todos)
        ? event.data.todos.map((t) => ({ content: String(t.content), status: String(t.status) }))
        : null
      const hasOpenTodos = openTodoItems(todos).length > 0
      return {
        ...state,
        todos,
        todosUpdatedTurn: state.currentTurn,
        todoStepsSinceAnchor: 0,
        todoLastAnchorTime: hasOpenTodos ? validEventTime(event) : null,
      }
    }

    case 'compaction/summary': {
      return {
        ...state,
        postCompaction: true,
      }
    }

    case 'tool/result': {
      return {
        ...state,
        hadToolResultSinceStepStart: true,
      }
    }

    case 'assistant/message': {
      const msg = event.data?.message
      const blocks = Array.isArray(msg?.content) ? msg.content : []
      const text = extractBlockText(blocks, 'text')
      const reasoning = extractBlockText(blocks, 'reasoning')
      const hadToolCall = blocks.some((b) => b && b.type === 'tool-call')
      const finishKind = extractAssistantFinishKind(event)
      const seqNum = Number(event.seq ?? 0)
      const stepNum = Number(event.data?.step ?? state.currentStep)
      // Bound persisted reasoning & text tails so checkpoints stay small regardless of output size.
      const MAX_TURN_ASSISTANTS = 64
      const MAX_TURN_ASSISTANT_REASONING_CHARS = 2800
      const MAX_LAST_ASSISTANT_CHARS = 4096
      const reasoningOffset = Math.max(0, reasoning.length - MAX_TURN_ASSISTANT_REASONING_CHARS)
      const boundedReasoningTail = reasoning.slice(reasoningOffset)
      const boundLastChannel = (str) => {
        if (str.length <= MAX_LAST_ASSISTANT_CHARS) return str
        const tail = str.slice(-MAX_LAST_ASSISTANT_CHARS)
        if (tail.trim().length > 0) return tail
        const trimmed = str.trim()
        return trimmed.length > 0 ? trimmed.slice(-MAX_LAST_ASSISTANT_CHARS) : tail
      }
      const nextTurnAssistants =
        reasoning.length > 0
          ? [
              ...state.turnAssistants,
              {
                seq: seqNum,
                step: stepNum,
                reasoningOffset,
                reasoning: boundedReasoningTail,
              },
            ].slice(-MAX_TURN_ASSISTANTS)
          : state.turnAssistants
      const hasOpenTodos = openTodoItems(state.todos).length > 0
      return {
        ...state,
        todoStepsSinceAnchor: hasOpenTodos ? state.todoStepsSinceAnchor + 1 : 0,
        postCompaction: false,
        turnAssistants: nextTurnAssistants,
        lastAssistant: {
          seq: seqNum,
          turn: Number(event.data?.turn ?? state.currentTurn),
          step: stepNum,
          text: boundLastChannel(text),
          reasoning: boundLastChannel(reasoning),
          hadToolCall,
          finishKind,
          wasPostCompaction: state.postCompaction,
          interrupted: event.data?.interrupted === true,
        },
      }
    }

    default:
      return state
  }
}

/**
 * Build the `ctx.sessionProjections.register(...)` definition using Zod v4.
 * Includes a memoized `wire` view for WebUI clients (`useProjection('guards')`).
 * @param {any} z - Zod module export.
 * @param {ReturnType<typeof import('./config.js').resolveConfig>} [defaultConfig]
 */
export function buildGuardsProjectionDefinition(z, defaultConfig) {
  const defaults = defaultConfig ?? {
    observeOnly: true,
    trimMode: 'bounded-cut',
    guards: { loop: true, stall: true, stop: true, reasoning: true, action: false, todo: true },
  }

  const overridesSchema = z.object({
    observeOnly: z.boolean().optional(),
    trimMode: z.union([z.literal('bounded-cut'), z.literal('projection')]).optional(),
    loop: z.boolean().optional(),
    stall: z.boolean().optional(),
    stop: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    action: z.boolean().optional(),
    todo: z.boolean().optional(),
  }).nullable()

  const todoSchema = z.object({
    content: z.string(),
    status: z.string(),
  })

  const turnAssistantSchema = z.object({
    seq: z.number(),
    step: z.number(),
    reasoningOffset: z.number(),
    reasoning: z.string(),
  })

  const lastAssistantSchema = z.object({
    seq: z.number(),
    turn: z.number(),
    step: z.number(),
    text: z.string(),
    reasoning: z.string(),
    hadToolCall: z.boolean(),
    finishKind: z.string(),
    wasPostCompaction: z.boolean(),
    interrupted: z.boolean(),
  }).nullable()

  const lastEventSchema = z.object({
    guard: z.string(),
    signature: z.string(),
    channel: z.string(),
    turn: z.number(),
    step: z.number(),
    action: z.string(),
    fireCount: z.number(),
    time: z.number(),
  }).nullable()

  const stateSchema = z.object({
    configOverrides: overridesSchema,
    currentTurn: z.number(),
    currentStep: z.number(),
    userPromptText: z.string(),
    todos: z.array(todoSchema).nullable(),
    todosUpdatedTurn: z.number().nullable(),
    todoStepsSinceAnchor: z.number(),
    todoLastAnchorTime: z.number().nullable(),
    postCompaction: z.boolean(),
    hadToolResultSinceStepStart: z.boolean(),
    turnAssistants: z.array(turnAssistantSchema),
    lastAssistant: lastAssistantSchema,
    lastEvent: lastEventSchema,
  })

  const viewSchema = z.object({
    observeOnly: z.boolean(),
    trimMode: z.union([z.literal('bounded-cut'), z.literal('projection')]),
    enabled: z.object({
      loop: z.boolean(),
      stall: z.boolean(),
      stop: z.boolean(),
      reasoning: z.boolean(),
      action: z.boolean(),
      todo: z.boolean(),
    }),
    lastEvent: lastEventSchema,
  })

  // Concurrency-safe WeakMap memoization keyed by (configOverrides, lastEvent) object
  // references; invalidated automatically if live Volatile defaults change at runtime.
  const EMPTY_KEY = Object.freeze({})
  let viewsByOverrides = new WeakMap()
  let lastDefaultsKey = ''

  function defaultsKey() {
    return `${defaults.observeOnly}|${defaults.trimMode}|${defaults.guards.loop}|${defaults.guards.stall}|${defaults.guards.stop}|${defaults.guards.reasoning}|${defaults.guards.action}|${defaults.guards.todo}`
  }

  function view(state) {
    const dKey = defaultsKey()
    if (dKey !== lastDefaultsKey) {
      viewsByOverrides = new WeakMap()
      lastDefaultsKey = dKey
    }
    const ovKey = state.configOverrides ?? EMPTY_KEY
    const evKey = state.lastEvent ?? EMPTY_KEY
    let byEvent = viewsByOverrides.get(ovKey)
    if (!byEvent) {
      byEvent = new WeakMap()
      viewsByOverrides.set(ovKey, byEvent)
    }
    let cached = byEvent.get(evKey)
    if (cached) return cached

    const eff = resolveEffectiveSettings(defaults, state)
    cached = Object.freeze({
      observeOnly: eff.observeOnly,
      trimMode: eff.trimMode,
      enabled: Object.freeze({
        loop: eff.loop,
        stall: eff.stall,
        stop: eff.stop,
        reasoning: eff.reasoning,
        action: eff.action,
        todo: eff.todo,
      }),
      lastEvent: state.lastEvent,
    })
    byEvent.set(evKey, cached)
    return cached
  }

  return {
    key: PROJECTION_KEY,
    stateVersion: 7,
    stateSchema,
    init: createInitialProjectionState,
    apply: foldGuardsSessionEvent,
    wire: {
      viewSchema,
      view,
      summary: false,
    },
  }
}

/**
 * Compute effective per-session guard settings by layering session overrides
 * over plugin defaults. Missing keys default to plugin config.
 *
 * @param {ReturnType<typeof import('./config.js').resolveConfig>} defaultConfig
 * @param {ReturnType<typeof createInitialProjectionState> | null | undefined} projState
 */
export function resolveEffectiveSettings(defaultConfig, projState) {
  const ov = projState?.configOverrides ?? {}
  return {
    observeOnly: typeof ov.observeOnly === 'boolean' ? ov.observeOnly : defaultConfig.observeOnly,
    trimMode: ov.trimMode === 'bounded-cut' || ov.trimMode === 'projection' ? ov.trimMode : defaultConfig.trimMode,
    loop: typeof ov.loop === 'boolean' ? ov.loop : defaultConfig.guards.loop,
    stall: typeof ov.stall === 'boolean' ? ov.stall : defaultConfig.guards.stall,
    stop: typeof ov.stop === 'boolean' ? ov.stop : defaultConfig.guards.stop,
    reasoning: typeof ov.reasoning === 'boolean' ? ov.reasoning : defaultConfig.guards.reasoning,
    action: typeof ov.action === 'boolean' ? ov.action : defaultConfig.guards.action,
    todo: typeof ov.todo === 'boolean' ? ov.todo : defaultConfig.guards.todo,
  }
}

/**
 * Create process-local runtime state for one active agent turn.
 * @param {number} turn
 * @param {ReturnType<typeof import('./config.js').resolveConfig>['budgets']} budgets
 */
export function createTurnRuntimeState(turn, budgets) {
  return {
    turn,
    loopFiresSinceCompaction: 0,
    totalLoopFires: 0,
    stallFiresSinceCompaction: 0,
    totalStallFires: 0,
    reasoningFiresSinceCompaction: 0,
    totalReasoningFires: 0,
    compactionRounds: 0,
    halted: false,
    pendingLoopHit: null,
    lastLoopSignature: null,
    rampRepairedSignatures: new Set(),
    lastActedStep: -1,
    noFinishRetries: 0,
    todoNudgesUsed: 0,
    isCompacting: false,
    stopState: createTurnStopState(budgets),
    actionTracker: createTurnActionTracker({
      warnCount: budgets.actionWarnCount,
      firmCount: budgets.actionFirmCount,
      resultStreak: budgets.actionResultStreak,
      largeStubChars: budgets.actionLargeStubChars,
    }),
  }
}

/**
 * Safe helper to write an ignorable `plugin:dsh-guards/*` record to a session.
 * Never throws out of guard hooks if a session cannot accept writes.
 */
export function recordPluginData(appendPluginRecord, session, type, data, logger) {
  try {
    if (typeof appendPluginRecord === 'function') {
      return appendPluginRecord(session, type, data)
    }
  } catch (err) {
    logger?.warn?.(`dsh-guards: failed to append ${type}: %o`, err)
  }
  return undefined
}

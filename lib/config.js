/**
 * Configuration defaults, normalization, and Schemastery schema for `dsh-guards`.
 */

import { MIN_TODO_NUDGE_CHARS } from './prompts.js'

export const DEFAULT_CONFIG = Object.freeze({
  observeOnly: true,
  trimMode: 'bounded-cut',
  guards: Object.freeze({
    loop: true,
    stall: true,
    stop: true,
    reasoning: true,
    action: false,
    todo: true,
  }),
  budgets: Object.freeze({
    maxCompactionRounds: 2,
    firesPerCompaction: 3,
    loopHaltFire: 9,
    stallHaltFire: 9,
    reasoningHaltFire: 9,
    reasoningBudgetTokens: 16000,
    reasoningTimeBudgetMs: 180000,
    stopBaseCap: 10,
    stopMaxResets: 10,
    stopAbsoluteCap: 110,
    stopCloseoutTurns: 2,
    maxNoFinishRetries: 2,
    actionWarnCount: 3,
    actionFirmCount: 5,
    actionResultStreak: 3,
    actionLargeStubChars: 8000,
    todoIntervalSteps: 8,
    todoIntervalMinutes: 5,
    todoMaxReminderChars: 8192,
  }),
})

/**
 * Unwrap a Cordis/Schemastery Volatile cell (`{ get() }`) or return a plain value unchanged.
 * @param {any} val
 */
export function readVolatile(val) {
  return val !== null && typeof val === 'object' && typeof val.get === 'function' ? val.get() : val
}

/**
 * Resolve a partial user configuration into a complete, validated config object.
 * Accepts both plain objects and Cordis Schemastery configs containing Volatile leaf cells.
 * @param {Record<string, any> | undefined} raw
 */
export function resolveConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const trimMode = readVolatile(input.trimMode) ?? DEFAULT_CONFIG.trimMode
  if (trimMode !== 'bounded-cut' && trimMode !== 'projection') {
    throw new Error(`dsh-guards: invalid trimMode "${trimMode}" (expected "bounded-cut" or "projection")`)
  }
  const guardsRaw = readVolatile(input.guards)
  const budgetsRaw = readVolatile(input.budgets)
  const guardsIn = guardsRaw && typeof guardsRaw === 'object' ? guardsRaw : {}
  const budgetsIn = budgetsRaw && typeof budgetsRaw === 'object' ? budgetsRaw : {}

  const boolOr = (rawVal, fallback) => {
    const val = readVolatile(rawVal)
    return typeof val === 'boolean' ? val : fallback
  }

  const intOr = (rawVal, fallback, min = 0) => {
    const val = readVolatile(rawVal)
    if (val === undefined) return fallback
    if (typeof val !== 'number' || !Number.isInteger(val) || val < min) {
      throw new Error(`dsh-guards: expected integer >= ${min}, got ${JSON.stringify(val)}`)
    }
    return val
  }

  return {
    observeOnly: boolOr(input.observeOnly, DEFAULT_CONFIG.observeOnly),
    trimMode,
    guards: {
      loop: boolOr(guardsIn.loop, DEFAULT_CONFIG.guards.loop),
      stall: boolOr(guardsIn.stall, DEFAULT_CONFIG.guards.stall),
      stop: boolOr(guardsIn.stop, DEFAULT_CONFIG.guards.stop),
      reasoning: boolOr(guardsIn.reasoning, DEFAULT_CONFIG.guards.reasoning),
      action: boolOr(guardsIn.action, DEFAULT_CONFIG.guards.action),
      todo: boolOr(guardsIn.todo, DEFAULT_CONFIG.guards.todo),
    },
    budgets: {
      maxCompactionRounds: intOr(budgetsIn.maxCompactionRounds, DEFAULT_CONFIG.budgets.maxCompactionRounds, 0),
      firesPerCompaction: intOr(budgetsIn.firesPerCompaction, DEFAULT_CONFIG.budgets.firesPerCompaction, 1),
      loopHaltFire: intOr(budgetsIn.loopHaltFire, DEFAULT_CONFIG.budgets.loopHaltFire, 1),
      stallHaltFire: intOr(budgetsIn.stallHaltFire, DEFAULT_CONFIG.budgets.stallHaltFire, 1),
      reasoningHaltFire: intOr(budgetsIn.reasoningHaltFire, DEFAULT_CONFIG.budgets.reasoningHaltFire, 1),
      reasoningBudgetTokens: intOr(
        budgetsIn.reasoningBudgetTokens,
        DEFAULT_CONFIG.budgets.reasoningBudgetTokens,
        256,
      ),
      reasoningTimeBudgetMs: intOr(
        budgetsIn.reasoningTimeBudgetMs,
        DEFAULT_CONFIG.budgets.reasoningTimeBudgetMs,
        0,
      ),
      stopBaseCap: intOr(budgetsIn.stopBaseCap, DEFAULT_CONFIG.budgets.stopBaseCap, 1),
      stopMaxResets: intOr(budgetsIn.stopMaxResets, DEFAULT_CONFIG.budgets.stopMaxResets, 0),
      stopAbsoluteCap: intOr(budgetsIn.stopAbsoluteCap, DEFAULT_CONFIG.budgets.stopAbsoluteCap, 1),
      stopCloseoutTurns: intOr(budgetsIn.stopCloseoutTurns, DEFAULT_CONFIG.budgets.stopCloseoutTurns, 0),
      maxNoFinishRetries: intOr(budgetsIn.maxNoFinishRetries, DEFAULT_CONFIG.budgets.maxNoFinishRetries, 0),
      actionWarnCount: intOr(budgetsIn.actionWarnCount, DEFAULT_CONFIG.budgets.actionWarnCount, 2),
      actionFirmCount: intOr(budgetsIn.actionFirmCount, DEFAULT_CONFIG.budgets.actionFirmCount, 3),
      actionResultStreak: intOr(budgetsIn.actionResultStreak, DEFAULT_CONFIG.budgets.actionResultStreak, 2),
      actionLargeStubChars: intOr(budgetsIn.actionLargeStubChars, DEFAULT_CONFIG.budgets.actionLargeStubChars, 512),
      todoIntervalSteps: intOr(budgetsIn.todoIntervalSteps, DEFAULT_CONFIG.budgets.todoIntervalSteps, 1),
      todoIntervalMinutes: intOr(budgetsIn.todoIntervalMinutes, DEFAULT_CONFIG.budgets.todoIntervalMinutes, 0),
      todoMaxReminderChars: intOr(
        budgetsIn.todoMaxReminderChars,
        DEFAULT_CONFIG.budgets.todoMaxReminderChars,
        MIN_TODO_NUDGE_CHARS,
      ),
    },
  }
}

/**
 * Create a live configuration view backed by Cordis Volatile cells when present,
 * while validating the initial configuration up front via {@link resolveConfig}.
 * Live edits saved from DSH WebUI take effect immediately without restarting the plugin.
 *
 * @param {Record<string, any> | undefined} raw
 */
export function createLiveConfig(raw = {}) {
  const initial = resolveConfig(raw)
  const input = raw && typeof raw === 'object' ? raw : {}
  const guardsRaw = readVolatile(input.guards)
  const budgetsRaw = readVolatile(input.budgets)
  const guardsIn = guardsRaw && typeof guardsRaw === 'object' ? guardsRaw : {}
  const budgetsIn = budgetsRaw && typeof budgetsRaw === 'object' ? budgetsRaw : {}

  const liveBool = (cell, fallback) => () => {
    const val = readVolatile(cell)
    return typeof val === 'boolean' ? val : fallback
  }

  const liveInt = (cell, fallback, min = 0) => () => {
    const val = readVolatile(cell)
    return typeof val === 'number' && Number.isInteger(val) && val >= min ? val : fallback
  }

  const guards = {}
  for (const key of Object.keys(DEFAULT_CONFIG.guards)) {
    Object.defineProperty(guards, key, {
      enumerable: true,
      get: liveBool(guardsIn[key], initial.guards[key]),
    })
  }

  const budgetMins = {
    maxCompactionRounds: 0,
    firesPerCompaction: 1,
    loopHaltFire: 1,
    stallHaltFire: 1,
    reasoningHaltFire: 1,
    reasoningBudgetTokens: 256,
    reasoningTimeBudgetMs: 0,
    stopBaseCap: 1,
    stopMaxResets: 0,
    stopAbsoluteCap: 1,
    stopCloseoutTurns: 0,
    maxNoFinishRetries: 0,
    actionWarnCount: 2,
    actionFirmCount: 3,
    actionResultStreak: 2,
    actionLargeStubChars: 512,
    todoIntervalSteps: 1,
    todoIntervalMinutes: 0,
    todoMaxReminderChars: MIN_TODO_NUDGE_CHARS,
  }

  const budgets = {}
  for (const key of Object.keys(DEFAULT_CONFIG.budgets)) {
    Object.defineProperty(budgets, key, {
      enumerable: true,
      get: liveInt(budgetsIn[key], initial.budgets[key], budgetMins[key] ?? 0),
    })
  }

  const live = { guards, budgets }
  Object.defineProperty(live, 'observeOnly', {
    enumerable: true,
    get: liveBool(input.observeOnly, initial.observeOnly),
  })
  Object.defineProperty(live, 'trimMode', {
    enumerable: true,
    get() {
      const val = readVolatile(input.trimMode)
      return val === 'bounded-cut' || val === 'projection' ? val : initial.trimMode
    },
  })
  return live
}

/**
 * Build a Cordis Schemastery Config schema when `@deepseek-ai/schemastery` is available.
 * Leaf fields are marked `.volatile()` so DSH WebUI (`Plugins -> dsh-guards -> Configure`)
 * can edit and save global defaults live without restarting the host plugin.
 * @param {any} z - Schemastery default export.
 */
export function buildSchemasteryConfig(z) {
  return z.object({
    observeOnly: z.boolean().default(DEFAULT_CONFIG.observeOnly).volatile().description('Log guard detections without cutting streams, steering, or compacting.'),
    trimMode: z.union([z.const('bounded-cut'), z.const('projection')]).default(DEFAULT_CONFIG.trimMode).volatile().description('Request-view trimming mode ("bounded-cut" preserves full log compatibility across profiles).'),
    guards: z.object({
      loop: z.boolean().default(DEFAULT_CONFIG.guards.loop).volatile(),
      stall: z.boolean().default(DEFAULT_CONFIG.guards.stall).volatile(),
      stop: z.boolean().default(DEFAULT_CONFIG.guards.stop).volatile(),
      reasoning: z.boolean().default(DEFAULT_CONFIG.guards.reasoning).volatile().description('Interrupt coherent reasoning that exceeds the per-step token or wall-clock budget.'),
      action: z.boolean().default(DEFAULT_CONFIG.guards.action).volatile(),
      todo: z.boolean().default(DEFAULT_CONFIG.guards.todo).volatile().description('Inject an advisory mid-turn reminder when an open todo list goes stale (independent of observeOnly).'),
    }).default({}),
    budgets: z.object({
      maxCompactionRounds: z.natural().default(DEFAULT_CONFIG.budgets.maxCompactionRounds).volatile(),
      firesPerCompaction: z.natural().min(1).default(DEFAULT_CONFIG.budgets.firesPerCompaction).volatile(),
      loopHaltFire: z.natural().min(1).default(DEFAULT_CONFIG.budgets.loopHaltFire).volatile(),
      stallHaltFire: z.natural().min(1).default(DEFAULT_CONFIG.budgets.stallHaltFire).volatile(),
      reasoningHaltFire: z.natural().min(1).default(DEFAULT_CONFIG.budgets.reasoningHaltFire).volatile(),
      reasoningBudgetTokens: z.natural().min(256).default(DEFAULT_CONFIG.budgets.reasoningBudgetTokens).volatile(),
      reasoningTimeBudgetMs: z.natural().default(DEFAULT_CONFIG.budgets.reasoningTimeBudgetMs).volatile(),
      stopBaseCap: z.natural().min(1).default(DEFAULT_CONFIG.budgets.stopBaseCap).volatile(),
      stopMaxResets: z.natural().default(DEFAULT_CONFIG.budgets.stopMaxResets).volatile(),
      stopAbsoluteCap: z.natural().min(1).default(DEFAULT_CONFIG.budgets.stopAbsoluteCap).volatile(),
      stopCloseoutTurns: z.natural().default(DEFAULT_CONFIG.budgets.stopCloseoutTurns).volatile(),
      maxNoFinishRetries: z.natural().default(DEFAULT_CONFIG.budgets.maxNoFinishRetries).volatile(),
      actionWarnCount: z.natural().min(2).default(DEFAULT_CONFIG.budgets.actionWarnCount).volatile(),
      actionFirmCount: z.natural().min(3).default(DEFAULT_CONFIG.budgets.actionFirmCount).volatile(),
      actionResultStreak: z.natural().min(2).default(DEFAULT_CONFIG.budgets.actionResultStreak).volatile(),
      actionLargeStubChars: z.natural().min(512).default(DEFAULT_CONFIG.budgets.actionLargeStubChars).volatile(),
      todoIntervalSteps: z.natural().min(1).default(DEFAULT_CONFIG.budgets.todoIntervalSteps).volatile(),
      todoIntervalMinutes: z.natural().default(DEFAULT_CONFIG.budgets.todoIntervalMinutes).volatile(),
      todoMaxReminderChars: z.natural().min(MIN_TODO_NUDGE_CHARS).default(DEFAULT_CONFIG.budgets.todoMaxReminderChars).volatile(),
    }).default({}),
  })
}

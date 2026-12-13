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
    action: false,
    todo: true,
  }),
  budgets: Object.freeze({
    maxCompactionRounds: 2,
    firesPerCompaction: 3,
    loopHaltFire: 9,
    stallHaltFire: 9,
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
 * Resolve a partial user configuration into a complete, validated config object.
 * @param {Record<string, any> | undefined} raw
 */
export function resolveConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const trimMode = input.trimMode ?? DEFAULT_CONFIG.trimMode
  if (trimMode !== 'bounded-cut' && trimMode !== 'projection') {
    throw new Error(`dsh-guards: invalid trimMode "${trimMode}" (expected "bounded-cut" or "projection")`)
  }
  const guardsIn = input.guards && typeof input.guards === 'object' ? input.guards : {}
  const budgetsIn = input.budgets && typeof input.budgets === 'object' ? input.budgets : {}

  const intOr = (val, fallback, min = 0) => {
    if (val === undefined) return fallback
    if (typeof val !== 'number' || !Number.isInteger(val) || val < min) {
      throw new Error(`dsh-guards: expected integer >= ${min}, got ${JSON.stringify(val)}`)
    }
    return val
  }

  return {
    observeOnly: typeof input.observeOnly === 'boolean' ? input.observeOnly : DEFAULT_CONFIG.observeOnly,
    trimMode,
    guards: {
      loop: typeof guardsIn.loop === 'boolean' ? guardsIn.loop : DEFAULT_CONFIG.guards.loop,
      stall: typeof guardsIn.stall === 'boolean' ? guardsIn.stall : DEFAULT_CONFIG.guards.stall,
      stop: typeof guardsIn.stop === 'boolean' ? guardsIn.stop : DEFAULT_CONFIG.guards.stop,
      action: typeof guardsIn.action === 'boolean' ? guardsIn.action : DEFAULT_CONFIG.guards.action,
      todo: typeof guardsIn.todo === 'boolean' ? guardsIn.todo : DEFAULT_CONFIG.guards.todo,
    },
    budgets: {
      maxCompactionRounds: intOr(budgetsIn.maxCompactionRounds, DEFAULT_CONFIG.budgets.maxCompactionRounds, 0),
      firesPerCompaction: intOr(budgetsIn.firesPerCompaction, DEFAULT_CONFIG.budgets.firesPerCompaction, 1),
      loopHaltFire: intOr(budgetsIn.loopHaltFire, DEFAULT_CONFIG.budgets.loopHaltFire, 1),
      stallHaltFire: intOr(budgetsIn.stallHaltFire, DEFAULT_CONFIG.budgets.stallHaltFire, 1),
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
 * Build a Cordis Schemastery Config schema when `@deepseek-ai/schemastery` is available.
 * @param {any} z - Schemastery default export.
 */
export function buildSchemasteryConfig(z) {
  return z.object({
    observeOnly: z.boolean().default(DEFAULT_CONFIG.observeOnly).description('Log guard detections without cutting streams, steering, or compacting.'),
    trimMode: z.union([z.const('bounded-cut'), z.const('projection')]).default(DEFAULT_CONFIG.trimMode).description('Request-view trimming mode ("bounded-cut" preserves full log compatibility across profiles).'),
    guards: z.object({
      loop: z.boolean().default(DEFAULT_CONFIG.guards.loop),
      stall: z.boolean().default(DEFAULT_CONFIG.guards.stall),
      stop: z.boolean().default(DEFAULT_CONFIG.guards.stop),
      action: z.boolean().default(DEFAULT_CONFIG.guards.action),
      todo: z.boolean().default(DEFAULT_CONFIG.guards.todo).description('Inject an advisory mid-turn reminder when an open todo list goes stale (independent of observeOnly).'),
    }).default(DEFAULT_CONFIG.guards),
    budgets: z.object({
      maxCompactionRounds: z.natural().default(DEFAULT_CONFIG.budgets.maxCompactionRounds),
      firesPerCompaction: z.natural().default(DEFAULT_CONFIG.budgets.firesPerCompaction),
      loopHaltFire: z.natural().default(DEFAULT_CONFIG.budgets.loopHaltFire),
      stallHaltFire: z.natural().default(DEFAULT_CONFIG.budgets.stallHaltFire),
      stopBaseCap: z.natural().default(DEFAULT_CONFIG.budgets.stopBaseCap),
      stopMaxResets: z.natural().default(DEFAULT_CONFIG.budgets.stopMaxResets),
      stopAbsoluteCap: z.natural().default(DEFAULT_CONFIG.budgets.stopAbsoluteCap),
      stopCloseoutTurns: z.natural().default(DEFAULT_CONFIG.budgets.stopCloseoutTurns),
      maxNoFinishRetries: z.natural().default(DEFAULT_CONFIG.budgets.maxNoFinishRetries),
      actionWarnCount: z.natural().default(DEFAULT_CONFIG.budgets.actionWarnCount),
      actionFirmCount: z.natural().default(DEFAULT_CONFIG.budgets.actionFirmCount),
      actionResultStreak: z.natural().default(DEFAULT_CONFIG.budgets.actionResultStreak),
      actionLargeStubChars: z.natural().default(DEFAULT_CONFIG.budgets.actionLargeStubChars),
      todoIntervalSteps: z.natural().min(1).default(DEFAULT_CONFIG.budgets.todoIntervalSteps),
      todoIntervalMinutes: z.natural().default(DEFAULT_CONFIG.budgets.todoIntervalMinutes),
      todoMaxReminderChars: z.natural().min(MIN_TODO_NUDGE_CHARS).default(DEFAULT_CONFIG.budgets.todoMaxReminderChars),
    }).default(DEFAULT_CONFIG.budgets),
  })
}

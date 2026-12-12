/**
 * Pure stop-guard completion gate against DSH structured todo lists (`todo/write`).
 * Implements the guard contract with DSH's `dsh-tool-todo` schema.
 */

const OPEN_STATUSES = new Set(['pending', 'in_progress'])
const EXPLICIT_CONTINUATION_WORD_RE = /\b(?:continue|resume|finish|proceed|todos?)\b/i
const EXPLICIT_GO_END_RE = /\bgo$/i

/**
 * Determine whether a user prompt explicitly continues a stale work list.
 * Normalized text ending in `go`, or containing word-boundary `continue`,
 * `resume`, `finish`, `proceed`, `todo`, or `todos`.
 * @param {string} userText
 * @returns {boolean}
 */
export function isExplicitContinuation(userText) {
  if (!userText || typeof userText !== 'string') return false
  const normalized = userText
    .toLowerCase()
    .replace(/[`"'.,!?;:()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return false
  return EXPLICIT_GO_END_RE.test(normalized) || EXPLICIT_CONTINUATION_WORD_RE.test(normalized)
}

/**
 * Filter open work items (`pending` or `in_progress`).
 * @param {readonly { content: string, status: string }[] | null | undefined} todos
 */
export function openTodoItems(todos) {
  if (!Array.isArray(todos)) return []
  return todos.filter((item) => item && OPEN_STATUSES.has(item.status))
}

/**
 * Build a map from normalized todo content -> status for meaningful-progress diffing.
 * @param {readonly { content: string, status: string }[] | null | undefined} todos
 * @returns {Map<string, string>}
 */
function todoStatusMap(todos) {
  const map = new Map()
  if (!Array.isArray(todos)) return map
  for (const item of todos) {
    if (!item || typeof item.content !== 'string') continue
    map.set(item.content.trim().toLowerCase(), item.status)
  }
  return map
}

/**
 * Check whether meaningful progress occurred between `previousTodos` and `currentTodos`.
 * Meaningful progress requires:
 * - at least one item that was previously open (`pending`/`in_progress`) is now `completed`,
 *   OR a newly added item is already `completed` while previously open work remains / new open work appeared,
 *   AND open items still remain.
 * Reordering, priority edits, status flips between pending/in_progress, and deletions/cancellations do NOT count.
 *
 * @param {readonly { content: string, status: string }[] | null | undefined} previousTodos
 * @param {readonly { content: string, status: string }[] | null | undefined} currentTodos
 * @returns {boolean}
 */
export function hasMeaningfulTodoProgress(previousTodos, currentTodos) {
  const openNow = openTodoItems(currentTodos)
  if (openNow.length === 0) return false
  if (!Array.isArray(previousTodos) || previousTodos.length === 0) return false

  const prevMap = todoStatusMap(previousTodos)
  const currMap = todoStatusMap(currentTodos)

  let newlyCompleted = 0
  for (const [key, status] of currMap) {
    if (status === 'completed') {
      const prevStatus = prevMap.get(key)
      if (prevStatus && OPEN_STATUSES.has(prevStatus)) {
        newlyCompleted++
      }
    }
  }

  return newlyCompleted > 0
}

/**
 * Create a fresh per-turn stop-guard budget state.
 * @param {{
 *   stopBaseCap?: number,
 *   stopMaxResets?: number,
 *   stopAbsoluteCap?: number,
 *   stopCloseoutTurns?: number,
 * }} [budgets]
 */
export function createTurnStopState(budgets = {}) {
  const baseCap = budgets.stopBaseCap ?? 10
  return {
    continuationsUsed: 0,
    activeCap: baseCap,
    resetsUsed: 0,
    closeoutsUsed: 0,
    lastFiredTodos: null,
  }
}

/**
 * Evaluate the stop gate at a clean turn-stopping boundary.
 *
 * @param {{
 *   enabled: boolean,
 *   finishReason?: string,
 *   hadError?: boolean,
 *   hadAbort?: boolean,
 *   isCompactionTurn?: boolean,
 *   hasActiveGoal?: boolean,
 *   todos: readonly { content: string, status: string }[] | null | undefined,
 *   todosUpdatedThisTurn: boolean,
 *   userPromptText?: string,
 *   state: ReturnType<typeof createTurnStopState>,
 *   budgets?: {
 *     stopBaseCap?: number,
 *     stopMaxResets?: number,
 *     stopAbsoluteCap?: number,
 *     stopCloseoutTurns?: number,
 *   },
 * }} input
 */
export function evaluateStopGuard(input) {
  const {
    enabled,
    finishReason,
    hadError = false,
    hadAbort = false,
    isCompactionTurn = false,
    hasActiveGoal = false,
    todos,
    todosUpdatedThisTurn,
    userPromptText = '',
    state,
    budgets = {},
  } = input

  const baseCap = budgets.stopBaseCap ?? 10
  const maxResets = budgets.stopMaxResets ?? 10
  const absoluteCap = budgets.stopAbsoluteCap ?? 110
  const maxCloseouts = budgets.stopCloseoutTurns ?? 2

  if (!enabled || finishReason !== 'stop' || hadError || hadAbort || isCompactionTurn || hasActiveGoal) {
    return { decision: 'allow', reason: 'exempt', openItems: [], nextState: state }
  }

  if (!Array.isArray(todos) || todos.length === 0) {
    return { decision: 'allow', reason: 'no-todos', openItems: [], nextState: state }
  }

  const openItems = openTodoItems(todos)
  if (openItems.length === 0) {
    return { decision: 'allow', reason: 'all-resolved', openItems: [], nextState: state }
  }

  const explicitContinuation = isExplicitContinuation(userPromptText)
  if (!todosUpdatedThisTurn && !explicitContinuation) {
    return { decision: 'allow', reason: 'stale-list', openItems, nextState: state }
  }

  // Evaluate progress reset ONLY at fire time (never banked in advance).
  let nextActiveCap = state.activeCap
  let nextResetsUsed = state.resetsUsed
  let resetEarned = false

  if (
    state.lastFiredTodos !== null &&
    nextResetsUsed < maxResets &&
    nextActiveCap < absoluteCap &&
    hasMeaningfulTodoProgress(state.lastFiredTodos, todos)
  ) {
    nextResetsUsed += 1
    nextActiveCap = Math.min(absoluteCap, nextActiveCap + baseCap)
    resetEarned = true
  }

  const snapshotTodos = todos.map((t) => ({ content: t.content, status: t.status }))

  if (state.continuationsUsed < nextActiveCap && state.continuationsUsed < absoluteCap) {
    return {
      decision: 'continue',
      reason: resetEarned ? 'progress-reset-continue' : 'open-items',
      resetEarned,
      openItems,
      firstOpenTodo: openItems[0].content,
      nextState: {
        continuationsUsed: state.continuationsUsed + 1,
        activeCap: nextActiveCap,
        resetsUsed: nextResetsUsed,
        closeoutsUsed: state.closeoutsUsed,
        lastFiredTodos: snapshotTodos,
      },
    }
  }

  if (state.closeoutsUsed < maxCloseouts) {
    return {
      decision: 'closeout',
      reason: state.continuationsUsed >= absoluteCap ? 'absolute-cap-closeout' : 'active-cap-closeout',
      resetEarned,
      openItems,
      firstOpenTodo: openItems[0].content,
      nextState: {
        continuationsUsed: state.continuationsUsed,
        activeCap: nextActiveCap,
        resetsUsed: nextResetsUsed,
        closeoutsUsed: state.closeoutsUsed + 1,
        lastFiredTodos: snapshotTodos,
      },
    }
  }

  const terminalReason =
    state.closeoutsUsed >= maxCloseouts && maxCloseouts > 0
      ? 'closeout-budget-exhausted'
      : state.continuationsUsed >= absoluteCap
        ? 'absolute-cap-reached'
        : 'active-cap-reached'

  return {
    decision: 'terminal',
    reason: terminalReason,
    resetEarned,
    openItems,
    firstOpenTodo: openItems[0].content,
    nextState: {
      continuationsUsed: state.continuationsUsed,
      activeCap: nextActiveCap,
      resetsUsed: nextResetsUsed,
      closeoutsUsed: state.closeoutsUsed,
      lastFiredTodos: snapshotTodos,
    },
  }
}

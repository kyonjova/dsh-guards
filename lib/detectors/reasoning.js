/**
 * Pure per-step reasoning-runaway budget detector.
 *
 * Tracks cumulative reasoning characters (estimated tokens = ceil(chars / 4))
 * and optional wall-clock time spent streaming reasoning before progress. The
 * stream guard creates one detector per model request; tool results and new
 * steps therefore reset the budget naturally.
 */

export const REASONING_SIGNATURES = Object.freeze({
  RUNAWAY: 'reasoning-runaway',
})

export const CHARS_PER_ESTIMATED_TOKEN = 4

/**
 * Estimate reasoning tokens from streamed character count.
 * The estimate intentionally stays model-agnostic until provider usage is
 * available at stream end.
 *
 * @param {number} chars
 * @returns {number}
 */
export function estimateReasoningTokens(chars) {
  const n = Number(chars)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.ceil(n / CHARS_PER_ESTIMATED_TOKEN)
}

/**
 * Create a reasoning budget detector for one model stream.
 *
 * @param {{
 *   budgetTokens?: number,
 *   timeBudgetMs?: number,
 *   nowFn?: () => number,
 * }} [options]
 */
export function createReasoningBudgetDetector(options = {}) {
  const budgetTokens =
    Number.isFinite(options.budgetTokens) && options.budgetTokens > 0 ? options.budgetTokens : 16000
  const timeBudgetMs =
    Number.isFinite(options.timeBudgetMs) && options.timeBudgetMs > 0 ? options.timeBudgetMs : 0
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now()

  let chars = 0
  let startedAt = null
  let fired = false

  /**
   * Feed a reasoning delta. Returns a hit once per detector instance or `null`.
   * @param {string} delta
   */
  function push(delta) {
    if (fired || typeof delta !== 'string' || delta.length === 0) return null
    chars += delta.length
    const now = nowFn()
    if (startedAt === null) startedAt = now
    const elapsedMs = Math.max(0, now - startedAt)
    const tokenEstimate = estimateReasoningTokens(chars)
    const hitTokens = tokenEstimate >= budgetTokens
    const hitTime = timeBudgetMs > 0 && elapsedMs >= timeBudgetMs
    if (!hitTokens && !hitTime) return null

    fired = true
    const trigger = hitTokens ? 'tokens' : 'time'
    const detail =
      trigger === 'time'
        ? `reasoning wall-clock budget exceeded (${elapsedMs}ms >= ${timeBudgetMs}ms, ~${tokenEstimate} tokens, ${chars} chars)`
        : `reasoning token budget exceeded (~${tokenEstimate} >= ${budgetTokens} tokens, ${chars} chars)`

    return {
      guard: 'reasoning',
      signature: REASONING_SIGNATURES.RUNAWAY,
      channel: 'reasoning',
      trimAt: null,
      detail,
      trigger,
      reasoningChars: chars,
      tokenEstimate,
      elapsedMs,
    }
  }

  return {
    push,
  }
}

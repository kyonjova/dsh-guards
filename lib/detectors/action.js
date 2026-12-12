/**
 * Pure cross-step Action Guard detector:
 * - canonical `(tool_name, normalized_arguments)` tracking,
 * - identical-call advisories at 3 (warn) and 5+ (firm),
 * - consecutive identical result-hash streak detection,
 * - unchanged-read advisories (reset on intervening file mutations),
 * - large byte-identical result stubbing eligibility,
 * - exemptions for polling/wait tools and distinct targets.
 */

import { createHash } from 'node:crypto'

export const ACTION_SIGNATURES = Object.freeze({
  IDENTICAL_CALL_WARN: 'identical-call-warn',
  IDENTICAL_CALL_FIRM: 'identical-call-firm',
  IDENTICAL_RESULT_STREAK: 'identical-result-streak',
  UNCHANGED_READ: 'unchanged-read',
  LARGE_DUPLICATE_RESULT: 'large-duplicate-result',
})

const EXEMPT_TOOLS = new Set([
  'todo_write',
  'terminal_read',
  'read_terminal',
  'job_output',
  'job_list',
  'job_status',
  'job_wait',
  'wait_agent',
  'ask_user_question',
  'ask_user',
  'create_goal',
  'exit_plan_mode',
  'sleep',
  'wait',
  'poll',
  'schedule',
  'task_status',
  'manage_task',
])

const NON_TERMINAL_POLL_RE =
  /\b(?:still running|in_progress|status["']?\s*[:=]\s*["']?(?:running|pending|queued|starting))\b/i

const SHELL_TOOLS = new Set(['bash', 'shell', 'run_command', 'exec', 'terminal_exec', 'sh'])

const READ_TOOLS = new Set([
  'read',
  'read_image',
  'read_file',
  'fs_read',
  'view_file',
  'cat',
  'grep',
  'rg',
  'glob',
  'find_by_name',
  'list_dir',
  'ls',
])

const MUTATING_TOOLS = new Set([
  'write',
  'edit',
  'delete',
  'write_file',
  'edit_file',
  'multi_edit',
  'apply_patch',
  'patch_file',
  'delete_file',
  'remove_file',
  'fs_write',
  'fs_edit',
  'fs_delete',
  'fs_move',
  'fs_mkdir',
  'create_file',
])

const POLLING_SHELL_RE =
  /^\s*(?:sleep\b|watch\b|tail\s+-[a-zA-Z]*f|kubectl\s+(?:wait|get\s+pods?)|systemctl\s+(?:--user\s+)?(?:status|is-active|is-failed)|ps\b|pgrep\b|nvidia-smi\b|squeue\b|docker\s+ps\b|journalctl\b.*(?:-f|--follow)|top\b|htop\b)/i

const MUTATING_SHELL_RE =
  /(?:>>?|[^|]\btee\b|\b(?:rm|mv|cp|mkdir|touch|chmod|chown|ln|dd|install|patch)\b|\bsed\s+-i|\bgit\s+(?:add|commit|checkout|switch|merge|rebase|reset|apply|cherry-pick|stash|pull|push|tag)\b|\b(?:pnpm|npm|yarn|pip|uv|cargo|make|cmake|ninja|pytest|systemctl\s+(?:--user\s+)?(?:start|stop|restart|reload))\b)/i

/**
 * Recursively sort object keys for deterministic JSON serialization.
 */
function canonicalJsonValue(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(canonicalJsonValue)
  const out = {}
  for (const key of Object.keys(value).sort()) {
    const v = value[key]
    if (v !== undefined) out[key] = canonicalJsonValue(v)
  }
  return out
}

/**
 * Normalize a shell command by collapsing runs of whitespace and stripping
 * cosmetic output-formatting suffixes that do not alter command semantics.
 * @param {string} cmd
 * @returns {string}
 */
export function normalizeShellCommand(cmd) {
  let s = String(cmd ?? '').trim()
  // Strip trailing stderr-to-stdout redirection and no-op `| cat` pipes.
  s = s.replace(/\s+2>&1\s*$/g, '')
  s = s.replace(/\s*\|\s*cat\s*$/g, '')
  s = s.replace(/\s+--no-pager\b/g, '')
  s = s.replace(/\s+/g, ' ').trim()
  return s
}

function extractShellCommand(args) {
  if (typeof args === 'string') return args
  if (args && typeof args === 'object') {
    for (const k of ['command', 'cmd', 'CommandLine', 'script']) {
      if (typeof args[k] === 'string') return args[k]
    }
  }
  return ''
}

/**
 * Compute canonical `(toolName, normalizedArgs)` key.
 * @param {string} toolName
 * @param {unknown} args
 * @returns {string}
 */
export function canonicalToolKey(toolName, args) {
  const name = String(toolName ?? '').trim().toLowerCase()
  let parsed = args
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        // Keep raw string if non-JSON.
      }
    }
  }

  if (SHELL_TOOLS.has(name)) {
    const cmd = extractShellCommand(parsed)
    if (cmd) {
      const normalized = normalizeShellCommand(cmd)
      // Preserve cwd/workdir if supplied alongside the command.
      const cwd =
        parsed && typeof parsed === 'object' && typeof (parsed.cwd ?? parsed.workdir) === 'string'
          ? String(parsed.cwd ?? parsed.workdir).trim()
          : ''
      return JSON.stringify([name, cwd ? { cmd: normalized, cwd } : { cmd: normalized }])
    }
  }

  return JSON.stringify([name, canonicalJsonValue(parsed ?? null)])
}

/**
 * Return true if the tool call is a legitimate polling/wait operation exempt from repetition guards.
 */
export function isExemptPollingCall(toolName, args) {
  const name = String(toolName ?? '').trim().toLowerCase()
  if (EXEMPT_TOOLS.has(name)) return true
  if (SHELL_TOOLS.has(name)) {
    const cmd = extractShellCommand(args)
    if (cmd && POLLING_SHELL_RE.test(cmd)) return true
  }
  return false
}

/**
 * Return true if the tool is a read/inspection tool whose unchanged repeat is informative.
 */
export function isReadTool(toolName) {
  return READ_TOOLS.has(String(toolName ?? '').trim().toLowerCase())
}

/**
 * Return true if the tool call mutates filesystem or external state (disarms prior read cache).
 */
export function isMutatingToolCall(toolName, args) {
  const name = String(toolName ?? '').trim().toLowerCase()
  if (MUTATING_TOOLS.has(name)) return true
  if (SHELL_TOOLS.has(name)) {
    const cmd = extractShellCommand(args)
    if (cmd && MUTATING_SHELL_RE.test(cmd)) return true
  }
  return false
}

/**
 * Hash tool result text for byte-identical result detection.
 */
export function hashResultText(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 16)
}

/**
 * Create a per-turn action guard tracker.
 *
 * @param {{
 *   warnCount?: number,
 *   firmCount?: number,
 *   resultStreak?: number,
 *   largeStubChars?: number,
 * }} [options]
 */
export function createTurnActionTracker(options = {}) {
  const warnCount = options.warnCount ?? 3
  const firmCount = options.firmCount ?? 5
  const resultStreakThreshold = options.resultStreak ?? 3
  const largeStubChars = options.largeStubChars ?? 8000

  const callCounts = new Map()      // canonicalKey -> count
  const lastResultByKey = new Map() // canonicalKey -> { hash, chars, identicalCount }
  let consecutiveHash = null
  let consecutiveHashCount = 0
  let totalHits = 0

  function resetOnMutation() {
    callCounts.clear()
    lastResultByKey.clear()
    consecutiveHash = null
    consecutiveHashCount = 0
  }

  /**
   * Record one settled tool execution and classify any repetition signal.
   *
   * @param {{
   *   toolName: string,
   *   args: unknown,
   *   resultText: string,
   *   isError?: boolean,
   * }} input
   */
  function record(input) {
    const { toolName, args, resultText = '', isError = false } = input
    if (!toolName) return null

    // Real file/state mutation disarms prior read/inspection repetition state.
    if (!isError && isMutatingToolCall(toolName, args)) {
      resetOnMutation()
      return null
    }

    if (isExemptPollingCall(toolName, args)) {
      return null
    }

    // Treat any job/wait/terminal tool reporting a non-terminal running state as polling.
    if (/^(?:job|wait|poll|task|terminal|subagent)/i.test(toolName) && NON_TERMINAL_POLL_RE.test(resultText)) {
      return null
    }

    const key = canonicalToolKey(toolName, args)
    const count = (callCounts.get(key) ?? 0) + 1
    callCounts.set(key, count)

    const resultChars = resultText.length
    const hasComparableResult = resultText.trim().length > 0
    const hash = hasComparableResult ? hashResultText(resultText) : null

    let identicalResultCount = 0
    if (hash) {
      const prev = lastResultByKey.get(key)
      if (prev && prev.hash === hash) {
        identicalResultCount = prev.identicalCount + 1
        lastResultByKey.set(key, { hash, chars: resultChars, identicalCount: identicalResultCount })
      } else {
        identicalResultCount = 1
        lastResultByKey.set(key, { hash, chars: resultChars, identicalCount: 1 })
      }

      if (consecutiveHash === hash) {
        consecutiveHashCount += 1
      } else {
        consecutiveHash = hash
        consecutiveHashCount = 1
      }
    } else {
      consecutiveHash = null
      consecutiveHashCount = 0
    }

    const stubEligible = identicalResultCount >= 2 && resultChars >= largeStubChars

    // Priority order: firm identical call -> warn identical call -> large duplicate -> identical result streak -> unchanged read.
    if (count >= firmCount && (count === firmCount || (count - firmCount) % 2 === 0)) {
      totalHits++
      return {
        signature: ACTION_SIGNATURES.IDENTICAL_CALL_FIRM,
        toolName,
        callCount: count,
        identicalResultCount,
        resultStreak: consecutiveHashCount,
        resultHash: hash,
        resultChars,
        stubEligible,
        detail: `${toolName} invoked ${count} times with identical arguments`,
      }
    }

    if (count === warnCount) {
      totalHits++
      return {
        signature: ACTION_SIGNATURES.IDENTICAL_CALL_WARN,
        toolName,
        callCount: count,
        identicalResultCount,
        resultStreak: consecutiveHashCount,
        resultHash: hash,
        resultChars,
        stubEligible,
        detail: `${toolName} invoked ${count} times with identical arguments`,
      }
    }

    if (stubEligible) {
      totalHits++
      return {
        signature: ACTION_SIGNATURES.LARGE_DUPLICATE_RESULT,
        toolName,
        callCount: count,
        identicalResultCount,
        resultStreak: consecutiveHashCount,
        resultHash: hash,
        resultChars,
        stubEligible: true,
        detail: `${toolName} returned byte-identical ${resultChars}-char result (${identicalResultCount}x)`,
      }
    }

    if (consecutiveHashCount >= resultStreakThreshold && consecutiveHashCount === resultStreakThreshold) {
      totalHits++
      return {
        signature: ACTION_SIGNATURES.IDENTICAL_RESULT_STREAK,
        toolName,
        callCount: count,
        identicalResultCount,
        resultStreak: consecutiveHashCount,
        resultHash: hash,
        resultChars,
        stubEligible: false,
        detail: `${consecutiveHashCount} consecutive tool calls returned identical output (sha256:${hash})`,
      }
    }

    if (isReadTool(toolName) && identicalResultCount === 2) {
      totalHits++
      return {
        signature: ACTION_SIGNATURES.UNCHANGED_READ,
        toolName,
        callCount: count,
        identicalResultCount,
        resultStreak: consecutiveHashCount,
        resultHash: hash,
        resultChars,
        stubEligible: false,
        detail: `${toolName} re-read identical unchanged content with no intervening edit`,
      }
    }

    return null
  }

  return {
    record,
    reset: resetOnMutation,
    get totalHits() {
      return totalHits
    },
  }
}

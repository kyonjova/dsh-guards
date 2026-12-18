/**
 * Static, prefix-cache-safe corrective prompt templates.
 *
 * Invariant: steer text never includes timestamps, counters, or session IDs.
 * Diagnostic details belong only in log-only `plugin:dsh-guards/event` records
 * and `MessageSource.summary`.
 */

export const LOOP_STEER_TEXT =
  'Your previous generation was interrupted because it entered a repetitive loop. ' +
  'Do not repeat earlier prose or reasoning. Either invoke a concrete tool call to make progress ' +
  'or provide a concise final response.'

export const LOOP_TOOL_INPUT_STEER_TEXT =
  'Your previous tool call was interrupted because its arguments entered a repetitive loop ' +
  'and the tool was not executed. Re-emit a concise, valid tool call or change approach.'

export const LOOP_POST_COMPACTION_STEER_TEXT =
  'Earlier context was compacted after repeated loops. Continue the task cleanly from the compacted state ' +
  'without repeating prior reasoning or text.'

export const REASONING_RUNAWAY_STEER_TEXT =
  'Your reasoning exceeded the per-step budget and was interrupted. Stop deliberating and do not restate the analysis. ' +
  'Use what you have already decided to invoke the next concrete tool call, or, if enough evidence is available, ' +
  'provide a concise final response.'

export const REASONING_POST_COMPACTION_STEER_TEXT =
  'Earlier context was compacted after repeated reasoning-budget interruptions. Keep reasoning brief and proceed ' +
  'directly to the next concrete tool call or a concise final response.'

export const STALL_EVALUATE_AND_RESUME_TEXT =
  'Your previous response was flagged as possibly ending prematurely. ' +
  'If it was actually complete, no further action is needed — do not redo it. ' +
  'If it was incomplete, continue from where it stopped.'

export const STALL_EATEN_CALL_TEXT =
  'Your previous response emitted tool-call markup inside text or reasoning instead of using the ' +
  'structured tool-calling channel, so no tool was executed. Re-emit the tool call using your normal ' +
  'tool-calling format.'

export const ACTION_WARN_CALL_TEXT =
  'Notice: you have invoked the same tool with identical arguments multiple times in this turn. ' +
  'Avoid repeating identical calls — inspect the prior result, change approach, or proceed to the next step.'

export const ACTION_FIRM_CALL_TEXT =
  'Warning: you have repeatedly issued the exact same tool call without making new progress. ' +
  'Do not re-run the same call again. Change strategy, inspect a different target, or summarize what is blocking you.'

export const ACTION_RESULT_STREAK_TEXT =
  'Notice: recent consecutive tool calls produced byte-identical output. ' +
  'Change your query, command, or strategy instead of repeating the same check.'

export const ACTION_UNCHANGED_READ_TEXT =
  'Notice: the file or target content returned by this read has not changed since your earlier read in this turn. ' +
  'Use the already-observed content and move forward.'

export const ACTION_LARGE_DUPLICATE_TEXT =
  'Notice: this tool returned a large byte-identical output already seen earlier in this turn; ' +
  'the duplicate payload was replaced with a compact stub. Reuse the earlier result or narrow your query.'

/**
 * Format a compact stub replacing a very large byte-identical duplicate tool output,
 * retaining a short head excerpt so durable history stays interpretable.
 * @param {{ toolName: string, resultChars: number, resultHash: string | null, identicalResultCount: number }} hit
 * @param {string} [resultText]
 */
export function formatLargeDuplicateStub(hit, resultText = '') {
  const head = String(resultText ?? '').slice(0, 200).replace(/\s+/g, ' ').trim()
  const preview = head ? `\nExcerpt: ${head}...` : ''
  return (
    `[dsh-guards: omitted duplicate ${hit.toolName} output — byte-identical to an earlier result ` +
    `in this turn (${hit.resultChars} chars, sha256:${hit.resultHash ?? 'unknown'}, seen ${hit.identicalResultCount}x). ` +
    `Refer to the earlier ${hit.toolName} result in this turn or re-read with narrower bounds.]${preview}`
  )
}

/**
 * Format a stop-guard continuation steer listing currently open todo items.
 * Note: DSH `todo_write` supports `pending`, `in_progress`, and `completed`
 * (there is no `cancelled` status in `dsh-tool-todo`).
 *
 * @param {readonly { content: string, status: string }[]} openItems
 * @returns {string}
 */
export function formatStopContinuationText(openItems) {
  const list = openItems
    .map((item) => `- [${item.status}] ${item.content}`)
    .join('\n')

  return (
    'Your previous response stopped while open work items remain in the task list. ' +
    'This is not a completion point.\n\n' +
    'Open items:\n' +
    `${list}\n\n` +
    'Continue directly with the next actionable item. Do not write another progress summary. ' +
    'Update the task list with `todo_write` before ending again: mark finished items `completed`, ' +
    'and for any genuinely blocked item remove it from the list (or mark it `completed` with a ' +
    '`[blocked: <concrete reason>]` note) and state the blocker.'
  )
}

/**
 * Format a stop-guard closeout steer at the active continuation cap.
 *
 * @param {readonly { content: string, status: string }[]} openItems
 * @returns {string}
 */
export function formatStopCloseoutText(openItems) {
  const list = openItems
    .map((item) => `- [${item.status}] ${item.content}`)
    .join('\n')

  return (
    'The continuation limit for this turn has been reached while open items remain in the task list:\n' +
    `${list}\n\n` +
    'Finish every remaining item now and mark it `completed` in `todo_write`, or for any item that ' +
    'cannot be completed now, clear it from the list (or mark it `completed` with `[blocked: <reason>]`) ' +
    'and provide a concise final handoff explaining the blocker.'
  )
}

export const TODO_NUDGE_SUMMARY = 'todo-nudge'

const TODO_NUDGE_GUIDANCE =
  'An open task list has remained unchanged while work continued. Reconcile it with actual ' +
  'progress before proceeding when the list is still useful. Invoke `todo_write` with `todos` ' +
  'set to the full replacement array: mark finished items `completed` as soon as they finish, ' +
  'mark work currently underway `in_progress`, and leave later work `pending`. Rebuild the ' +
  'array when its items no longer match the task, or clear it with `todos: []` if tracking adds ' +
  'no value. Keep this maintenance note out of the response to the user.'

const TODO_NUDGE_PREFIX = [
  '<system-reminder>',
  TODO_NUDGE_GUIDANCE,
  '',
  'Current todo list:',
].join('\n')

const TODO_NUDGE_SUFFIX = '</system-reminder>'
const TODO_NUDGE_TRUNCATION_NOTICE =
  '[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]'

export const MIN_TODO_NUDGE_CHARS = [
  TODO_NUDGE_PREFIX,
  TODO_NUDGE_TRUNCATION_NOTICE,
  TODO_NUDGE_SUFFIX,
].join('\n').length

/**
 * Format a cache-safe, bounded mid-turn `<system-reminder>` snapshot of the current todo list.
 * Never includes timestamps, step counts, or session IDs.
 *
 * @param {readonly { content: string, status: string }[]} todos
 * @param {number} [maxChars]
 * @returns {string}
 */
export function formatTodoNudgeText(todos, maxChars = 8192) {
  const limit = Math.max(Number(maxChars) || 8192, MIN_TODO_NUDGE_CHARS)
  const lines = todos.map(
    (todo, index) => `${index + 1}. [${todo.status}] ${JSON.stringify(todo.content)}`,
  )
  const complete = [TODO_NUDGE_PREFIX, ...lines, TODO_NUDGE_SUFFIX].join('\n')
  if (complete.length <= limit) return complete

  const firstUnfinished = todos.findIndex((todo) => todo.status !== 'completed')
  const anchorIdx = firstUnfinished >= 0 ? firstUnfinished : 0
  const before = lines.slice(0, anchorIdx)
  const [anchor, ...after] = lines.slice(anchorIdx)
  const kept = []
  let chars = MIN_TODO_NUDGE_CHARS

  const take = (line, prepend = false) => {
    const lineChars = `\n${line}`.length
    if (chars + lineChars > limit) return false
    if (prepend) kept.unshift(line)
    else kept.push(line)
    chars += lineChars
    return true
  }

  if (anchor !== undefined && take(anchor)) {
    const adjacent = before.at(-1)
    if (adjacent !== undefined) {
      if (take(adjacent, true)) before.pop()
      else before.length = 0
    }
    for (const line of after) {
      if (!take(line)) break
    }
    for (const line of before.reverse()) {
      if (!take(line, true)) break
    }
  }

  return [TODO_NUDGE_PREFIX, ...kept, TODO_NUDGE_TRUNCATION_NOTICE, TODO_NUDGE_SUFFIX].join('\n')
}

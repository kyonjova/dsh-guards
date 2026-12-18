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

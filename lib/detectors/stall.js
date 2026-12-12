/**
 * Pure post-stream stall classifier implementing the 6-signature catalog,
 * structural false-positive gates, and continuation exemptions from
 * the guard contract.
 */

import { isTailQuotedOrFenced, maskFencesAndQuotes } from './loop.js'

export const STALL_SIGNATURES = Object.freeze({
  EATEN_CALL: 'eaten-call',
  STRAY_CLOSER: 'stray-closer',
  MARKER_ECHO: 'marker-echo',
  SILENT: 'silent',
  COLON: 'colon',
  INTENT_WITHOUT_ACTION: 'intent-without-action',
})

/**
 * Length-preserving dialect normalization for tool-call markup so trim offsets
 * remain valid against the original string.
 * @param {string} text
 * @returns {string}
 */
export function normalizeProtocolText(text) {
  return text
    .replace(/\uFF0F/g, '/')   // fullwidth solidus ／
    .replace(/\uFF5C/g, '|')   // fullwidth vertical bar ｜
    .replace(/\uFF1C/g, '<')   // fullwidth less-than ＜
    .replace(/\uFF1E/g, '>')   // fullwidth greater-than ＞
    .replace(/\u2581/g, ' ')   // sentencepiece space ▁
}

// End-anchored stranded tool-call chains (matched on normalized text).
const EATEN_CALL_TAIL_PATTERNS = [
  /<tool_call\b[\s\S]{0,4000}<\/tool_call>\s*$/i,
  /<function_calls?\b[\s\S]{0,4000}<\/function_calls?>\s*$/i,
  /<invoke\b[\s\S]{0,4000}<\/invoke>\s*$/i,
  /<antml:function_calls\b[\s\S]{0,4000}<\/antml:function_calls>\s*$/i,
  /<\|DSML\|function_calls\b[\s\S]{0,4000}<\/\|DSML\|function_calls>\s*$/i,
  /<\|tool_calls?_section_begin\|>[\s\S]{0,4000}<\|tool_calls?_section_end\|>\s*$/i,
  /<\|tool_call_begin\|>[\s\S]{0,4000}<\|tool_call_end\|>\s*$/i,
  /<tool_call>\s*\{[\s\S]{0,2000}$/i,
  /<\|DSML\|invoke\b[\s\S]{0,2000}$/i,
]

// End-anchored stray closing markup tags that are not valid final prose.
const STRAY_CLOSER_TAIL_RE =
  /(?:<\/(?:tool_call|tool_use|function_calls?|invoke|parameter|antml:invoke|antml:function_calls|thought|thinking|reasoning|assistant|\|DSML\|function_calls|\|DSML\|invoke)>|<\|(?:tool_call_end|tool_calls?_section_end|eot_id|im_end|end_of_turn|end_of_sentence)\|>)\s*$/i

// Standalone harness reminder markers on their own line (outside fences).
const MARKER_ECHO_LINE_RE =
  /^[ \t]*<\/?(?:system-reminder|system_reminder|guard-steer|dsh-reminder|tool_response|tool_result)>[ \t]*$/im

// Lead-in prose declaring an immediate action the model is about to execute itself.
const INTENT_ACTION_RE =
  /^(?:(?:ok|okay|alright|now|next|first|then|great|sure|good|understood|got it|wait|actually|let's see)[,.\-—:\s]+)*(?:let me|let's|i(?:'ll| will| am going to|'m going to)|now i(?:'ll| will))\s+(?:first\s+|now\s+|quickly\s+|go ahead and\s+|start by\s+|begin by\s+)?(?:check|read|inspect|run|open|look(?:\s+at|\s+into|\s+for)?|search|find|grep|edit|update|modify|fix|verify|test|write|create|list|fetch|examine|review|investigate|trace|query|compare|analyze|audit|install|build|deploy|restart|pull|push|commit)\b/i

/**
 * Check whether an offset in `text` falls inside inline backticks on its line.
 * @param {string} text
 * @param {number} index
 * @returns {boolean}
 */
function isInsideInlineBackticks(text, index) {
  const lineStart = text.lastIndexOf('\n', index) + 1
  const prefix = text.slice(lineStart, index)
  let ticks = 0
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] === '`') ticks++
  }
  return ticks % 2 === 1
}

/**
 * Check whether the match at `index` is wrapped in quotes (e.g. explaining the detector).
 */
function isQuotedMatch(text, index) {
  if (isInsideInlineBackticks(text, index)) return true
  const prev = index > 0 ? text[index - 1] : ''
  if (prev === '`' || prev === '"' || prev === "'" || prev === '“') return true
  return false
}

/**
 * Check whether the text ends inside or immediately on a fenced code block closing line.
 */
function endsWithCodeFence(text) {
  const trimmed = text.trimEnd()
  if (isTailQuotedOrFenced(trimmed)) return true
  const lastLine = trimmed.split('\n').pop()?.trim() ?? ''
  return /^(`{3,}|~{3,})$/.test(lastLine)
}

function detectEatenCall(rawText, channel) {
  if (!rawText || !rawText.trim()) return null
  if (endsWithCodeFence(rawText)) return null
  const masked = maskFencesAndQuotes(rawText)
  const norm = normalizeProtocolText(masked)
  const trimmedNorm = norm.trimEnd()

  for (const re of EATEN_CALL_TAIL_PATTERNS) {
    const m = re.exec(trimmedNorm)
    if (m && !isQuotedMatch(rawText, m.index)) {
      return {
        signature: STALL_SIGNATURES.EATEN_CALL,
        channel,
        trimAt: m.index,
        detail: `stranded tool-call markup at end of ${channel}`,
      }
    }
  }
  return null
}

function detectStrayCloser(rawText) {
  if (!rawText || !rawText.trim()) return null
  if (endsWithCodeFence(rawText)) return null
  const masked = maskFencesAndQuotes(rawText)
  const norm = normalizeProtocolText(masked).trimEnd()
  const m = STRAY_CLOSER_TAIL_RE.exec(norm)
  if (m && !isQuotedMatch(rawText, m.index)) {
    return {
      signature: STALL_SIGNATURES.STRAY_CLOSER,
      channel: 'text',
      trimAt: m.index,
      detail: `stray closing tag "${m[0].trim()}" at end of text`,
    }
  }
  return null
}

function detectMarkerEcho(rawText) {
  if (!rawText || !rawText.trim()) return null
  const masked = maskFencesAndQuotes(rawText)
  const m = MARKER_ECHO_LINE_RE.exec(masked)
  if (m) {
    return {
      signature: STALL_SIGNATURES.MARKER_ECHO,
      channel: 'text',
      trimAt: m.index,
      detail: `standalone harness marker "${m[0].trim()}" emitted`,
    }
  }
  return null
}

function detectColonTail(rawText) {
  const trimmed = rawText.trimEnd()
  if (trimmed.length < 20) return null
  if (endsWithCodeFence(trimmed)) return null

  const lastLine = trimmed.split('\n').pop() ?? ''
  const trimmedLine = lastLine.trim()
  if (!trimmedLine.endsWith(':')) return null
  // Ignore blockquotes, markdown tables, URLs, timestamps, headings, or single-token keys.
  if (trimmedLine.startsWith('>') || trimmedLine.startsWith('|') || trimmedLine.startsWith('#')) return null
  if (/https?:\/\/\S+:$/.test(trimmedLine)) return null
  if (/\d{1,2}:\d{2}:?$/.test(trimmedLine)) return null
  if (trimmedLine.split(/\s+/).length < 3) return null
  if (isInsideInlineBackticks(trimmed, trimmed.length - 1)) return null

  return {
    signature: STALL_SIGNATURES.COLON,
    channel: 'text',
    trimAt: trimmed.length - 1,
    detail: 'final prose line ends with trailing colon',
  }
}

function detectIntentWithoutAction(rawText) {
  const trimmed = rawText.trimEnd()
  if (!trimmed) return null
  if (endsWithCodeFence(trimmed)) return null

  const masked = maskFencesAndQuotes(trimmed).trimEnd()
  if (!masked) return null

  // Extract the final paragraph / sentence.
  const lines = masked.split('\n').map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0) return null
  const lastLine = lines[lines.length - 1]
  // Questions or offers asking the user are not stalls.
  if (lastLine.endsWith('?')) return null
  // Quoted prose is not a stall.
  if (/^["'“‘`>]/.test(lastLine)) return null

  // Split into sentences and inspect the final sentence.
  const sentences = lastLine.split(/(?<=[.!])\s+/).map((s) => s.trim()).filter(Boolean)
  const finalSentence = sentences[sentences.length - 1] ?? lastLine
  if (finalSentence.endsWith('?') || /^["'“‘`]/.test(finalSentence)) return null
  // Exclude sentences that are conditional offers or legitimate waits for async jobs.
  if (/^let me know\b/i.test(finalSentence)) return null
  if (/\bif you(?:'d| would| want| like| prefer)\b/i.test(finalSentence)) return null
  if (/\b(?:when|once|after|as soon as)\b.+\b(?:finish(?:es)?|complete[sd]?|return[s]?|arrive[s]?|is done|is ready|settle[s]?|respond[s]?|run[s]?)\b/i.test(finalSentence)) return null

  if (INTENT_ACTION_RE.test(finalSentence)) {
    return {
      signature: STALL_SIGNATURES.INTENT_WITHOUT_ACTION,
      channel: 'text',
      trimAt: null,
      detail: `final sentence states unexecuted action intent: "${finalSentence.slice(0, 80)}"`,
    }
  }
  return null
}

/**
 * Classify a completed model step for premature stall signatures.
 *
 * @param {{
 *   finishReason?: string,
 *   text?: string,
 *   reasoning?: string,
 *   hadToolCall?: boolean,
 *   hadError?: boolean,
 *   hadAbort?: boolean,
 *   isCompactionSummary?: boolean,
 *   isContinuationStep?: boolean,
 * }} input
 */
export function classifyStall(input) {
  const {
    finishReason,
    text = '',
    reasoning = '',
    hadToolCall = false,
    hadError = false,
    hadAbort = false,
    isCompactionSummary = false,
    isContinuationStep = false,
  } = input

  if (finishReason !== 'stop') return null
  if (hadError || hadAbort || isCompactionSummary) return null

  // 1. Markup-family checks (never exempt on continuation steps).
  const eatenText = detectEatenCall(text, 'text')
  if (eatenText) return eatenText

  if (!text.trim() && !hadToolCall && reasoning.trim()) {
    const eatenReasoning = detectEatenCall(reasoning, 'reasoning')
    if (eatenReasoning) return eatenReasoning
  }

  const strayCloser = detectStrayCloser(text)
  if (strayCloser) return strayCloser

  const markerEcho = detectMarkerEcho(text)
  if (markerEcho) return markerEcho

  // 2. Silent turn (reasoning-only or empty with no tool call).
  if (!hadToolCall && text.trim().length === 0) {
    return {
      signature: STALL_SIGNATURES.SILENT,
      channel: reasoning.trim().length > 0 ? 'reasoning' : 'text',
      trimAt: null,
      detail: reasoning.trim().length > 0 ? 'reasoning-only stop with no text or tool call' : 'empty stop with no text or tool call',
    }
  }

  // 3. Ambiguous prose-tail checks (exempt on post-compaction continuation steps and tool-call steps).
  if (isContinuationStep || hadToolCall) return null

  const colon = detectColonTail(text)
  if (colon) return colon

  const intent = detectIntentWithoutAction(text)
  if (intent) return intent

  return null
}

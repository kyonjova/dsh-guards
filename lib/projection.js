/**
 * Pure `SessionMessageProjection` (`plugin:dsh-guards/trim`) and second-strike
 * ramp-repair planner implementing Sections 5.4, 5.5, and 6.4 of
 * the guard design.
 *
 * Key DSH invariants honored:
 * - Stored `assistant/message` events stay immutable and verbatim on disk.
 * - Committed via `appendPluginRecord(session, 'plugin:dsh-guards/trim', ...)`
 *   so records carry `ignorable: true` and sessions remain restorable by
 *   `dsh-cleaner` or profiles without `dsh-guards` loaded.
 * - Projected messages never emit empty `content: []` and strip adapter-private
 *   `source.replayState` whenever blocks change so replay envelopes cannot
 *   disagree with projected content.
 */

export const TRIM_RECORD_TYPE = 'plugin:dsh-guards/trim'

const EMPTY_PLACEHOLDER_TEXT = '<truncated by dsh-guards>'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeSafeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  if (Object.isFrozen(value)) return value
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item)
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return Object.freeze(value)
}

/**
 * Strip adapter-private `replayState` from a model message source when blocks
 * have been trimmed or dropped.
 */
function stripReplayState(source) {
  if (!source || typeof source !== 'object' || !('replayState' in source)) {
    return source
  }
  const { replayState: _removed, ...rest } = source
  return rest
}

/**
 * Apply one trim or reasoning-drop target to an assistant message immutably.
 *
 * @param {any} message
 * @param {{ seq: number, op: 'trim-channel' | 'drop-reasoning', channel?: 'text' | 'reasoning', trimAt?: number }} target
 * @returns {any}
 */
export function applyTrimTargetToMessage(message, target) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  let nextBlocks

  if (target.op === 'drop-reasoning') {
    nextBlocks = blocks.filter((b) => b && b.type !== 'reasoning')
  } else if (target.op === 'trim-channel') {
    const channel = target.channel
    const trimAt = target.trimAt
    let offset = 0
    nextBlocks = []
    for (const block of blocks) {
      if (!block || block.type !== channel || typeof block.text !== 'string') {
        nextBlocks.push(block)
        continue
      }
      const len = block.text.length
      if (offset >= trimAt) {
        // Past trim offset: drop remaining blocks of this channel.
        offset += len
        continue
      }
      if (offset + len <= trimAt) {
        nextBlocks.push(block)
        offset += len
        continue
      }
      // Straddles trimAt: keep clean prefix only.
      const keep = block.text.slice(0, trimAt - offset).trimEnd()
      if (keep.length > 0) {
        nextBlocks.push({ ...block, text: keep })
      }
      offset += len
    }
  } else {
    throw new Error(`${TRIM_RECORD_TYPE}: unsupported op "${target.op}"`)
  }

  // Never emit `content: []` for an assistant message on the wire (providers reject empty assistant turns).
  if (nextBlocks.length === 0) {
    nextBlocks = [{ type: 'text', text: EMPTY_PLACEHOLDER_TEXT }]
  }

  return deepFreeze({
    ...message,
    source: stripReplayState(message.source),
    content: nextBlocks,
  })
}

/**
 * Pure `SessionMessageProjection` definition registered via
 * `ctx.sessions.registerMessageProjection(guardTrimProjection)`.
 */
export const guardTrimProjection = {
  type: TRIM_RECORD_TYPE,
  project(event, context) {
    const data = event?.data
    if (!isRecord(data) || !Array.isArray(data.targets) || data.targets.length === 0) {
      throw new Error(`${TRIM_RECORD_TYPE}: data must contain a non-empty targets array`)
    }

    const nodes = new Set(context.nodes)
    const updates = new Map()

    for (const target of data.targets) {
      if (!isRecord(target) || !isNonNegativeSafeInt(target.seq)) {
        throw new Error(`${TRIM_RECORD_TYPE}: each target must carry a non-negative integer seq`)
      }
      const seq = target.seq
      if (updates.has(seq)) {
        throw new Error(`${TRIM_RECORD_TYPE}: duplicate target seq ${seq}`)
      }
      if (!nodes.has(seq)) {
        // Surface node was already shadowed by compaction; skip gracefully so replay stays resilient.
        continue
      }
      const source = context.events[seq - context.baseSeq]
      if (!source || source.type !== 'assistant/message') {
        throw new Error(`${TRIM_RECORD_TYPE}: target seq ${seq} is not an assistant/message`)
      }

      if (target.op === 'trim-channel') {
        if (target.channel !== 'text' && target.channel !== 'reasoning') {
          throw new Error(`${TRIM_RECORD_TYPE}: invalid channel "${target.channel}"`)
        }
        if (!isNonNegativeSafeInt(target.trimAt)) {
          throw new Error(`${TRIM_RECORD_TYPE}: trimAt must be a non-negative safe integer`)
        }
      } else if (target.op !== 'drop-reasoning') {
        throw new Error(`${TRIM_RECORD_TYPE}: invalid op "${target.op}"`)
      }

      const currentMsg = context.messages.get(seq) ?? source.data.message
      updates.set(seq, applyTrimTargetToMessage(currentMsg, target))
    }

    return updates
  },
}

/**
 * Escape a literal string for use inside a RegExp.
 */
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Find the start offset of the first run of at least `minCopies` copies of
 * `repeatedUnit` separated by optional whitespace inside `text`.
 *
 * @param {string} text
 * @param {string} repeatedUnit
 * @param {number} [minCopies]
 * @returns {number} Start character offset, or `-1` if no run is found.
 */
export function findRepeatedUnitRunStart(text, repeatedUnit, minCopies = 4) {
  if (!text || !repeatedUnit) return -1
  const unit = repeatedUnit.trim()
  if (unit.length < 2) return -1

  // Build whitespace-tolerant unit pattern so copies separated by newlines/spaces match.
  const parts = unit.split(/\s+/).filter(Boolean).map(escapeRegExp)
  if (parts.length === 0) return -1
  const unitPattern = parts.join('\\s+')
  const runRe = new RegExp(`(?:${unitPattern})(?:\\s*(?:${unitPattern})){${Math.max(1, minCopies - 1)},}`, 'i')
  const match = runRe.exec(text)
  return match ? match.index : -1
}

/**
 * Plan second-strike ramp repair across reasoning parts of the current turn
 * (the guard contract):
 *
 * 1. Walk current-turn assistant messages oldest-first.
 * 2. Locate the first reasoning part containing a run of >= 4 whitespace-separated
 *    copies of `repeatedUnit`.
 * 3. Trim that message's reasoning channel at `runStart`.
 * 4. Drop reasoning from every later assistant message in the turn while keeping
 *    text parts and tool calls intact.
 *
 * @param {readonly { seq: number, step: number, reasoningOffset?: number, reasoning: string }[]} turnAssistants
 * @param {string | undefined} repeatedUnit
 * @param {number} [minCopies]
 * @returns {{ repaired: boolean, targets: any[], rampSeq?: number, trimAt?: number }}
 */
export function planRampRepair(turnAssistants, repeatedUnit, minCopies = 4) {
  if (!Array.isArray(turnAssistants) || turnAssistants.length === 0 || !repeatedUnit) {
    return { repaired: false, targets: [] }
  }

  let rampIdx = -1
  let rampTrimAt = -1

  for (let i = 0; i < turnAssistants.length; i++) {
    const entry = turnAssistants[i]
    if (!entry || !entry.reasoning) continue
    const pos = findRepeatedUnitRunStart(entry.reasoning, repeatedUnit, minCopies)
    if (pos !== -1) {
      rampIdx = i
      rampTrimAt = (entry.reasoningOffset ?? 0) + pos
      break
    }
  }

  if (rampIdx === -1) {
    return { repaired: false, targets: [] }
  }

  const targets = [
    {
      seq: turnAssistants[rampIdx].seq,
      op: 'trim-channel',
      channel: 'reasoning',
      trimAt: rampTrimAt,
    },
  ]

  for (let i = rampIdx + 1; i < turnAssistants.length; i++) {
    const later = turnAssistants[i]
    if (later && later.reasoning && later.reasoning.length > 0) {
      targets.push({
        seq: later.seq,
        op: 'drop-reasoning',
      })
    }
  }

  return {
    repaired: true,
    targets,
    rampSeq: turnAssistants[rampIdx].seq,
    trimAt: rampTrimAt,
  }
}

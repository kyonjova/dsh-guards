#!/usr/bin/env node
/**
 * Offline transcript calibration harness for `dsh-guards`.
 *
 * Replays stored DSH `session.v4.jsonl.zstd` (and `.jsonl`) logs through the
 * live loop and stall detectors to measure hit rates and inspect potential
 * false positives before turning off `observeOnly`.
 *
 * Usage:
 *   node bin/calibrate.js [--dir ~/.dsh/sessions] [--limit 200] [--show 20] [--json]
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createTurnActionTracker } from '../lib/detectors/action.js'
import { createStreamLoopDetectors } from '../lib/detectors/loop.js'
import { createReasoningBudgetDetector, estimateReasoningTokens } from '../lib/detectors/reasoning.js'
import { classifyStall } from '../lib/detectors/stall.js'
import { DEFAULT_CONFIG } from '../lib/config.js'
import { extractAssistantFinishKind, extractBlockText } from '../lib/state.js'

export function parseArgs(argv) {
  const opts = {
    dir: path.join(os.homedir(), '.dsh', 'sessions'),
    limit: Infinity,
    show: 25,
    json: false,
    failOnHit: false,
    reasoningBudgetTokens: DEFAULT_CONFIG.budgets.reasoningBudgetTokens,
    reasoningTimeBudgetMs: DEFAULT_CONFIG.budgets.reasoningTimeBudgetMs,
  }
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dir' && argv[i + 1]) opts.dir = argv[++i]
    else if (arg === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i])
    else if (arg === '--show' && argv[i + 1]) opts.show = Number(argv[++i])
    else if (arg === '--json') opts.json = true
    else if (arg === '--fail-on-hit') opts.failOnHit = true
    else if (arg === '--reasoning-budget-tokens' && argv[i + 1]) {
      opts.reasoningBudgetTokens = Number(argv[++i])
    } else if (arg === '--reasoning-time-ms' && argv[i + 1]) {
      opts.reasoningTimeBudgetMs = Number(argv[++i])
    }
  }
  if (!Number.isInteger(opts.reasoningBudgetTokens) || opts.reasoningBudgetTokens < 1) {
    throw new Error('--reasoning-budget-tokens must be an integer >= 1')
  }
  if (!Number.isInteger(opts.reasoningTimeBudgetMs) || opts.reasoningTimeBudgetMs < 0) {
    throw new Error('--reasoning-time-ms must be an integer >= 0')
  }
  return opts
}

function findSessionFiles(rootDir) {
  const results = []
  if (!fs.existsSync(rootDir)) return results
  const stack = [rootDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        stack.push(full)
      } else if (
        ent.isFile() &&
        (ent.name.endsWith('.jsonl.zstd') || ent.name.endsWith('.jsonl.zst') || ent.name.endsWith('.jsonl'))
      ) {
        results.push(full)
      }
    }
  }
  return results.sort()
}

function readSessionText(filePath) {
  const raw = fs.readFileSync(filePath)
  if (filePath.endsWith('.jsonl')) return raw.toString('utf8')
  if (typeof zlib.zstdDecompressSync === 'function') {
    return zlib.zstdDecompressSync(raw).toString('utf8')
  }
  return execFileSync('zstd', ['-dc', filePath], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
}

function feedDeltas(detector, parts) {
  let count = 0
  if (!Array.isArray(parts)) return { hit: null, count }
  for (const d of parts) {
    if (typeof d !== 'string' || !d) continue
    count++
    const hit = detector.push(d)
    if (hit) return { hit, count }
  }
  return { hit: null, count }
}

function sliceString(str, sliceSize = 16) {
  const parts = []
  for (let off = 0; off < str.length; off += sliceSize) {
    parts.push(str.slice(off, off + sliceSize))
  }
  return parts
}

/**
 * Replay a compact DSH v4 `AssistantStreamRecord[]` through `createStreamLoopDetectors()`.
 * Stored records use `chunk`, `text-chunks` (`texts`), `reasoning-chunks` (`texts`),
 * and `tool-call-chunks` (`args`).
 */
export function replayCompactStream(stream) {
  if (!Array.isArray(stream) || stream.length === 0) return { hit: null, sawFinish: false, replayedDeltas: 0 }
  const detectors = createStreamLoopDetectors()
  let sawFinish = false
  let firstHit = null
  let replayedDeltas = 0

  for (const rec of stream) {
    if (!rec || typeof rec !== 'object') continue

    if (rec.type === 'chunk' && rec.chunk && typeof rec.chunk === 'object') {
      const c = rec.chunk
      if (c.type === 'finish') {
        sawFinish = true
        continue
      }
      if (firstHit) continue
      const step =
        c.type === 'text-delta'
          ? feedDeltas(detectors.text, [c.text])
          : c.type === 'reasoning-delta'
            ? feedDeltas(detectors.reasoning, [c.text])
            : c.type === 'tool-call-delta'
              ? feedDeltas(detectors.forToolCall(c.index ?? 0), [c.argumentsDelta])
              : null
      if (step) {
        replayedDeltas += step.count
        if (step.hit) firstHit = step.hit
      }
      continue
    }

    if (firstHit) continue

    const step =
      rec.type === 'text-chunks'
        ? feedDeltas(detectors.text, rec.texts)
        : rec.type === 'reasoning-chunks'
          ? feedDeltas(detectors.reasoning, rec.texts)
          : rec.type === 'tool-call-chunks'
            ? feedDeltas(detectors.forToolCall(rec.index ?? 0), rec.args)
            : null
    if (step) {
      replayedDeltas += step.count
      if (step.hit) firstHit = step.hit
    }
  }

  return { hit: firstHit, sawFinish, replayedDeltas }
}

/**
 * Fallback loop check directly against assembled `assistant/message` content blocks
 * when a stored log lacks embedded stream records, feeding 16-char slices.
 */
export function replayAssembledBlocks(blocks, sliceSize = 16) {
  if (!Array.isArray(blocks)) return null
  const detectors = createStreamLoopDetectors()
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (!b || typeof b !== 'object') continue
    const pair =
      b.type === 'text' && typeof b.text === 'string'
        ? [detectors.text, b.text]
        : b.type === 'reasoning' && typeof b.text === 'string'
          ? [detectors.reasoning, b.text]
          : b.type === 'tool-call' && typeof b.arguments === 'string'
            ? [detectors.forToolCall(i), b.arguments]
            : null
    if (!pair) continue
    const [det, content] = pair
    const { hit } = feedDeltas(det, sliceString(content, sliceSize))
    if (hit) return hit
    const fin = det.classify()
    if (fin) return fin
  }
  return null
}

/**
 * Replay one assistant message's reasoning through the reasoning-budget detector.
 * Uses stored stream timestamps for wall-clock replay when available; falls back
 * to assembled reasoning blocks (token budget only) when no stream is stored.
 */
export function replayReasoningBudget(stream, blocks, options = {}) {
  const budgetTokens = options.budgetTokens ?? DEFAULT_CONFIG.budgets.reasoningBudgetTokens
  const timeBudgetMs = options.timeBudgetMs ?? DEFAULT_CONFIG.budgets.reasoningTimeBudgetMs
  let clock = 0
  const detector = createReasoningBudgetDetector({
    budgetTokens,
    timeBudgetMs,
    nowFn: () => clock,
  })
  let hit = null
  let replayedDeltas = 0

  function pushDelta(text, time) {
    if (typeof text !== 'string' || text.length === 0) return
    if (typeof time === 'number' && Number.isFinite(time)) clock = time
    replayedDeltas++
    if (!hit) hit = detector.push(text)
  }

  if (Array.isArray(stream) && stream.length > 0) {
    for (const rec of stream) {
      if (!rec || typeof rec !== 'object') continue
      if (rec.type === 'reasoning-chunks' && Array.isArray(rec.texts)) {
        let t = typeof rec.time0 === 'number' && Number.isFinite(rec.time0) ? rec.time0 : clock
        for (let i = 0; i < rec.texts.length; i++) {
          if (i > 0 && Array.isArray(rec.dt) && typeof rec.dt[i - 1] === 'number') {
            t += rec.dt[i - 1]
          }
          pushDelta(rec.texts[i], t)
        }
      } else if (rec.type === 'chunk' && rec.chunk?.type === 'reasoning-delta') {
        pushDelta(rec.chunk.text, rec.time)
      }
    }
    if (replayedDeltas > 0) {
      return { hit, replayedDeltas, source: 'stream' }
    }
  }

  const reasoning = extractBlockText(blocks, 'reasoning')
  if (!reasoning) {
    return { hit: null, replayedDeltas: 0, source: 'none' }
  }
  const fallback = createReasoningBudgetDetector({
    budgetTokens,
    timeBudgetMs: 0,
    nowFn: () => 0,
  })
  let fallbackHit = null
  let fallbackDeltas = 0
  for (let off = 0; off < reasoning.length; off += 128) {
    fallbackDeltas++
    if (!fallbackHit) fallbackHit = fallback.push(reasoning.slice(off, off + 128))
  }
  return { hit: fallbackHit, replayedDeltas: fallbackDeltas, source: 'blocks' }
}

function snippet(str, maxLen = 140) {
  const clean = (str ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return '...' + clean.slice(clean.length - maxLen)
}

export function main(argv = process.argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (error) {
    console.error(`dsh-guards-calibrate: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
    return
  }
  const files = findSessionFiles(opts.dir).slice(0, opts.limit)

  const summary = {
    dir: opts.dir,
    sessionsScanned: 0,
    sessionsFailed: 0,
    assistantMessages: 0,
    toolResults: 0,
    loopHits: 0,
    stallHits: 0,
    reasoningHits: 0,
    actionHits: 0,
    noFinishStreams: 0,
    reasoningBudgetTokens: opts.reasoningBudgetTokens,
    reasoningTimeBudgetMs: opts.reasoningTimeBudgetMs,
    reasoningChars: 0,
    reasoningTokensEstimated: 0,
    reasoningHitTriggers: { tokens: 0, time: 0 },
    bySignature: {},
    samples: [],
  }

  const bump = (key) => {
    summary.bySignature[key] = (summary.bySignature[key] ?? 0) + 1
  }

  for (const file of files) {
    let text
    try {
      text = readSessionText(file)
    } catch {
      summary.sessionsFailed++
      continue
    }
    summary.sessionsScanned++

    const lines = text.split('\n')
    let sessionId = path.basename(path.dirname(file))
    let postCompaction = false
    let actionTracker = createTurnActionTracker()
    const toolCallsById = new Map()

    for (const line of lines) {
      if (!line.trim()) continue
      let ev
      try {
        ev = JSON.parse(line)
      } catch {
        continue
      }
      if (ev.type === 'session' && ev.id) {
        sessionId = ev.id
        continue
      }
      if (ev.type === 'turn/start') {
        actionTracker = createTurnActionTracker()
        toolCallsById.clear()
        continue
      }
      if (ev.type === 'compaction/summary') {
        postCompaction = true
        continue
      }
      if (ev.type === 'tool/call') {
        if (ev.data?.callId) {
          toolCallsById.set(ev.data.callId, {
            name: ev.data.name,
            arguments: ev.data.arguments,
          })
        }
        continue
      }
      if (ev.type === 'tool/result') {
        summary.toolResults++
        const callId = ev.data?.message?.toolCallId
        const call = callId ? toolCallsById.get(callId) : null
        if (call) {
          const resultText = extractBlockText(ev.data?.message?.content, 'text')
          const hit = actionTracker.record({
            toolName: call.name,
            args: call.arguments,
            resultText,
            isError: Boolean(ev.data?.message?.isError),
          })
          if (hit) {
            summary.actionHits++
            bump(`action/${hit.signature}`)
            if (summary.samples.length < opts.show) {
              summary.samples.push({
                guard: 'action',
                signature: hit.signature,
                channel: 'tool',
                sessionId,
                turn: ev.data?.turn ?? 0,
                step: ev.data?.step ?? 0,
                detail: hit.detail,
                tail: snippet(resultText, 100),
              })
            }
          }
        }
        continue
      }
      if (ev.type !== 'assistant/message') continue

      summary.assistantMessages++
      const turn = ev.data?.turn ?? 0
      const step = ev.data?.step ?? 0
      const blocks = ev.data?.message?.content ?? []
      const textOut = extractBlockText(blocks, 'text')
      const reasoningOut = extractBlockText(blocks, 'reasoning')
      const hadToolCall = blocks.some((b) => b && b.type === 'tool-call')
      const finishReason = extractAssistantFinishKind(ev)
      const interrupted = ev.data?.interrupted === true

      const { hit: streamHit, sawFinish, replayedDeltas } = replayCompactStream(ev.data?.stream)
      const loopHit = replayedDeltas > 0 ? streamHit : replayAssembledBlocks(blocks)

      if (reasoningOut.length > 0) {
        summary.reasoningChars += reasoningOut.length
        summary.reasoningTokensEstimated += estimateReasoningTokens(reasoningOut.length)
      }
      const reasoningReplay = replayReasoningBudget(ev.data?.stream, blocks, {
        budgetTokens: opts.reasoningBudgetTokens,
        timeBudgetMs: opts.reasoningTimeBudgetMs,
      })
      if (reasoningReplay.hit) {
        summary.reasoningHits++
        if (reasoningReplay.hit.trigger === 'time') summary.reasoningHitTriggers.time++
        else summary.reasoningHitTriggers.tokens++
        bump(`reasoning/${reasoningReplay.hit.signature}`)
        if (summary.samples.length < opts.show) {
          summary.samples.push({
            guard: 'reasoning',
            signature: reasoningReplay.hit.signature,
            channel: reasoningReplay.hit.channel,
            sessionId,
            turn,
            step,
            detail: reasoningReplay.hit.detail,
            tail: snippet(reasoningOut),
          })
        }
      }

      if (Array.isArray(ev.data?.stream) && ev.data.stream.length > 0 && !sawFinish && !interrupted) {
        summary.noFinishStreams++
        bump('liveness/stream-no-finish')
      }

      if (loopHit) {
        summary.loopHits++
        bump(`loop/${loopHit.signature}`)
        if (summary.samples.length < opts.show) {
          summary.samples.push({
            guard: 'loop',
            signature: loopHit.signature,
            channel: loopHit.channel,
            sessionId,
            turn,
            step,
            detail: loopHit.detail,
            tail: snippet(loopHit.channel === 'reasoning' ? reasoningOut : textOut),
          })
        }
      }

      const stallHit = classifyStall({
        finishReason,
        text: textOut,
        reasoning: reasoningOut,
        hadToolCall,
        hadError: false,
        hadAbort: interrupted,
        isCompactionSummary: false,
        isContinuationStep: postCompaction,
      })

      postCompaction = false

      if (stallHit) {
        summary.stallHits++
        bump(`stall/${stallHit.signature}`)
        if (summary.samples.length < opts.show) {
          summary.samples.push({
            guard: 'stall',
            signature: stallHit.signature,
            channel: stallHit.channel,
            sessionId,
            turn,
            step,
            detail: stallHit.detail,
            tail: snippet(stallHit.channel === 'reasoning' ? reasoningOut : textOut),
          })
        }
      }
    }
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
    if (
      opts.failOnHit &&
      summary.loopHits + summary.stallHits + summary.reasoningHits + summary.actionHits + summary.noFinishStreams >
        0
    ) {
      process.exitCode = 1
    }
    return
  }

  console.log(`dsh-guards offline calibration (${summary.dir})`)
  console.log(
    `Sessions: ${summary.sessionsScanned} scanned (${summary.sessionsFailed} unreadable) | ` +
      `Assistant messages: ${summary.assistantMessages} | Tool results: ${summary.toolResults}`,
  )
  console.log(
    `Hits: loop=${summary.loopHits}, stall=${summary.stallHits}, reasoning=${summary.reasoningHits}, ` +
      `action=${summary.actionHits}, no-finish=${summary.noFinishStreams}`,
  )
  console.log(
    `Reasoning budget: tokens>=${opts.reasoningBudgetTokens} or time>=${opts.reasoningTimeBudgetMs}ms ` +
      `(~${summary.reasoningTokensEstimated} est. tokens across ${summary.assistantMessages} assistant messages; ` +
      `hits by trigger: tokens=${summary.reasoningHitTriggers.tokens}, time=${summary.reasoningHitTriggers.time})`,
  )
  const sigEntries = Object.entries(summary.bySignature).sort((a, b) => b[1] - a[1])
  if (sigEntries.length > 0) {
    console.log('\nBy signature:')
    for (const [sig, count] of sigEntries) {
      console.log(`  ${sig}: ${count}`)
    }
  }
  if (summary.samples.length > 0) {
    console.log(`\nSample hits (first ${summary.samples.length}):`)
    for (const s of summary.samples) {
      console.log(`  [${s.guard}/${s.signature}] ${s.sessionId} T${s.turn}S${s.step} (${s.channel}) — ${s.detail}`)
      if (s.tail) console.log(`    tail: ${s.tail}`)
    }
  }
  if (
    opts.failOnHit &&
    summary.loopHits + summary.stallHits + summary.reasoningHits + summary.actionHits + summary.noFinishStreams > 0
  ) {
    process.exitCode = 1
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main()
}

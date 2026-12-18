import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseArgs,
  replayCompactStream,
  replayReasoningBudget,
} from '../bin/calibrate.js'
import { createStreamLoopDetectors } from '../lib/detectors/loop.js'

test('parseArgs accepts reasoning budget overrides and rejects invalid values', () => {
  const opts = parseArgs([
    'node',
    'calibrate.js',
    '--reasoning-budget-tokens',
    '12000',
    '--reasoning-time-ms',
    '0',
    '--show',
    '5',
  ])
  assert.equal(opts.reasoningBudgetTokens, 12000)
  assert.equal(opts.reasoningTimeBudgetMs, 0)
  assert.equal(opts.show, 5)
  assert.throws(() => parseArgs(['node', 'calibrate.js', '--reasoning-budget-tokens', '0']), />= 1/)
  assert.throws(() => parseArgs(['node', 'calibrate.js', '--reasoning-time-ms', '-1']), />= 0/)
})

test('compact and raw stream replay match live loop detection signatures', () => {
  const unit = 'Repeating loop sentence here. '
  const deltas = Array.from({ length: 8 }, () => unit)

  const live = createStreamLoopDetectors()
  let liveHit = null
  for (const text of deltas) {
    liveHit = liveHit ?? live.reasoning.push(text)
  }
  assert.ok(liveHit)

  const compactStream = [
    {
      type: 'reasoning-chunks',
      time0: 1000,
      index: 0,
      dt: Array.from({ length: deltas.length - 1 }, () => 10),
      texts: deltas,
    },
    { type: 'chunk', time: 1200, chunk: { type: 'finish', reason: { kind: 'stop' } } },
  ]
  const compact = replayCompactStream(compactStream)
  assert.ok(compact.hit)
  assert.equal(compact.sawFinish, true)
  assert.equal(compact.hit.signature, liveHit.signature)
  assert.equal(compact.hit.channel, liveHit.channel)

  const rawStream = deltas.map((text, i) => ({
    type: 'chunk',
    time: 1000 + i * 10,
    chunk: { type: 'reasoning-delta', index: 0, text },
  }))
  const raw = replayCompactStream(rawStream)
  assert.ok(raw.hit)
  assert.equal(raw.hit.signature, liveHit.signature)
})

test('reasoning replay fires on compact stream token budget', () => {
  const texts = Array.from({ length: 10 }, (_, i) => `distinct reasoning segment ${i} `.repeat(5))
  const stream = [
    {
      type: 'reasoning-chunks',
      time0: 1000,
      index: 0,
      dt: Array.from({ length: texts.length - 1 }, () => 10),
      texts,
    },
  ]
  const result = replayReasoningBudget(stream, [], { budgetTokens: 256, timeBudgetMs: 0 })
  assert.equal(result.source, 'stream')
  assert.equal(result.replayedDeltas, texts.length)
  assert.ok(result.hit)
  assert.equal(result.hit.signature, 'reasoning-runaway')
  assert.equal(result.hit.trigger, 'tokens')
})

test('reasoning replay uses compact stream timestamps for wall-clock budget', () => {
  const stream = [
    {
      type: 'reasoning-chunks',
      time0: 100_000,
      index: 0,
      dt: [600, 600, 600],
      texts: ['thought one', 'thought two', 'thought three', 'thought four'],
    },
  ]
  const result = replayReasoningBudget(stream, [], { budgetTokens: 16_000, timeBudgetMs: 1000 })
  assert.ok(result.hit)
  assert.equal(result.hit.trigger, 'time')
  assert.equal(result.hit.elapsedMs, 1200)
})

test('reasoning replay falls back to assembled reasoning blocks for token budget', () => {
  const blocks = [{ type: 'reasoning', text: 'x'.repeat(1100) }]
  const result = replayReasoningBudget(undefined, blocks, { budgetTokens: 256, timeBudgetMs: 1000 })
  assert.equal(result.source, 'blocks')
  assert.ok(result.hit)
  assert.equal(result.hit.trigger, 'tokens')

  const small = replayReasoningBudget(undefined, [{ type: 'reasoning', text: 'short thought' }], {
    budgetTokens: 256,
    timeBudgetMs: 0,
  })
  assert.equal(small.hit, null)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createReasoningBudgetDetector,
  estimateReasoningTokens,
  REASONING_SIGNATURES,
} from '../lib/detectors/reasoning.js'

test('estimateReasoningTokens uses ceil(chars / 4) and handles invalid counts', () => {
  assert.equal(estimateReasoningTokens(0), 0)
  assert.equal(estimateReasoningTokens(-5), 0)
  assert.equal(estimateReasoningTokens(Number.NaN), 0)
  assert.equal(estimateReasoningTokens(1), 1)
  assert.equal(estimateReasoningTokens(4), 1)
  assert.equal(estimateReasoningTokens(5), 2)
  assert.equal(estimateReasoningTokens(1024), 256)
})

test('reasoning budget detector fires once at the token threshold', () => {
  const det = createReasoningBudgetDetector({ budgetTokens: 256, timeBudgetMs: 0, nowFn: () => 1000 })
  let hit = null
  for (let i = 0; i < 7; i++) {
    hit = det.push('a'.repeat(128))
    assert.equal(hit, null)
  }
  // 8 * 128 = 1024 chars ~= 256 estimated tokens.
  hit = det.push('a'.repeat(128))
  assert.ok(hit)
  assert.equal(hit.guard, 'reasoning')
  assert.equal(hit.signature, REASONING_SIGNATURES.RUNAWAY)
  assert.equal(hit.channel, 'reasoning')
  assert.equal(hit.trigger, 'tokens')
  assert.equal(hit.tokenEstimate, 256)
  assert.equal(hit.reasoningChars, 1024)
  // One-shot per detector instance.
  assert.equal(det.push('more reasoning'), null)
})

test('reasoning budget detector fires on elapsed wall-clock budget', () => {
  let now = 10_000
  const det = createReasoningBudgetDetector({
    budgetTokens: 16_000,
    timeBudgetMs: 1000,
    nowFn: () => now,
  })
  assert.equal(det.push('first thought'), null)
  now += 999
  assert.equal(det.push('second thought'), null)
  now += 1
  const hit = det.push('third thought')
  assert.ok(hit)
  assert.equal(hit.trigger, 'time')
  assert.equal(hit.elapsedMs, 1000)
  assert.match(hit.detail, /wall-clock budget exceeded/)
})

test('reasoning budget detector with timeBudgetMs 0 disables wall-clock trigger', () => {
  let now = 0
  const det = createReasoningBudgetDetector({
    budgetTokens: 16_000,
    timeBudgetMs: 0,
    nowFn: () => now,
  })
  assert.equal(det.push('thought'), null)
  now += 10_000_000
  assert.equal(det.push('still thinking'), null)
})

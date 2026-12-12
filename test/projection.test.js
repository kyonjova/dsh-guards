import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyTrimTargetToMessage,
  findRepeatedUnitRunStart,
  guardTrimProjection,
  planRampRepair,
  TRIM_RECORD_TYPE,
} from '../lib/projection.js'
import { createInitialProjectionState, foldGuardsSessionEvent } from '../lib/state.js'

test('applyTrimTargetToMessage slices target channel, preserves other channels, and strips replayState', () => {
  const msg = {
    id: 'm1',
    role: 'assistant',
    source: { kind: 'model', provider: 'test-provider', model: 'glm', replayState: { response: { id: 'r1' } } },
    content: [
      { type: 'reasoning', text: 'Thinking cleanly.' },
      { type: 'text', text: 'Good prefix here. Loop loop loop loop' },
    ],
  }

  const trimmed = applyTrimTargetToMessage(msg, {
    seq: 5,
    op: 'trim-channel',
    channel: 'text',
    trimAt: 'Good prefix here.'.length,
  })

  assert.equal(trimmed.id, 'm1')
  assert.equal('replayState' in trimmed.source, false)
  assert.deepEqual(trimmed.content, [
    { type: 'reasoning', text: 'Thinking cleanly.' },
    { type: 'text', text: 'Good prefix here.' },
  ])
})

test('applyTrimTargetToMessage never emits empty content array', () => {
  const msg = {
    id: 'm2',
    role: 'assistant',
    source: { kind: 'model', provider: 'test-provider', model: 'glm' },
    content: [{ type: 'reasoning', text: 'loop loop loop loop' }],
  }
  const dropped = applyTrimTargetToMessage(msg, { seq: 6, op: 'drop-reasoning' })
  assert.deepEqual(dropped.content, [{ type: 'text', text: '<truncated by dsh-guards>' }])
})

test('guardTrimProjection projects assistant/message and skips already-shadowed seqs', () => {
  const assistantEvent = {
    type: 'assistant/message',
    seq: 2,
    data: {
      message: {
        id: 'm3',
        role: 'assistant',
        source: { kind: 'model', provider: 'test-provider', model: 'glm' },
        content: [{ type: 'text', text: 'Here is the plan:' }],
      },
    },
  }

  const context = {
    nodes: [2],
    baseSeq: 0,
    events: [{ type: 'turn/start' }, { type: 'step/start' }, assistantEvent],
    messages: new Map(),
  }

  const result = guardTrimProjection.project(
    {
      type: TRIM_RECORD_TYPE,
      data: {
        targets: [
          { seq: 2, op: 'trim-channel', channel: 'text', trimAt: 'Here is the plan'.length },
          { seq: 1, op: 'drop-reasoning' }, // shadowed / not in nodes -> skipped gracefully
        ],
      },
    },
    context,
  )

  assert.equal(result.size, 1)
  assert.deepEqual(result.get(2).content, [{ type: 'text', text: 'Here is the plan' }])
})

test('planRampRepair finds earliest >=4-copy ramp in turn reasoning and drops later reasoning only', () => {
  const unit = 'let me recheck'
  assert.equal(
    findRepeatedUnitRunStart('Normal start. let me recheck let me recheck\nlet me recheck let me recheck', unit, 4),
    'Normal start. '.length,
  )

  const turnAssistants = [
    { seq: 10, step: 1, reasoning: 'Clean first step reasoning.' },
    { seq: 14, step: 2, reasoning: 'Initial thought. let me recheck let me recheck let me recheck let me recheck' },
    { seq: 18, step: 3, reasoning: 'More poisoned reasoning with let me recheck again.' },
    { seq: 22, step: 4, reasoning: 'Still ramping let me recheck.' },
  ]

  const plan = planRampRepair(turnAssistants, unit, 4)
  assert.equal(plan.repaired, true)
  assert.equal(plan.rampSeq, 14)
  assert.equal(plan.trimAt, 'Initial thought. '.length)
  assert.deepEqual(plan.targets, [
    { seq: 14, op: 'trim-channel', channel: 'reasoning', trimAt: 'Initial thought. '.length },
    { seq: 18, op: 'drop-reasoning' },
    { seq: 22, op: 'drop-reasoning' },
  ])
})

test('turnAssistants bounds persisted reasoning tails while preserving exact ramp trimAt offsets (Q3/S6)', () => {
  let state = createInitialProjectionState()
  state = foldGuardsSessionEvent(state, { type: 'turn/start', seq: 1, data: { turn: 1 } })

  const prefix = 'A'.repeat(18000)
  const unit = 'let me recheck'
  const rampTail = ' preamble. ' + `${unit} `.repeat(5)
  const fullReasoning = prefix + rampTail

  for (let i = 0; i < 80; i++) {
    state = foldGuardsSessionEvent(state, {
      type: 'assistant/message',
      seq: 10 + i,
      data: {
        turn: 1,
        step: i + 1,
        message: {
          role: 'assistant',
          content: [{ type: 'reasoning', text: i === 70 ? fullReasoning : i === 79 ? 'C'.repeat(125_000) : 'B'.repeat(20000) }],
        },
      },
    })
  }

  assert.equal(state.turnAssistants.length, 64)
  for (const entry of state.turnAssistants) {
    assert.ok(entry.reasoning.length <= 2800)
  }
  assert.ok(state.lastAssistant.reasoning.length <= 4096)
  const fullRowBytes = Buffer.byteLength(JSON.stringify(state), 'utf8')
  assert.ok(fullRowBytes < 220_000, `expected bounded full checkpoint row, got ${fullRowBytes} bytes`)

  const plan = planRampRepair(state.turnAssistants, unit, 4)
  assert.equal(plan.repaired, true)
  assert.equal(plan.rampSeq, 80)
  assert.equal(plan.trimAt, (prefix + ' preamble. ').length)
})

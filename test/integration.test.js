import test from 'node:test'
import assert from 'node:assert/strict'
import { createActionGuardHandler } from '../lib/action-guard.js'
import { resolveConfig } from '../lib/config.js'
import { TRIM_RECORD_TYPE } from '../lib/projection.js'
import { createGuardsCommandDefinition } from '../lib/commands.js'
import {
  CONFIG_RECORD_TYPE,
  createInitialProjectionState,
  createTurnRuntimeState,
  EVENT_RECORD_TYPE,
  foldGuardsSessionEvent,
} from '../lib/state.js'
import { createStreamGuardHandler, STREAM_NO_FINISH_CODE } from '../lib/stream-guard.js'
import { createTurnGuardHandlers } from '../lib/turn-guard.js'

function createMockHarness(rawConfig = {}, harnessOptions = {}) {
  const config = resolveConfig(rawConfig)
  const isLoopRequest = harnessOptions.isAgentLoopRequest ?? (() => true)
  const nowFn = harnessOptions.nowFn
  let projState = createInitialProjectionState()
  const pluginRecords = []
  const steers = []
  let compactionCalls = 0
  let seq = 0

  const session = { id: 'session-test-1' }
  const agent = {
    id: 'session-test-1',
    session,
    steer(msg) {
      steers.push(msg)
    },
  }

  function emitSessionEvent(type, data) {
    const ev = { type, seq: seq++, time: Date.now(), data }
    projState = foldGuardsSessionEvent(projState, ev)
    return ev
  }

  function appendPluginRecord(_sess, type, data) {
    const ev = { type, seq: seq++, time: Date.now(), ignorable: true, data }
    pluginRecords.push(ev)
    projState = foldGuardsSessionEvent(projState, ev)
    return ev.seq
  }

  const turnStates = new Map()
  function getTurnState(_ag, turn) {
    let s = turnStates.get(agent.id)
    if (!s || (turn > 0 && s.turn !== turn)) {
      s = createTurnRuntimeState(turn, config.budgets)
      turnStates.set(agent.id, s)
    }
    return s
  }

  const streamHandler = createStreamGuardHandler({
    config,
    getAgent: () => agent,
    getProjectionState: () => projState,
    getTurnState,
    isAgentLoopRequest: isLoopRequest,
    appendPluginRecord,
    nowFn,
  })

  const turnHandlers = createTurnGuardHandlers({
    config,
    getProjectionState: () => projState,
    getTurnState,
    getCompaction: () => ({
      async compactIfNeeded() {
        compactionCalls++
        emitSessionEvent('compaction/summary', {})
        return { compactionId: `cmp-${compactionCalls}` }
      },
    }),
    getGoals: () => undefined,
    createUserMessage: (input) => ({ role: 'user', id: `msg-${steers.length + 1}`, ...input }),
    appendPluginRecord,
    delayFn: async () => true,
    nowFn,
  })

  const command = createGuardsCommandDefinition({
    config,
    getProjectionState: () => projState,
    getExistingTurnState: () => turnStates.get(agent.id) ?? null,
    appendPluginRecord,
  })

  const actionHandler = createActionGuardHandler({
    config,
    getProjectionState: () => projState,
    getTurnState,
    createUserMessage: (input) => ({ role: 'user', id: `msg-act-${Date.now()}`, ...input }),
    appendPluginRecord,
  })

  return {
    config,
    agent,
    steers,
    pluginRecords,
    emitSessionEvent,
    streamHandler,
    turnHandlers,
    actionHandler,
    command,
    getCompactionCalls: () => compactionCalls,
    getTurnState: () => turnStates.get(agent.id),
    getProjState: () => projState,
  }
}

async function collect(iterable) {
  const out = []
  for await (const item of iterable) out.push(item)
  return out
}

function reasoningChunks(count, chunkSize = 128) {
  const words = [
    'analysis', 'configuration', 'deployment', 'verification', 'telemetry', 'runtime',
    'schema', 'session', 'module', 'handler', 'queue', 'parser', 'network', 'storage',
    'policy', 'budget', 'state', 'history', 'protocol', 'request',
  ]
  const out = []
  for (let i = 0; i < count; i++) {
    let text = `Consideration ${i}: `
    let j = i * 5 + 1
    while (text.length < chunkSize) {
      text += `${words[(j * 7 + i) % words.length]}_${j} `
      j += 1
    }
    out.push(text.slice(0, chunkSize))
  }
  return out
}

test('observeOnly: true logs loop detection without cutting stream or steering', async () => {
  const h = createMockHarness({ observeOnly: true })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const unit = 'Repeating loop sentence here. '
  async function* upstream() {
    for (let i = 0; i < 8; i++) {
      yield { type: 'text-delta', index: 0, text: unit }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  const chunks = await collect(h.streamHandler({}, () => upstream()))
  assert.equal(chunks.length, 9) // All chunks passed untouched
  assert.equal(h.steers.length, 0)
  const ev = h.pluginRecords.find((r) => r.type === EVENT_RECORD_TYPE)
  assert.ok(ev)
  assert.equal(ev.data.guard, 'loop')
  assert.equal(ev.data.action, 'observe')
})

test('active loop guard cuts mid-stream and escalates: steer (1-2) -> compact (3,6) -> halt (9)', async () => {
  const h = createMockHarness({ observeOnly: false })
  h.emitSessionEvent('turn/start', { turn: 1 })

  const unit = 'Stuck in a verbatim loop phrase! '
  const abortController = new AbortController()

  for (let step = 1; step <= 9; step++) {
    h.emitSessionEvent('step/start', { turn: 1, step })

    async function* loopingUpstream() {
      for (let i = 0; i < 12; i++) {
        yield { type: 'text-delta', index: 0, text: unit }
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }

    const chunks = await collect(h.streamHandler({}, () => loopingUpstream()))
    const lastChunk = chunks[chunks.length - 1]
    assert.equal(lastChunk.type, 'finish')
    assert.equal(lastChunk.reason.kind, 'stop')
    // Must cut before all 12 chunks emit
    assert.ok(chunks.length < 13)

    h.emitSessionEvent('assistant/message', {
      turn: 1,
      step,
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] },
      stream: [{ chunk: lastChunk }],
    })

    await h.turnHandlers.onTurnStopping({ agent: h.agent, turn: 1, signal: abortController.signal })
  }

  assert.equal(h.getCompactionCalls(), 2) // Fire 3 and Fire 6
  assert.equal(h.getTurnState().halted, true) // Halted at Fire 9
  assert.equal(h.steers.length, 8) // Fires 1..8 steered; Fire 9 halted without steer

  const actions = h.pluginRecords
    .filter((r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'loop')
    .map((r) => r.data.action)
  assert.deepEqual(actions, ['steer', 'steer', 'compact', 'steer', 'steer', 'compact', 'steer', 'steer', 'halt'])
})

test('no-finish stream drain converts to retryable STREAM_NO_FINISH and respects retry cap', async () => {
  const h = createMockHarness({ observeOnly: false, budgets: { maxNoFinishRetries: 2 } })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  async function* silentDrop() {
    yield { type: 'text-delta', index: 0, text: 'Halfway through...' }
  }

  const chunks = await collect(h.streamHandler({}, () => silentDrop()))
  const last = chunks[chunks.length - 1]
  assert.equal(last.type, 'finish')
  assert.equal(last.reason.kind, 'error')
  assert.equal(last.reason.failure.code, STREAM_NO_FINISH_CODE)

  const ac = new AbortController()
  const errPayload = {
    agent: h.agent,
    turn: 1,
    step: 1,
    failure: last.reason.failure,
    signal: ac.signal,
  }
  assert.deepEqual(await h.turnHandlers.onRequestError(errPayload, async () => undefined), { kind: 'retry' })
  assert.deepEqual(await h.turnHandlers.onRequestError(errPayload, async () => undefined), { kind: 'retry' })
  assert.equal(await h.turnHandlers.onRequestError(errPayload, async () => undefined), undefined)
})

test('/guards command toggles observeOnly and individual guards durably', async () => {
  const h = createMockHarness({ observeOnly: true })
  const r1 = h.command.handler({ agent: h.agent, rawInput: 'observe off' })
  assert.equal(r1.kind, 'success')
  assert.equal(h.getProjState().configOverrides.observeOnly, false)

  const r2 = h.command.handler({ agent: h.agent, rawInput: 'disable stall' })
  assert.equal(r2.kind, 'success')
  assert.equal(h.getProjState().configOverrides.stall, false)
  assert.equal(h.getProjState().configOverrides.loop, true)

  const status = h.command.handler({ agent: h.agent, rawInput: 'status' })
  assert.equal(status.kind, 'success')
  assert.match(status.text, /active \(bounded-cut\)/)
  assert.match(status.text, /stall=false/)

  // Verify disabled stall guard has zero side effects on a colon stall.
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })
  h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'Here are the next steps to run:' }] },
    stream: [{ chunk: { type: 'finish', reason: { kind: 'stop' } } }],
  })
  await h.turnHandlers.onTurnStopping({ agent: h.agent, turn: 1, signal: new AbortController().signal })
  assert.equal(h.steers.length, 0)
  assert.ok(h.pluginRecords.some((r) => r.type === CONFIG_RECORD_TYPE))
})

test('action guard respects enabled/observeOnly flags and stubs large duplicate results when active', async () => {
  const h = createMockHarness({
    observeOnly: false,
    guards: { action: true },
    budgets: { actionLargeStubChars: 512 },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const bigOutput = 'repeated_large_payload_line\n'.repeat(30)
  const exec = { name: 'read_file', arguments: { path: '/repo/large.txt' }, agent: h.agent }
  const result = { isError: false, content: [{ type: 'text', text: bigOutput }] }

  const d1 = await h.actionHandler(exec, result, async () => ({ kind: 'accept' }))
  assert.equal(d1.kind, 'accept')
  assert.equal(d1.content, undefined)
  assert.equal(d1.additionalContexts, undefined)

  const d2 = await h.actionHandler(exec, result, async () => ({ kind: 'accept' }))
  assert.equal(d2.kind, 'accept')
  assert.ok(Array.isArray(d2.content))
  assert.match(d2.content[0].text, /omitted duplicate read_file output/)
  assert.ok(Array.isArray(d2.additionalContexts) && d2.additionalContexts.length === 1)

  const ev = h.pluginRecords.find((r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'action')
  assert.ok(ev)
  assert.equal(ev.data.action, 'stub')
})

test('projection mode trims on fire 1, runs second-strike ramp repair on fire 2, and forces compaction on fire 3', async () => {
  const h = createMockHarness({ observeOnly: false, trimMode: 'projection' })
  h.emitSessionEvent('turn/start', { turn: 1 })
  const ac = new AbortController()
  const unit = 'Still checking the same thing! '

  // Step 1: reasoning loop hits -> fire 1 emits single trim-channel record + steer
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })
  async function* loopStream1() {
    yield { type: 'reasoning-delta', index: 0, text: 'Good thought. ' }
    for (let i = 0; i < 8; i++) yield { type: 'reasoning-delta', index: 0, text: unit }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const c1 = await collect(h.streamHandler({}, () => loopStream1()))
  const msg1Ev = h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      content: [{ type: 'reasoning', text: 'Good thought. ' + unit.repeat(6) }],
    },
    stream: [{ chunk: c1[c1.length - 1] }],
  })
  await h.turnHandlers.onTurnStopping({ agent: h.agent, turn: 1, signal: ac.signal })

  const trim1 = h.pluginRecords.find((r) => r.type === TRIM_RECORD_TYPE)
  assert.ok(trim1)
  assert.equal(trim1.data.targets.length, 1)
  assert.equal(trim1.data.targets[0].seq, msg1Ev.seq)
  assert.equal(trim1.data.targets[0].op, 'trim-channel')

  // Step 2: same signature repeats -> fire 2 runs ramp repair across step 1 + drops step 2 reasoning
  h.emitSessionEvent('step/start', { turn: 1, step: 2 })
  async function* loopStream2() {
    for (let i = 0; i < 8; i++) yield { type: 'reasoning-delta', index: 0, text: unit }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const c2 = await collect(h.streamHandler({}, () => loopStream2()))
  const msg2Ev = h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 2,
    message: {
      role: 'assistant',
      content: [{ type: 'reasoning', text: unit.repeat(6) }],
    },
    stream: [{ chunk: c2[c2.length - 1] }],
  })
  await h.turnHandlers.onTurnStopping({ agent: h.agent, turn: 1, signal: ac.signal })

  const trims = h.pluginRecords.filter((r) => r.type === TRIM_RECORD_TYPE)
  assert.equal(trims.length, 2)
  assert.deepEqual(trims[1].data.targets, [
    { seq: msg1Ev.seq, op: 'trim-channel', channel: 'reasoning', trimAt: 'Good thought. '.length },
    { seq: msg2Ev.seq, op: 'drop-reasoning' },
  ])
  const rampEv = h.pluginRecords.find((r) => r.type === EVENT_RECORD_TYPE && r.data.action === 'ramp-repair')
  assert.ok(rampEv)

  // Verify `/guards trim bounded-cut` switches mode cleanly
  const r = h.command.handler({ agent: h.agent, rawInput: 'trim bounded-cut' })
  assert.equal(r.kind, 'success')
  assert.equal(h.getProjState().configOverrides.trimMode, 'bounded-cut')
})

test('tool-input loop cut buffers and discards incomplete tool-call blocks so none reach BlockAssembler', async () => {
  const h = createMockHarness({ observeOnly: false })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const unit = 'repeating_arg_payload_chunk_'
  async function* badToolStream() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'bash', argumentsDelta: '{"command":"' }
    for (let i = 0; i < 12; i++) {
      yield { type: 'tool-call-delta', index: 0, id: 'call_1', argumentsDelta: unit }
    }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_1', name: 'bash', arguments: '{}' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  const emitted = await collect(h.streamHandler({}, () => badToolStream()))
  assert.equal(emitted.some((c) => c.type === 'tool-call-delta' || c.blockType === 'tool-call'), false)
  assert.deepEqual(emitted, [{ type: 'finish', reason: { kind: 'stop' } }])
  assert.equal(h.getTurnState().pendingLoopHit.wasToolInput, true)
})

test('stale pendingLoopHit from step 1 cannot trim or fire against step 2 assistant message', async () => {
  const h = createMockHarness({ observeOnly: false, trimMode: 'projection' })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })
  await h.turnHandlers.onPreStep({ agent: h.agent, turn: 1 }, async () => ({ kind: 'enter', messages: [] }))

  // Simulate a stale pendingLoopHit left over from step 1 while step 2 committed a short clean message.
  h.getTurnState().pendingLoopHit = {
    signature: 'verbatim-tail-repeat',
    channel: 'text',
    trimAt: 44,
    turn: 1,
    step: 1,
    wasToolInput: false,
  }
  h.emitSessionEvent('step/start', { turn: 1, step: 2 })
  h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 2,
    message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
    stream: [{ chunk: { type: 'finish', reason: { kind: 'stop' } } }],
  })

  await h.turnHandlers.onTurnStopping({ agent: h.agent, turn: 1, signal: new AbortController().signal })
  assert.equal(h.pluginRecords.filter((r) => r.type === TRIM_RECORD_TYPE).length, 0)
  assert.equal(h.steers.length, 0)
})

test('/guards enable all and disable all toggle action and todo alongside loop, stall, stop', () => {
  const h = createMockHarness({ observeOnly: true, guards: { action: false, todo: false } })
  const en = h.command.handler({ agent: h.agent, rawInput: 'enable all' })
  assert.equal(en.kind, 'success')
  assert.equal(h.getProjState().configOverrides.action, true)
  assert.equal(h.getProjState().configOverrides.todo, true)
  assert.equal(h.getProjState().configOverrides.loop, true)

  const dis = h.command.handler({ agent: h.agent, rawInput: 'disable all' })
  assert.equal(dis.kind, 'success')
  assert.equal(h.getProjState().configOverrides.action, false)
  assert.equal(h.getProjState().configOverrides.todo, false)
  assert.equal(h.getProjState().configOverrides.loop, false)
})

test('R1 regression: completed tool call followed by looping text is counted, steered via pre-step, and halts at budget', async () => {
  const h = createMockHarness({
    observeOnly: false,
    budgets: { firesPerCompaction: 2, maxCompactionRounds: 1, loopHaltFire: 4 },
  })
  const unit = 'The same looping phrase keeps coming back around again. '
  h.emitSessionEvent('turn/start', { turn: 1 })

  let preStepSteerCount = 0
  for (let step = 1; step <= 6; step++) {
    const decision = await h.turnHandlers.onPreStep(
      { agent: h.agent, turn: 1, signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [] }),
    )
    if (decision.messages.length > 0) preStepSteerCount += decision.messages.length

    h.emitSessionEvent('step/start', { turn: 1, step })
    async function* upstream() {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'Checking status.' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Checking status.' } }
      yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 1, id: `c${step}`, name: 'job_list', argumentsDelta: '{}' }
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: `c${step}`, name: 'job_list', arguments: '{}' } }
      yield { type: 'block-start', index: 2, blockType: 'text' }
      for (let i = 0; i < 16; i++) yield { type: 'text-delta', index: 2, text: unit }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    for await (const _chunk of h.streamHandler({}, () => upstream())) {
      // consume
    }
    h.emitSessionEvent('assistant/message', {
      turn: 1,
      step,
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking status.' },
          { type: 'tool-call', id: `c${step}`, name: 'job_list', arguments: '{}' },
        ],
      },
      stream: [{ chunk: { type: 'finish', reason: { kind: 'stop' } } }],
    })
    h.emitSessionEvent('tool/result', { turn: 1, step, id: `c${step}`, content: [{ type: 'text', text: 'ok' }] })
  }
  await h.turnHandlers.onPreStep(
    { agent: h.agent, turn: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [] }),
  )

  const ts = h.getTurnState()
  assert.equal(ts.totalLoopFires, 4)
  assert.equal(ts.halted, true)
  assert.equal(h.getCompactionCalls(), 1)
  assert.equal(preStepSteerCount, 3)
  assert.equal(h.pluginRecords.filter((r) => r.data?.guard === 'loop' && r.data?.action === 'halt').length, 1)
})

test('Q1/Q2 regression: tool buffering preserves interleaved block order and drops unclosed tool blocks at finish', async () => {
  const h = createMockHarness({ observeOnly: false })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  // Q1: interleaved tool-call(0) + text(1) closes cleanly in exact provider order and keeps replayState.
  async function* interleavedClean() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 't0', name: 'bash', argumentsDelta: '{"cmd":"ls"}' }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: 'Running ls.' }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Running ls.' } }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 't0', name: 'bash', arguments: '{"cmd":"ls"}' } }
    yield { type: 'finish', reason: { kind: 'stop' }, replayState: { provider: 'deepseek', order: [0, 1] } }
  }
  const cleanOut = []
  for await (const c of h.streamHandler({}, () => interleavedClean())) cleanOut.push(c)
  const starts = cleanOut.filter((c) => c.type === 'block-start').map((c) => [c.index, c.blockType])
  assert.deepEqual(starts, [
    [0, 'tool-call'],
    [1, 'text'],
  ])
  const cleanFinish = cleanOut.find((c) => c.type === 'finish')
  assert.deepEqual(cleanFinish.replayState, { provider: 'deepseek', order: [0, 1] })

  // Q2 / R3-1: unclosed tool-call block at finish drops only the unclosed tool call,
  // preserving closed sibling text blocks and stripping replayState.
  h.emitSessionEvent('step/start', { turn: 1, step: 2 })
  async function* unclosedWithSiblingText() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 't1', name: 'bash', argumentsDelta: '{"cmd":"rm -rf /tmp/x' }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: 'I will run the tests.' }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'I will run the tests.' } }
    yield { type: 'finish', reason: { kind: 'stop' }, replayState: { provider: 'deepseek', order: [0, 1] } }
  }
  const unclosedOut = []
  for await (const c of h.streamHandler({}, () => unclosedWithSiblingText())) unclosedOut.push(c)
  assert.equal(unclosedOut.some((c) => c.index === 0), false)
  assert.equal(unclosedOut.some((c) => c.type === 'text-delta' && c.text === 'I will run the tests.'), true)
  const droppedFinish = unclosedOut.find((c) => c.type === 'finish')
  assert.ok(droppedFinish)
  assert.equal('replayState' in droppedFinish, false)

  // R3-2: straggler tool-call-delta for an already-closed block must not poison later text or strip replayState.
  h.emitSessionEvent('step/start', { turn: 1, step: 3 })
  async function* stragglerDelta() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 't2', name: 'read', argumentsDelta: '{}' }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 't2', name: 'read', arguments: '{}' } }
    yield { type: 'tool-call-delta', index: 0, id: 't2', name: 'read', argumentsDelta: 'straggler' }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: 'Done reading.' }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Done reading.' } }
    yield { type: 'finish', reason: { kind: 'stop' }, replayState: { provider: 'deepseek', order: [0, 1] } }
  }
  const stragglerOut = []
  for await (const c of h.streamHandler({}, () => stragglerDelta())) stragglerOut.push(c)
  assert.equal(stragglerOut.some((c) => c.type === 'text-delta' && c.text === 'Done reading.'), true)
  assert.deepEqual(stragglerOut.find((c) => c.type === 'finish').replayState, { provider: 'deepseek', order: [0, 1] })

  // R3-4: delta-only tool call (no block-start/end) is forwarded cleanly.
  h.emitSessionEvent('step/start', { turn: 1, step: 4 })
  async function* deltaOnlyTool() {
    yield { type: 'tool-call-delta', index: 0, id: 't9', name: 'bash', argumentsDelta: '{"cmd":"ls -la"}' }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
  const deltaOnlyOut = []
  for await (const c of h.streamHandler({}, () => deltaOnlyTool())) deltaOnlyOut.push(c)
  assert.equal(deltaOnlyOut.some((c) => c.type === 'tool-call-delta' && c.id === 't9'), true)
})

test('R3-3 regression: rejecting pre-step handler does not charge loop budget or consume pendingLoopHit', async () => {
  const h = createMockHarness({ observeOnly: false })
  h.emitSessionEvent('turn/start', { turn: 1 })
  await h.turnHandlers.onPreStep(
    { agent: h.agent, turn: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [] }),
  )
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })
  h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'looped' }] },
  })
  const ts = h.getTurnState()
  ts.pendingLoopHit = { signature: 'verbatim-tail-repeat', channel: 'text', turn: 1, step: 1, trimAt: 0, detail: 'test', wasToolInput: false }

  const rejected = await h.turnHandlers.onPreStep(
    { agent: h.agent, turn: 1, signal: new AbortController().signal },
    async () => ({ kind: 'reject', reason: 'archived' }),
  )
  assert.equal(rejected.kind, 'reject')
  assert.equal(ts.totalLoopFires, 0)
  assert.equal(ts.lastActedStep, -1)
  assert.ok(ts.pendingLoopHit)
})

test('observeOnly reasoning guard logs one reasoning-runaway event without cutting stream', async () => {
  const h = createMockHarness({
    observeOnly: true,
    guards: { loop: false, reasoning: true },
    budgets: { reasoningBudgetTokens: 256, reasoningTimeBudgetMs: 0 },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const deltas = reasoningChunks(10, 128)
  async function* upstream() {
    for (const text of deltas) yield { type: 'reasoning-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const chunks = await collect(h.streamHandler({}, () => upstream()))
  assert.equal(chunks.filter((c) => c.type === 'reasoning-delta').length, 10)
  assert.equal(chunks[chunks.length - 1].type, 'finish')
  assert.equal(h.steers.length, 0)

  const events = h.pluginRecords.filter(
    (r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'reasoning',
  )
  assert.equal(events.length, 1)
  assert.equal(events[0].data.signature, 'reasoning-runaway')
  assert.equal(events[0].data.channel, 'reasoning')
  assert.equal(events[0].data.action, 'observe')
  assert.equal(events[0].data.trigger, 'tokens')
  assert.ok(events[0].data.tokenEstimate >= 256)
})

test('active reasoning guard cuts stream, steers once, and drops reasoning in projection mode', async () => {
  const h = createMockHarness({
    observeOnly: false,
    trimMode: 'projection',
    guards: { loop: false, reasoning: true },
    budgets: { reasoningBudgetTokens: 256, reasoningTimeBudgetMs: 0 },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const deltas = reasoningChunks(10, 128)
  async function* upstream() {
    for (const text of deltas) yield { type: 'reasoning-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const chunks = await collect(h.streamHandler({}, () => upstream()))
  const emittedReasoning = chunks
    .filter((c) => c.type === 'reasoning-delta')
    .map((c) => c.text)
  assert.ok(emittedReasoning.length < deltas.length)
  const finish = chunks[chunks.length - 1]
  assert.equal(finish.type, 'finish')
  assert.equal(finish.reason.kind, 'stop')
  assert.equal(h.getTurnState().pendingLoopHit.guard, 'reasoning')
  assert.equal(h.getTurnState().pendingLoopHit.channel, 'reasoning')

  const msgEv = h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      content: [{ type: 'reasoning', text: emittedReasoning.join('') }],
    },
    stream: [{ chunk: finish }],
  })
  await h.turnHandlers.onTurnStopping({
    agent: h.agent,
    turn: 1,
    signal: new AbortController().signal,
  })

  assert.equal(h.steers.length, 1)
  assert.match(h.steers[0].content[0].text, /reasoning exceeded the per-step budget/i)
  const steerEv = h.pluginRecords.find(
    (r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'reasoning' && r.data.action === 'steer',
  )
  assert.ok(steerEv)
  const trim = h.pluginRecords.find((r) => r.type === TRIM_RECORD_TYPE)
  assert.ok(trim)
  assert.deepEqual(trim.data.targets, [{ seq: msgEv.seq, op: 'drop-reasoning' }])
})

test('bounded-cut reasoning guard steers without writing projection records', async () => {
  const h = createMockHarness({
    observeOnly: false,
    trimMode: 'bounded-cut',
    guards: { loop: false, reasoning: true },
    budgets: { reasoningBudgetTokens: 256, reasoningTimeBudgetMs: 0 },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const deltas = reasoningChunks(9, 128)
  async function* upstream() {
    for (const text of deltas) yield { type: 'reasoning-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const chunks = await collect(h.streamHandler({}, () => upstream()))
  const finish = chunks[chunks.length - 1]
  h.emitSessionEvent('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      content: [
        {
          type: 'reasoning',
          text: chunks
            .filter((c) => c.type === 'reasoning-delta')
            .map((c) => c.text)
            .join(''),
        },
      ],
    },
    stream: [{ chunk: finish }],
  })
  await h.turnHandlers.onTurnStopping({
    agent: h.agent,
    turn: 1,
    signal: new AbortController().signal,
  })

  assert.equal(h.steers.length, 1)
  assert.equal(h.pluginRecords.filter((r) => r.type === TRIM_RECORD_TYPE).length, 0)
  assert.ok(
    h.pluginRecords.some(
      (r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'reasoning' && r.data.action === 'steer',
    ),
  )
})

test('disabled reasoning guard has no detection, cut, or steer side effects', async () => {
  const h = createMockHarness({
    observeOnly: false,
    guards: { loop: false, reasoning: false },
    budgets: { reasoningBudgetTokens: 256, reasoningTimeBudgetMs: 0 },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  const deltas = reasoningChunks(12, 128)
  async function* upstream() {
    for (const text of deltas) yield { type: 'reasoning-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const chunks = await collect(h.streamHandler({}, () => upstream()))
  assert.equal(chunks.filter((c) => c.type === 'reasoning-delta').length, 12)
  assert.equal(h.getTurnState().pendingLoopHit, null)
  assert.equal(
    h.pluginRecords.filter((r) => r.data?.guard === 'reasoning').length,
    0,
  )
})

test('reasoning wall-clock budget triggers via injected clock', async () => {
  let now = 1000
  const h = createMockHarness(
    {
      observeOnly: true,
      guards: { loop: false, reasoning: true },
      budgets: { reasoningBudgetTokens: 16000, reasoningTimeBudgetMs: 1000 },
    },
    { nowFn: () => now },
  )
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })

  async function* slowReasoning() {
    now += 600
    yield { type: 'reasoning-delta', index: 0, text: 'First distinct consideration.' }
    now += 600
    yield { type: 'reasoning-delta', index: 0, text: 'Second distinct consideration.' }
    now += 600
    yield { type: 'reasoning-delta', index: 0, text: 'Third distinct consideration.' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const chunks = await collect(h.streamHandler({}, () => slowReasoning()))
  assert.equal(chunks.filter((c) => c.type === 'reasoning-delta').length, 3)
  const event = h.pluginRecords.find(
    (r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'reasoning',
  )
  assert.ok(event)
  assert.equal(event.data.trigger, 'time')
  assert.match(event.data.detail, /wall-clock budget exceeded/)
})

test('compaction-summary generation is exempt from the reasoning budget guard', async () => {
  const h = createMockHarness(
    {
      observeOnly: false,
      guards: { loop: true, reasoning: true },
      budgets: { reasoningBudgetTokens: 256, reasoningTimeBudgetMs: 0 },
    },
    { isAgentLoopRequest: () => false },
  )
  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('step/start', { turn: 1, step: 1 })
  await h.turnHandlers.onPreStep(
    { agent: h.agent, turn: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [] }),
  )
  h.getTurnState().isCompacting = true

  const lines = Array.from(
    { length: 16 },
    (_, i) => `Inspect module_${i} at /repo/src/file_${i}.js and compare value ${i * 137} against baseline_${i}.`,
  )
  const payload = lines.join('\n')
  async function* summaryStream() {
    for (let i = 0; i < payload.length; i += 128) {
      yield { type: 'reasoning-delta', index: 0, text: payload.slice(i, i + 128) }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const chunks = await collect(h.streamHandler({}, () => summaryStream()))
  assert.equal(
    chunks.filter((c) => c.type === 'reasoning-delta').length,
    Math.ceil(payload.length / 128),
  )
  assert.equal(h.getTurnState().pendingLoopHit, null)
  assert.equal(h.pluginRecords.filter((r) => r.data?.guard === 'reasoning').length, 0)
})

test('reasoning budget resets per step on new steps and tool progress', async () => {
  const h = createMockHarness({
    observeOnly: true,
    guards: { loop: false, reasoning: true },
    budgets: { reasoningBudgetTokens: 256, reasoningTimeBudgetMs: 0 },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })

  async function runStep(step, deltaCount) {
    h.emitSessionEvent('step/start', { turn: 1, step })
    const deltas = reasoningChunks(deltaCount, 128)
    async function* upstream() {
      for (const text of deltas) yield { type: 'reasoning-delta', index: 0, text }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    await collect(h.streamHandler({}, () => upstream()))
    h.emitSessionEvent('assistant/message', {
      turn: 1,
      step,
      message: { role: 'assistant', content: [{ type: 'reasoning', text: deltas.join('') }] },
      stream: [{ chunk: { type: 'finish', reason: { kind: 'stop' } } }],
    })
    h.emitSessionEvent('tool/result', { turn: 1, step, id: `c${step}`, content: [] })
  }

  // 7 * 128 = 896 chars (~224 tokens) stays under budget in each step even though
  // two steps combined would exceed it if the budget carried across steps.
  await runStep(1, 7)
  await runStep(2, 7)
  assert.equal(h.pluginRecords.filter((r) => r.data?.guard === 'reasoning').length, 0)

  await runStep(3, 9)
  assert.equal(
    h.pluginRecords.filter((r) => r.data?.guard === 'reasoning' && r.data.action === 'observe').length,
    1,
  )
})

test('reasoning guard escalates steer -> compact -> steer -> halt on fire budget', async () => {
  const h = createMockHarness({
    observeOnly: false,
    trimMode: 'bounded-cut',
    guards: { loop: false, reasoning: true },
    budgets: {
      reasoningBudgetTokens: 256,
      reasoningTimeBudgetMs: 0,
      firesPerCompaction: 2,
      maxCompactionRounds: 1,
      reasoningHaltFire: 4,
    },
  })
  h.emitSessionEvent('turn/start', { turn: 1 })

  for (let step = 1; step <= 4; step++) {
    h.emitSessionEvent('step/start', { turn: 1, step })
    const deltas = reasoningChunks(10, 128)
    async function* upstream() {
      for (const text of deltas) yield { type: 'reasoning-delta', index: 0, text }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    const chunks = await collect(h.streamHandler({}, () => upstream()))
    const finish = chunks[chunks.length - 1]
    h.emitSessionEvent('assistant/message', {
      turn: 1,
      step,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'reasoning',
            text: chunks
              .filter((c) => c.type === 'reasoning-delta')
              .map((c) => c.text)
              .join(''),
          },
        ],
      },
      stream: [{ chunk: finish }],
    })
    await h.turnHandlers.onTurnStopping({
      agent: h.agent,
      turn: 1,
      signal: new AbortController().signal,
    })
  }

  const ts = h.getTurnState()
  assert.equal(ts.totalReasoningFires, 4)
  assert.equal(ts.halted, true)
  assert.equal(h.getCompactionCalls(), 1)
  assert.equal(h.steers.length, 3)
  const actions = h.pluginRecords
    .filter((r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'reasoning')
    .map((r) => r.data.action)
  assert.deepEqual(actions, ['steer', 'compact', 'steer', 'halt'])
})

test('reasoning guard config validates budgets and /guards toggles reasoning', () => {
  const defaults = resolveConfig({})
  assert.equal(defaults.guards.reasoning, true)
  assert.equal(defaults.budgets.reasoningBudgetTokens, 16000)
  assert.equal(defaults.budgets.reasoningTimeBudgetMs, 180000)
  assert.equal(defaults.budgets.reasoningHaltFire, 9)

  assert.throws(
    () => resolveConfig({ budgets: { reasoningBudgetTokens: 255 } }),
    /expected integer >= 256/,
  )
  assert.equal(
    resolveConfig({ budgets: { reasoningTimeBudgetMs: 0 } }).budgets.reasoningTimeBudgetMs,
    0,
  )

  const h = createMockHarness({ observeOnly: true })
  const dis = h.command.handler({ agent: h.agent, rawInput: 'disable reasoning' })
  assert.equal(dis.kind, 'success')
  assert.equal(h.getProjState().configOverrides.reasoning, false)
  const status = h.command.handler({ agent: h.agent, rawInput: 'status' })
  assert.equal(status.kind, 'success')
  assert.match(status.text, /reasoning=false/)

  const en = h.command.handler({ agent: h.agent, rawInput: 'enable all' })
  assert.equal(en.kind, 'success')
  assert.equal(h.getProjState().configOverrides.reasoning, true)
  const status2 = h.command.handler({ agent: h.agent, rawInput: 'status' })
  assert.match(status2.text, /reasoning=true/)
})

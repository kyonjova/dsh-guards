import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../lib/config.js'
import { createGuardsCommandDefinition } from '../lib/commands.js'
import { formatTodoNudgeText, MIN_TODO_NUDGE_CHARS, TODO_NUDGE_SUMMARY } from '../lib/prompts.js'
import {
  createInitialProjectionState,
  createTurnRuntimeState,
  EVENT_RECORD_TYPE,
  foldGuardsSessionEvent,
} from '../lib/state.js'
import { createTurnGuardHandlers } from '../lib/turn-guard.js'

function createTodoHarness(rawConfig = {}, options = {}) {
  const config = resolveConfig(rawConfig)
  let projState = createInitialProjectionState()
  const pluginRecords = []
  let seq = 0
  let now = options.startTime ?? 1_700_000_000_000
  let hasTodoTool = options.hasTodoTool ?? true

  const session = { id: 'session-todo-1' }
  const agent = {
    id: 'session-todo-1',
    session,
    steer() {},
  }

  function emitSessionEvent(type, data, timeOverride) {
    const ev = { type, seq: seq++, time: timeOverride ?? now, data }
    projState = foldGuardsSessionEvent(projState, ev)
    return ev
  }

  function appendPluginRecord(_sess, type, data) {
    const ev = { type, seq: seq++, time: now, ignorable: true, data }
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

  const turnHandlers = createTurnGuardHandlers({
    config,
    getProjectionState: () => projState,
    getTurnState,
    getCompaction: () => undefined,
    getGoals: () => undefined,
    getTools: () => ({
      get(name) {
        if (name === 'todo_write' && hasTodoTool) return { name: 'todo_write' }
        return undefined
      },
    }),
    createUserMessage: (input) => ({ role: 'user', id: `msg-${seq}`, ...input }),
    appendPluginRecord,
    nowFn: () => now,
  })

  const command = createGuardsCommandDefinition({
    config,
    getProjectionState: () => projState,
    getExistingTurnState: () => turnStates.get(agent.id) ?? null,
    appendPluginRecord,
  })

  async function runPreStep(turn, step, existingMessages = []) {
    const decision = await turnHandlers.onPreStep(
      { agent, turn, step, signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: existingMessages }),
    )
    // Simulate DSH driver committing injected decision messages onto the session log.
    const added = (decision?.messages ?? []).slice(existingMessages.length)
    for (const msg of added) {
      emitSessionEvent('user/message', msg)
    }
    return { decision, added }
  }

  function emitAssistantStep(turn, step) {
    emitSessionEvent('assistant/message', {
      turn,
      step,
      message: { content: [{ type: 'text', text: `working on step ${step}` }] },
      stream: [{ type: 'finish', reason: 'tool-calls' }],
    })
  }

  return {
    config,
    agent,
    pluginRecords,
    emitSessionEvent,
    emitAssistantStep,
    runPreStep,
    command,
    getProjState: () => projState,
    getTurnState: () => turnStates.get(agent.id),
    advanceMs(ms) {
      now += ms
    },
    setHasTodoTool(val) {
      hasTodoTool = val
    },
  }
}

test('todo nudge fires on step threshold even when observeOnly is true, then resets anchor', async () => {
  const h = createTodoHarness({
    observeOnly: true,
    guards: { todo: true },
    budgets: { todoIntervalSteps: 3, todoIntervalMinutes: 0 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('todo/write', {
    todos: [
      { content: 'Run cargo test', status: 'in_progress' },
      { content: 'Audit API helpers', status: 'pending' },
    ],
  })

  // Steps 1 and 2: below threshold (3).
  h.emitAssistantStep(1, 1)
  assert.equal((await h.runPreStep(1, 2)).added.length, 0)
  h.emitAssistantStep(1, 2)
  assert.equal((await h.runPreStep(1, 3)).added.length, 0)

  // Step 3 reaches threshold -> pre-step injects advisory <system-reminder>.
  h.emitAssistantStep(1, 3)
  const { added } = await h.runPreStep(1, 4)
  assert.equal(added.length, 1)
  assert.equal(added[0].source.kind, 'dsh-guards')
  assert.equal(added[0].source.summary, TODO_NUDGE_SUMMARY)
  const text = added[0].content[0].text
  assert.match(text, /<system-reminder>/)
  assert.match(text, /1\. \[in_progress\] "Run cargo test"/)
  assert.match(text, /2\. \[pending\] "Audit API helpers"/)

  // Durable event logged with stale-steps signature and fireCount 1.
  const todoEv = h.pluginRecords.find((r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'todo')
  assert.ok(todoEv)
  assert.equal(todoEv.data.signature, 'stale-steps')
  assert.equal(todoEv.data.action, 'nudge')
  assert.equal(todoEv.data.fireCount, 1)

  // Because driver committed the injected user/message, counter reset to 0 -> next step does not re-fire.
  assert.equal(h.getProjState().todoStepsSinceAnchor, 0)
  assert.equal((await h.runPreStep(1, 5)).added.length, 0)
})

test('todo nudge fires on elapsed wall-clock minutes once at least one step ran since anchor', async () => {
  const h = createTodoHarness({
    observeOnly: true,
    guards: { todo: true },
    budgets: { todoIntervalSteps: 20, todoIntervalMinutes: 5 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('todo/write', {
    todos: [{ content: 'Review uplink', status: 'in_progress' }],
  })

  // Even after 10 minutes with 0 steps since todo/write, do not fire immediately.
  h.advanceMs(10 * 60_000)
  assert.equal((await h.runPreStep(1, 1)).added.length, 0)

  // After 1 assistant step and >= 5 minutes since anchor -> fires with stale-time.
  h.emitAssistantStep(1, 1)
  const { added } = await h.runPreStep(1, 2)
  assert.equal(added.length, 1)
  const todoEv = h.pluginRecords.find((r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'todo')
  assert.equal(todoEv.data.signature, 'stale-time')

  // Immediately after nudge commit, 1 more step after only 1 minute does not fire.
  h.advanceMs(60_000)
  h.emitAssistantStep(1, 2)
  assert.equal((await h.runPreStep(1, 3)).added.length, 0)
})

test('todo/write resets counters and completing or clearing todos suppresses nudges', async () => {
  const h = createTodoHarness({
    guards: { todo: true },
    budgets: { todoIntervalSteps: 2, todoIntervalMinutes: 5 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('todo/write', {
    todos: [{ content: 'Step A', status: 'in_progress' }],
  })
  h.emitAssistantStep(1, 1)
  assert.equal(h.getProjState().todoStepsSinceAnchor, 1)

  // Updating todo_write resets step counter back to 0.
  h.emitSessionEvent('todo/write', {
    todos: [
      { content: 'Step A', status: 'completed' },
      { content: 'Step B', status: 'in_progress' },
    ],
  })
  assert.equal(h.getProjState().todoStepsSinceAnchor, 0)
  h.emitAssistantStep(1, 2)
  assert.equal((await h.runPreStep(1, 3)).added.length, 0)

  // Marking everything completed disables nudges completely.
  h.emitSessionEvent('todo/write', {
    todos: [
      { content: 'Step A', status: 'completed' },
      { content: 'Step B', status: 'completed' },
    ],
  })
  h.advanceMs(10 * 60_000)
  h.emitAssistantStep(1, 3)
  h.emitAssistantStep(1, 4)
  assert.equal((await h.runPreStep(1, 5)).added.length, 0)
})

test('todo nudge skips presets without todo_write and respects turn-staleness ownership', async () => {
  const h = createTodoHarness({
    guards: { todo: true },
    budgets: { todoIntervalSteps: 1, todoIntervalMinutes: 0 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('todo/write', {
    todos: [{ content: 'Open work', status: 'pending' }],
  })
  h.emitAssistantStep(1, 1)

  // Without todo_write tool in this preset -> no nudge.
  h.setHasTodoTool(false)
  assert.equal((await h.runPreStep(1, 2)).added.length, 0)
  h.setHasTodoTool(true)

  // Turn 2 with unrelated prompt -> stale Turn 1 list does NOT trigger nudge.
  h.emitSessionEvent('turn/start', { turn: 2 })
  h.emitSessionEvent('user/message', {
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'What is the capital of France?' }],
  })
  h.emitAssistantStep(2, 1)
  assert.equal((await h.runPreStep(2, 2)).added.length, 0)

  // Turn 3 with explicit continuation prompt -> re-arms stale list and nudges.
  h.emitSessionEvent('turn/start', { turn: 3 })
  h.emitSessionEvent('user/message', {
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'continue' }],
  })
  h.emitAssistantStep(3, 1)
  assert.equal((await h.runPreStep(3, 2)).added.length, 1)
})

test('todo nudge avoids double-firing with upstream todo-reminder and honors /guards disable todo', async () => {
  const h = createTodoHarness({
    guards: { todo: true },
    budgets: { todoIntervalSteps: 1, todoIntervalMinutes: 0 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('todo/write', {
    todos: [{ content: 'Item 1', status: 'in_progress' }],
  })
  h.emitAssistantStep(1, 1)

  // If upstream dsh-tool-todo already appended a todo-reminder in decision.messages, skip ours.
  const upstreamMsg = {
    role: 'user',
    source: { kind: 'todo-reminder', form: 'snapshot' },
    content: [{ type: 'text', text: '<system-reminder>upstream</system-reminder>' }],
  }
  const res = await h.runPreStep(1, 2, [upstreamMsg])
  assert.equal(res.added.length, 0)

  // Folding upstream todo-reminder user/message resets our counter too.
  h.emitSessionEvent('user/message', upstreamMsg)
  assert.equal(h.getProjState().todoStepsSinceAnchor, 0)

  // Disable via /guards disable todo and verify status + suppression.
  const offRes = h.command.handler({ agent: h.agent, rawInput: 'disable todo' })
  assert.equal(offRes.kind, 'success')
  h.emitAssistantStep(1, 2)
  assert.equal((await h.runPreStep(1, 3)).added.length, 0)

  const statusRes = h.command.handler({ agent: h.agent, rawInput: 'status' })
  assert.match(statusRes.text, /todo=false/)
  assert.match(statusRes.text, /todoNudges=0/)

  // Re-enable via /guards enable todo -> fires cleanly.
  const onRes = h.command.handler({ agent: h.agent, rawInput: 'enable todo' })
  assert.equal(onRes.kind, 'success')
  assert.equal((await h.runPreStep(1, 4)).added.length, 1)
})

test('formatTodoNudgeText bounds oversized lists around the first unfinished item', () => {
  const todos = Array.from({ length: 40 }, (_, i) => ({
    content: `Task number ${i + 1} with detailed description text for truncation test`,
    status: i < 10 ? 'completed' : i === 10 ? 'in_progress' : 'pending',
  }))
  const maxChars = MIN_TODO_NUDGE_CHARS + 240
  const text = formatTodoNudgeText(todos, maxChars)
  assert.ok(text.length <= maxChars, `expected ${text.length} <= ${maxChars}`)
  assert.match(text, /11\. \[in_progress\]/)
  assert.match(text, /\[todo items outside this excerpt omitted/)
})

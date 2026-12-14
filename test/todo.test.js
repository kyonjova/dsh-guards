import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSchemasteryConfig, createLiveConfig, readVolatile, resolveConfig } from '../lib/config.js'
import { createGuardsCommandDefinition } from '../lib/commands.js'
import { formatTodoNudgeText, MIN_TODO_NUDGE_CHARS, TODO_NUDGE_SUMMARY } from '../lib/prompts.js'
import {
  createInitialProjectionState,
  createTurnRuntimeState,
  EVENT_RECORD_TYPE,
  foldGuardsSessionEvent,
} from '../lib/state.js'
import { createTurnGuardHandlers, registerOutermostPreStep } from '../lib/turn-guard.js'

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

test('H2 regression: todo nudge yields to queued dsh-guards steers in decision.messages and defers to next unsteered step', async () => {
  const h = createTodoHarness({
    observeOnly: false,
    guards: { todo: true, loop: true, stop: true },
    budgets: { todoIntervalSteps: 2, todoIntervalMinutes: 0 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 })
  h.emitSessionEvent('todo/write', {
    todos: [{ content: 'Finish audit', status: 'in_progress' }],
  })
  h.emitAssistantStep(1, 1)
  h.emitAssistantStep(1, 2)

  // Simulate onTurnStopping / inbox.nextStep having queued a loop steer and logged loop/steer event.
  h.emitSessionEvent(EVENT_RECORD_TYPE, {
    guard: 'loop',
    signature: 'verbatim-tail-repeat',
    channel: 'text',
    turn: 1,
    step: 2,
    action: 'steer',
    fireCount: 1,
  })
  const queuedLoopSteer = {
    role: 'user',
    source: {
      kind: 'dsh-guards',
      form: 'notice',
      summary: 'Loop guard redirected generation (verbatim-tail-repeat, fire 1/9)',
    },
    content: [{ type: 'text', text: 'Your previous generation was interrupted...' }],
  }

  // Step 3 carries the queued loop steer -> todo nudge MUST yield and NOT overwrite lastEvent.
  const step3 = await h.runPreStep(1, 3, [queuedLoopSteer])
  assert.equal(step3.added.length, 0)
  assert.equal(h.getProjState().lastEvent.guard, 'loop')
  assert.equal(h.getProjState().lastEvent.action, 'steer')
  assert.equal(h.getProjState().todoStepsSinceAnchor, 2)

  // Step 4 is unsteered -> deferred todo nudge fires cleanly, while M1 preserves same-turn loop lastEvent.
  const step4 = await h.runPreStep(1, 4, [])
  assert.equal(step4.added.length, 1)
  assert.equal(step4.added[0].source.summary, TODO_NUDGE_SUMMARY)
  assert.equal(h.getProjState().lastEvent.guard, 'loop')
  assert.equal(h.getProjState().lastEvent.action, 'steer')
})

test('M1 regression: routine todo nudge does not overwrite higher-severity same-turn lastEvent, but populates clean turns', () => {
  let state = createInitialProjectionState()
  state = foldGuardsSessionEvent(state, {
    type: EVENT_RECORD_TYPE,
    seq: 0,
    time: 100,
    data: { guard: 'loop', signature: 'verbatim-tail-repeat', channel: 'text', turn: 1, step: 3, action: 'observe', fireCount: 1 },
  })
  assert.equal(state.lastEvent.guard, 'loop')

  // Same-turn advisory nudge must return the exact same state reference (preserves banner + wire memoization).
  const afterSameTurnNudge = foldGuardsSessionEvent(state, {
    type: EVENT_RECORD_TYPE,
    seq: 1,
    time: 200,
    data: { guard: 'todo', signature: 'stale-steps', channel: 'turn', turn: 1, step: 9, action: 'nudge', fireCount: 1 },
  })
  assert.equal(Object.is(afterSameTurnNudge, state), true)
  assert.equal(afterSameTurnNudge.lastEvent.guard, 'loop')

  // Next clean turn (turn 2) with no higher-severity event DOES record the todo nudge.
  const afterNextTurnNudge = foldGuardsSessionEvent(afterSameTurnNudge, {
    type: EVENT_RECORD_TYPE,
    seq: 2,
    time: 300,
    data: { guard: 'todo', signature: 'stale-steps', channel: 'turn', turn: 2, step: 9, action: 'nudge', fireCount: 1 },
  })
  assert.equal(afterNextTurnNudge.lastEvent.guard, 'todo')
  assert.equal(afterNextTurnNudge.lastEvent.action, 'nudge')
  assert.equal(afterNextTurnNudge.lastEvent.turn, 2)
})

test('M2 regression: resolveConfig and Schemastery reject invalid todoIntervalSteps and todoMaxReminderChars < MIN_TODO_NUDGE_CHARS', async () => {
  assert.throws(() => resolveConfig({ budgets: { todoIntervalSteps: 0 } }), /expected integer >= 1/)
  assert.throws(
    () => resolveConfig({ budgets: { todoMaxReminderChars: MIN_TODO_NUDGE_CHARS - 1 } }),
    new RegExp(`expected integer >= ${MIN_TODO_NUDGE_CHARS}`),
  )
  const valid = resolveConfig({ budgets: { todoMaxReminderChars: MIN_TODO_NUDGE_CHARS } })
  assert.equal(valid.budgets.todoMaxReminderChars, MIN_TODO_NUDGE_CHARS)

  const req = createRequire('/path/to/dsh/package.json')
  const { default: z } = await import(req.resolve('@deepseek-ai/schemastery'))
  const Schema = buildSchemasteryConfig(z)
  assert.throws(() => Schema({ budgets: { todoIntervalSteps: 0 } }))
  assert.throws(() => Schema({ budgets: { todoMaxReminderChars: 512 } }))
  assert.throws(() => Schema({ budgets: { todoMaxReminderChars: MIN_TODO_NUDGE_CHARS - 1 } }))
  const parsed = Schema({ budgets: { todoIntervalSteps: 1, todoMaxReminderChars: MIN_TODO_NUDGE_CHARS } })
  assert.equal(readVolatile(parsed.budgets.todoIntervalSteps), 1)
  assert.equal(readVolatile(parsed.budgets.todoMaxReminderChars), MIN_TODO_NUDGE_CHARS)

  // Live config reflects in-place Volatile updates without plugin restart.
  let liveSteps = 8
  let liveTodo = true
  const liveCfg = createLiveConfig({
    observeOnly: { get: () => true },
    guards: { todo: { get: () => liveTodo } },
    budgets: { todoIntervalSteps: { get: () => liveSteps } },
  })
  assert.equal(liveCfg.guards.todo, true)
  assert.equal(liveCfg.budgets.todoIntervalSteps, 8)
  liveTodo = false
  liveSteps = 12
  assert.equal(liveCfg.guards.todo, false)
  assert.equal(liveCfg.budgets.todoIntervalSteps, 12)
})

test('missing or zero event.time falls back cleanly to step-only triggering without spurious time nudges', async () => {
  const h = createTodoHarness({
    guards: { todo: true },
    budgets: { todoIntervalSteps: 2, todoIntervalMinutes: 5 },
  })

  h.emitSessionEvent('turn/start', { turn: 1 }, 0)
  h.emitSessionEvent(
    'todo/write',
    { todos: [{ content: 'Untimed task', status: 'in_progress' }] },
    0,
  )
  assert.equal(h.getProjState().todoLastAnchorTime, null)

  h.advanceMs(60 * 60_000)
  h.emitAssistantStep(1, 1)
  // Time trigger does not fire without a valid anchor timestamp.
  assert.equal((await h.runPreStep(1, 2)).added.length, 0)

  // Step trigger still fires cleanly at step 2.
  h.emitAssistantStep(1, 2)
  const res = await h.runPreStep(1, 3)
  assert.equal(res.added.length, 1)
  const ev = h.pluginRecords.find((r) => r.type === EVENT_RECORD_TYPE && r.data.guard === 'todo')
  assert.equal(ev.data.signature, 'stale-steps')
})

test('H1 regression: registerOutermostPreStep stays outermost over { prepend: true } todo-reminder in all Cordis load orders', async () => {
  const req = createRequire('/path/to/dsh/package.json')
  const { Context } = await import(req.resolve('@deepseek-ai/cordis'))

  for (const order of ['guards-first', 'todo-first', 'guards-then-child-todo']) {
    const ctx = new Context()
    const h = createTodoHarness({
      observeOnly: true,
      guards: { todo: true },
      budgets: { todoIntervalSteps: 1, todoIntervalMinutes: 0 },
    })

    const attachUpstreamTodo = (targetCtx) => {
      targetCtx.on(
        'agent/pre-step',
        async (_payload, next) => {
          const decision = await next()
          return {
            ...decision,
            messages: [
              ...decision.messages,
              {
                role: 'user',
                source: { kind: 'todo-reminder', form: 'snapshot' },
                content: [{ type: 'text', text: '<system-reminder>upstream</system-reminder>' }],
              },
            ],
          }
        },
        { prepend: true },
      )
    }

    const guardsPreStep = createTurnGuardHandlers({
      config: h.config,
      getProjectionState: h.getProjState,
      getTurnState: (_ag, turn) => createTurnRuntimeState(turn, h.config.budgets),
      getCompaction: () => undefined,
      getGoals: () => undefined,
      getTools: () => ({ get: (name) => (name === 'todo_write' ? { name: 'todo_write' } : undefined) }),
      createUserMessage: (input) => ({ role: 'user', id: 'm-1', ...input }),
      appendPluginRecord: () => {},
    }).onPreStep

    let disposeGuards
    if (order === 'guards-first') {
      disposeGuards = registerOutermostPreStep(ctx, guardsPreStep)
      attachUpstreamTodo(ctx)
    } else if (order === 'todo-first') {
      attachUpstreamTodo(ctx)
      disposeGuards = registerOutermostPreStep(ctx, guardsPreStep)
    } else {
      disposeGuards = registerOutermostPreStep(ctx, guardsPreStep)
      ctx.plugin((childCtx) => attachUpstreamTodo(childCtx))
    }

    // Flush microtasks so internal/listener rebind completes.
    await new Promise((r) => setTimeout(r, 10))

    h.emitSessionEvent('turn/start', { turn: 1 })
    h.emitSessionEvent('todo/write', { todos: [{ content: 'Check order', status: 'in_progress' }] })
    h.emitAssistantStep(1, 1)

    const decision = await ctx.waterfall(
      'agent/pre-step',
      { agent: h.agent, turn: 1, step: 2, signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [] }),
    )

    const kinds = decision.messages.map((m) => m.source.kind)
    assert.deepEqual(
      kinds,
      ['todo-reminder'],
      `expected only upstream todo-reminder in load order "${order}", got ${JSON.stringify(kinds)}`,
    )

    disposeGuards()
    await ctx.fiber.dispose()
  }
})

test('HIGH-1 regression: registerOutermostPreStep survives same-tick prepend followed by fiber.restart() and fiber.update() without INACTIVE_EFFECT', async () => {
  const req = createRequire('/path/to/dsh/package.json')
  const { Context } = await import(req.resolve('@deepseek-ai/cordis'))

  for (const reloadAction of ['restart', 'update']) {
    const ctx = new Context()
    const uncaught = []
    const onUncaught = (err) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)

    try {
      const callOrder = []
      const guardsPlugin = (childCtx) => {
        const dispose = registerOutermostPreStep(childCtx, async (_payload, next) => {
          const decision = await next()
          callOrder.push('guards')
          return decision
        })
        childCtx.effect(() => dispose)
      }

      const guardsFiber = ctx.plugin(guardsPlugin, { version: 1 })
      await new Promise((r) => setTimeout(r, 10))

      // Trigger multiple synchronous prepends in the same tick right before reloading guardsFiber.
      ctx.on(
        'agent/pre-step',
        async (_payload, next) => {
          const decision = await next()
          callOrder.push('other-1')
          return decision
        },
        { prepend: true },
      )
      ctx.on(
        'agent/pre-step',
        async (_payload, next) => {
          const decision = await next()
          callOrder.push('other-2')
          return decision
        },
        { prepend: true },
      )

      if (reloadAction === 'restart') {
        await guardsFiber.restart()
      } else {
        await guardsFiber.update({ version: 2 })
      }
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(
        uncaught.length,
        0,
        `expected zero uncaught errors on ${reloadAction}, got: ${uncaught.map((e) => e?.message).join('; ')}`,
      )

      // After reload settles, guards must still unwind outermost (last in post-next order) with no leaked duplicate.
      callOrder.length = 0
      await ctx.waterfall('agent/pre-step', {}, async () => {
        callOrder.push('inner')
        return { kind: 'enter', messages: [] }
      })
      assert.equal(callOrder.filter((x) => x === 'guards').length, 1)
      assert.equal(callOrder.at(-1), 'guards')
    } finally {
      process.off('uncaughtException', onUncaught)
      await ctx.fiber.dispose()
    }
  }
})

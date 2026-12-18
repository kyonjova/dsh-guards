import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  buildGuardsProjectionDefinition,
  createInitialProjectionState,
  foldGuardsSessionEvent,
} from '../lib/state.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const clientBundlePath = path.join(__dirname, '..', 'lib', 'client.js')

function loadClientModule() {
  const code = fs.readFileSync(clientBundlePath, 'utf8')
  let loaded = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loaded = entry
        },
      },
    },
    document: undefined,
  }
  vm.runInNewContext(code, sandbox)
  assert.ok(loaded, 'client.js must call window.__ModuleLoader__.load')
  assert.equal(loaded.id, 'dsh-guards')

  const mockReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useState(init) {
      return [typeof init === 'function' ? init() : init, () => {}]
    },
    useMemo(fn) {
      return fn()
    },
    useRef(init) {
      return { current: init }
    },
    useEffect() {},
  }

  return loaded.factory((spec) => {
    if (spec === 'react') return mockReact
    throw new Error(`Unexpected client require: ${spec}`)
  })
}

test('client.js registers header control and turnTail banner slots and executes /guards commands', async () => {
  const mod = loadClientModule()
  assert.deepEqual([...mod.inject], ['slots', 'remote', 'remote.commands'])

  const registeredSlots = []
  const executedCommands = []

  const ctx = {
    slots: {
      inject(slotName, fn) {
        fn()
      },
      register(meta, component) {
        registeredSlots.push({ meta, component })
      },
    },
    remote: {
      commands: {
        async execute(sessionId, line, attachments) {
          executedCommands.push({ sessionId, line, attachments })
          return { ok: true, value: { kind: 'success', text: 'ok' } }
        },
      },
    },
  }

  mod.apply(ctx)

  assert.equal(registeredSlots.length, 3)
  assert.equal(registeredSlots[0].meta.name, 'conversation.session.header.utilities')
  assert.equal(registeredSlots[1].meta.name, 'conversation.chat.turnTail')
  assert.equal(registeredSlots[2].meta.name, 'plugins.row.config')
  assert.equal(registeredSlots[2].meta.key, 'dsh-guards#guards')

  // Verify injected runner executes remote commands cleanly.
  const injected = registeredSlots[0].meta.inject('sess-42')
  const err = await injected.runCommand('/guards observe off')
  assert.equal(err, null)
  assert.deepEqual(JSON.parse(JSON.stringify(executedCommands)), [
    { sessionId: 'sess-42', line: '/guards observe off', attachments: [] },
  ])

  // Verify GuardsHeaderControl renders pill for wire projection.
  const guardsView = {
    observeOnly: true,
    trimMode: 'bounded-cut',
    enabled: { loop: true, stall: true, stop: true, reasoning: true, action: false, todo: true },
    lastEvent: {
      guard: 'loop',
      signature: 'verbatim-tail-repeat',
      channel: 'text',
      turn: 2,
      step: 3,
      action: 'observe',
      fireCount: 1,
      time: 123,
    },
  }
  const Header = registeredSlots[0].component
  const tree = Header({ useProjection: () => guardsView, runCommand: injected.runCommand })
  assert.equal(tree.type, 'div')
  assert.equal(tree.props['data-dsh-guards-control'], 'true')

  // Verify GuardsTurnBanner renders only for matching turn and supports todo guard disable button.
  const Banner = registeredSlots[1].component
  assert.equal(Banner({ turn: { turn: 1 }, useProjection: () => guardsView, runCommand: injected.runCommand }), null)
  const bannerTree = Banner({ turn: { turn: 2 }, useProjection: () => guardsView, runCommand: injected.runCommand })
  assert.equal(bannerTree.type, 'div')
  assert.equal(bannerTree.props['data-dsh-guards-banner'], 'observe')

  const todoBannerTree = Banner({
    turn: { turn: 3 },
    useProjection: () => ({
      ...guardsView,
      lastEvent: {
        guard: 'todo',
        signature: 'stale-steps',
        channel: 'turn',
        turn: 3,
        step: 9,
        action: 'nudge',
        fireCount: 1,
        time: 456,
      },
    }),
    runCommand: injected.runCommand,
  })
  assert.equal(todoBannerTree.type, 'div')
  assert.equal(todoBannerTree.props['data-dsh-guards-banner'], 'nudge')
  assert.equal(todoBannerTree.children[1].children[0], 'Disable todo')
})

test('guards projection wire view memoizes reference across unrelated events and validates with Zod v4', async () => {
  const req = createRequire('/path/to/dsh/package.json')
  const { z: zod } = await import(req.resolve('zod'))
  const def = buildGuardsProjectionDefinition(zod)
  assert.ok(def.wire)

  let state = createInitialProjectionState()
  const v1 = def.wire.view(state)
  def.wire.viewSchema.parse(v1)
  assert.equal(v1.observeOnly, true)
  assert.equal(v1.trimMode, 'bounded-cut')
  assert.equal(v1.enabled.reasoning, true)

  // Unrelated event (user/message) must preserve exact wire view reference.
  state = foldGuardsSessionEvent(state, {
    type: 'user/message',
    seq: 0,
    time: 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] },
  })
  const v2 = def.wire.view(state)
  assert.equal(Object.is(v1, v2), true)

  // Guard event updates the wire view reference.
  state = foldGuardsSessionEvent(state, {
    type: 'plugin:dsh-guards/event',
    seq: 1,
    time: 2,
    data: { guard: 'loop', signature: 'verbatim-tail-repeat', channel: 'text', turn: 1, step: 1, action: 'observe', fireCount: 1 },
  })
  const v3 = def.wire.view(state)
  assert.equal(Object.is(v2, v3), false)
  def.wire.viewSchema.parse(v3)
  assert.equal(v3.lastEvent.signature, 'verbatim-tail-repeat')
})

test('guards projection wire view stays Object.is-stable when concurrent sessions interleave', async () => {
  const req = createRequire('/path/to/dsh/package.json')
  const { z: zod } = await import(req.resolve('zod'))
  const def = buildGuardsProjectionDefinition(zod)

  let stateA = foldGuardsSessionEvent(createInitialProjectionState(), {
    type: 'plugin:dsh-guards/config',
    seq: 0,
    time: 1,
    data: { observeOnly: false, trimMode: 'bounded-cut', loop: true, stall: true, stop: true, action: false },
  })
  const stateB = foldGuardsSessionEvent(createInitialProjectionState(), {
    type: 'plugin:dsh-guards/config',
    seq: 0,
    time: 1,
    data: { observeOnly: true, trimMode: 'projection', loop: true, stall: false, stop: true, action: true },
  })

  const viewA1 = def.wire.view(stateA)
  const viewB1 = def.wire.view(stateB)
  assert.equal(viewA1.observeOnly, false)
  assert.equal(viewB1.observeOnly, true)
  assert.equal(viewA1.enabled.reasoning, true)

  // Session A folds an unrelated event after Session B rendered; Object.is identity must hold!
  stateA = foldGuardsSessionEvent(stateA, {
    type: 'tool/result',
    seq: 1,
    time: 2,
    data: { turn: 1, step: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } },
  })
  const viewA2 = def.wire.view(stateA)
  assert.equal(Object.is(viewA1, viewA2), true)
})

test('plugins.row.config GuardsConfigPage computes minimal set/unset mutation ops and validates bounds', () => {
  const mod = loadClientModule()
  const {
    GuardsConfigPage,
    computeMutationOps,
    computeResetOps,
    normalizeConfigSnapshot,
  } = mod._internal

  assert.equal(
    GuardsConfigPage({ view: 'summary' }),
    'Configure global defaults for loop, stall, stop, reasoning, action, and todo-nudge guards.',
  )

  const accepted = normalizeConfigSnapshot({
    observeOnly: true,
    trimMode: 'bounded-cut',
    guards: { loop: true, stall: true, stop: true, reasoning: true, action: false, todo: true },
    budgets: { todoIntervalSteps: 8, todoIntervalMinutes: 5, todoMaxReminderChars: 8192 },
  })
  assert.equal(accepted.guards.reasoning, true)
  assert.equal(accepted.budgets.reasoningBudgetTokens, '16000')
  assert.equal(accepted.budgets.reasoningTimeBudgetMs, '180000')
  assert.equal(accepted.budgets.reasoningHaltFire, '9')

  // No changes -> zero ops, zero errors.
  assert.deepEqual(JSON.parse(JSON.stringify(computeMutationOps(accepted, accepted))), { ops: [], errors: {} })

  // Editing observeOnly, guards.todo/reasoning, and budgets.todoIntervalSteps emits minimal nested set ops.
  const edited = {
    ...accepted,
    observeOnly: false,
    guards: { ...accepted.guards, todo: false, reasoning: false },
    budgets: { ...accepted.budgets, todoIntervalSteps: '12' },
  }
  const { ops, errors } = JSON.parse(JSON.stringify(computeMutationOps(edited, accepted)))
  assert.deepEqual(errors, {})
  assert.deepEqual(ops, [
    { op: 'set', path: ['observeOnly'], value: false },
    { op: 'set', path: ['guards', 'todo'], value: false },
    { op: 'set', path: ['guards', 'reasoning'], value: false },
    { op: 'set', path: ['budgets', 'todoIntervalSteps'], value: 12 },
  ])

  // Invalid todoMaxReminderChars < 681 produces field error and blocks ops.
  const bad = {
    ...accepted,
    budgets: { ...accepted.budgets, todoMaxReminderChars: '500' },
  }
  const badRes = computeMutationOps(bad, accepted)
  assert.ok(badRes.errors.todoMaxReminderChars)
  const badReasoning = computeMutationOps(
    { ...accepted, budgets: { ...accepted.budgets, reasoningBudgetTokens: '100' } },
    accepted,
  )
  assert.ok(badReasoning.errors.reasoningBudgetTokens)

  // Reset emits unset ops only for overridden paths present in user layer.
  const resetOps = JSON.parse(
    JSON.stringify(
      computeResetOps({
        observeOnly: false,
        guards: { todo: false, reasoning: false },
        budgets: { todoIntervalSteps: 12 },
      }),
    ),
  )
  assert.deepEqual(resetOps, [
    { op: 'unset', path: ['observeOnly'] },
    { op: 'unset', path: ['guards', 'todo'] },
    { op: 'unset', path: ['guards', 'reasoning'] },
    { op: 'unset', path: ['budgets', 'todoIntervalSteps'] },
  ])
})

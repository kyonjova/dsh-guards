import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSchemasteryConfig, createLiveConfig, readVolatile, resolveConfig } from '../lib/config.js'
import { importDshDependency } from './dsh-deps.js'

test('resolveConfig keeps mission guards and rejects invalid remaining budgets', () => {
  const config = resolveConfig({})
  assert.deepEqual(config.guards, { loop: true, stall: true, stop: true, reasoning: true })
  assert.equal(config.guards.action, undefined)
  assert.equal(config.guards.todo, undefined)
  assert.equal(config.budgets.reasoningBudgetTokens, 16000)
  assert.equal(config.budgets.reasoningTimeBudgetMs, 600000)
  assert.equal(config.budgets.loopHaltFire, 9)
  assert.equal(config.budgets.stopCloseoutTurns, 2)
  assert.equal(config.budgets.todoIntervalSteps, undefined)
  assert.equal(config.budgets.actionWarnCount, undefined)

  assert.throws(
    () => resolveConfig({ budgets: { reasoningBudgetTokens: 255 } }),
    /expected integer >= 256/,
  )
  assert.throws(() => resolveConfig({ budgets: { loopHaltFire: 0 } }), /expected integer >= 1/)
  assert.throws(() => resolveConfig({ budgets: { stopCloseoutTurns: -1 } }), /expected integer >= 0/)
})

test('Schemastery config and live Volatile updates cover remaining guard settings', async () => {
  const { default: z } = await importDshDependency('@deepseek-ai/schemastery')
  const Schema = buildSchemasteryConfig(z)
  assert.throws(() => Schema({ budgets: { reasoningBudgetTokens: 100 } }))
  assert.throws(() => Schema({ budgets: { loopHaltFire: 0 } }))

  const parsed = Schema({
    budgets: { reasoningBudgetTokens: 12000, stopCloseoutTurns: 3 },
    guards: { reasoning: false },
  })
  assert.equal(readVolatile(parsed.budgets.reasoningBudgetTokens), 12000)
  assert.equal(readVolatile(parsed.budgets.stopCloseoutTurns), 3)
  assert.equal(readVolatile(parsed.guards.reasoning), false)
  assert.equal(readVolatile(parsed.guards.loop), true)

  let liveObserve = true
  let liveReasoning = true
  let liveTokens = 16000
  const live = createLiveConfig({
    observeOnly: { get: () => liveObserve },
    guards: { reasoning: { get: () => liveReasoning } },
    budgets: { reasoningBudgetTokens: { get: () => liveTokens } },
  })
  assert.equal(live.observeOnly, true)
  assert.equal(live.guards.reasoning, true)
  assert.equal(live.budgets.reasoningBudgetTokens, 16000)
  liveObserve = false
  liveReasoning = false
  liveTokens = 12000
  assert.equal(live.observeOnly, false)
  assert.equal(live.guards.reasoning, false)
  assert.equal(live.budgets.reasoningBudgetTokens, 12000)
})

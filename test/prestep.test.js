import test from 'node:test'
import assert from 'node:assert/strict'
import { registerOutermostPreStep } from '../lib/turn-guard.js'
import { importDshDependency } from './dsh-deps.js'

test('H1 regression: registerOutermostPreStep stays outermost over prepended listeners in all load orders', async () => {
  const { Context } = await importDshDependency('@deepseek-ai/cordis')

  for (const order of ['guards-first', 'upstream-first', 'guards-then-child']) {
    const ctx = new Context()
    const callOrder = []

    const guardsPreStep = async (_payload, next) => {
      const decision = await next()
      callOrder.push('guards')
      return decision
    }

    const attachUpstream = (targetCtx) => {
      targetCtx.on(
        'agent/pre-step',
        async (_payload, next) => {
          const decision = await next()
          callOrder.push('upstream')
          return {
            ...decision,
            messages: [
              ...(decision.messages ?? []),
              {
                role: 'user',
                source: { kind: 'upstream' },
                content: [{ type: 'text', text: 'upstream marker' }],
              },
            ],
          }
        },
        { prepend: true },
      )
    }

    let disposeGuards
    if (order === 'guards-first') {
      disposeGuards = registerOutermostPreStep(ctx, guardsPreStep)
      attachUpstream(ctx)
    } else if (order === 'upstream-first') {
      attachUpstream(ctx)
      disposeGuards = registerOutermostPreStep(ctx, guardsPreStep)
    } else {
      disposeGuards = registerOutermostPreStep(ctx, guardsPreStep)
      ctx.plugin((childCtx) => attachUpstream(childCtx))
    }

    // Flush microtasks so internal/listener rebind completes.
    await new Promise((resolve) => setTimeout(resolve, 10))

    callOrder.length = 0
    const decision = await ctx.waterfall(
      'agent/pre-step',
      {},
      async () => ({ kind: 'enter', messages: [] }),
    )
    assert.equal(callOrder.filter((name) => name === 'guards').length, 1)
    assert.equal(
      callOrder.at(-1),
      'guards',
      `guards must unwind outermost in load order "${order}", got ${JSON.stringify(callOrder)}`,
    )
    assert.ok(decision.messages.some((message) => message.source.kind === 'upstream'))

    disposeGuards()
    await ctx.fiber.dispose()
  }
})

test('HIGH-1 regression: registerOutermostPreStep survives same-tick prepend followed by fiber.restart() and fiber.update() without INACTIVE_EFFECT', async () => {
  const { Context } = await importDshDependency('@deepseek-ai/cordis')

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
      await new Promise((resolve) => setTimeout(resolve, 10))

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
      await new Promise((resolve) => setTimeout(resolve, 15))

      assert.equal(
        uncaught.length,
        0,
        `expected zero uncaught errors on ${reloadAction}, got: ${uncaught.map((e) => e?.message).join('; ')}`,
      )

      callOrder.length = 0
      await ctx.waterfall('agent/pre-step', {}, async () => {
        callOrder.push('inner')
        return { kind: 'enter', messages: [] }
      })
      assert.equal(callOrder.filter((name) => name === 'guards').length, 1)
      assert.equal(callOrder.at(-1), 'guards')
    } finally {
      process.off('uncaughtException', onUncaught)
      await ctx.fiber.dispose()
    }
  }
})

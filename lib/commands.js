/**
 * Human slash command `/guards` registered on `ctx.commands`.
 *
 * Subcommands:
 *   /guards [status]
 *   /guards enable <loop|stall|stop|action|todo|all>
 *   /guards disable <loop|stall|stop|action|todo|all>
 *   /guards observe <on|off>
 */

import { CONFIG_RECORD_TYPE, recordPluginData, resolveEffectiveSettings } from './state.js'

const TOGGLE_KEYS = new Set(['loop', 'stall', 'stop', 'reasoning', 'action', 'todo'])

/**
 * Format current guard status for human display.
 */
function formatGuardsStatus(config, projState, turnState) {
  const eff = resolveEffectiveSettings(config, projState)
  const mode = eff.observeOnly ? `observe-only (trimMode=${eff.trimMode})` : `active (${eff.trimMode})`
  const lines = [
    `Guards mode: ${mode}`,
    `Enabled: loop=${eff.loop}  stall=${eff.stall}  stop=${eff.stop}  reasoning=${eff.reasoning}  action=${eff.action}  todo=${eff.todo}`,
  ]
  if (turnState) {
    lines.push(
        `Current turn (${turnState.turn}): loopFires=${turnState.totalLoopFires}/${config.budgets.loopHaltFire}, ` +
        `stallFires=${turnState.totalStallFires}/${config.budgets.stallHaltFire}, ` +
        `reasoningFires=${turnState.totalReasoningFires}/${config.budgets.reasoningHaltFire}, ` +
        `compactions=${turnState.compactionRounds}/${config.budgets.maxCompactionRounds}, ` +
        `stopContinuations=${turnState.stopState.continuationsUsed}/${turnState.stopState.activeCap}, ` +
        `actionHits=${turnState.actionTracker?.totalHits ?? 0}, ` +
        `todoNudges=${turnState.todoNudgesUsed ?? 0}, ` +
        `halted=${turnState.halted}`,
    )
  }
  if (projState?.lastEvent) {
    const e = projState.lastEvent
    lines.push(`Last event: ${e.guard}/${e.signature} on ${e.channel} -> ${e.action} (turn ${e.turn}, step ${e.step})`)
  } else {
    lines.push('Last event: none')
  }
  return lines.join('\n')
}

/**
 * Build the `/guards` CommandDefinition.
 */
export function createGuardsCommandDefinition(deps) {
  const { config, getProjectionState, getExistingTurnState, appendPluginRecord, logger } = deps

  return {
    name: 'guards',
    description: 'Inspect or toggle loop, stall, stop, reasoning, action, and todo guards for this session.',
    input: {
      hint: 'status | enable <guard|all> | disable <guard|all> | observe <on|off> | trim <bounded-cut|projection>',
    },
    handler(invocation) {
      const { agent, rawInput } = invocation
      const args = (rawInput ?? '').trim().split(/\s+/).filter(Boolean)
      const sub = (args[0] ?? 'status').toLowerCase()
      const projState = getProjectionState(agent.session)
      const eff = resolveEffectiveSettings(config, projState)

      if (sub === 'status') {
        return {
          kind: 'success',
          text: formatGuardsStatus(config, projState, getExistingTurnState(agent)),
        }
      }

      if (sub === 'observe') {
        const val = (args[1] ?? '').toLowerCase()
        if (val !== 'on' && val !== 'off') {
          return { kind: 'error', text: 'Usage: /guards observe <on|off>' }
        }
        const next = { ...eff, observeOnly: val === 'on' }
        recordPluginData(appendPluginRecord, agent.session, CONFIG_RECORD_TYPE, next, logger)
        return {
          kind: 'success',
          text: `Session guards set to ${next.observeOnly ? 'observe-only' : `active (${next.trimMode})`}.`,
        }
      }

      if (sub === 'trim') {
        const val = (args[1] ?? '').toLowerCase()
        if (val !== 'bounded-cut' && val !== 'projection') {
          return { kind: 'error', text: 'Usage: /guards trim <bounded-cut|projection>' }
        }
        const next = { ...eff, trimMode: val }
        recordPluginData(appendPluginRecord, agent.session, CONFIG_RECORD_TYPE, next, logger)
        return {
          kind: 'success',
          text: `Session trimMode set to "${val}".`,
        }
      }

      if (sub === 'enable' || sub === 'disable') {
        const target = (args[1] ?? '').toLowerCase()
        const flag = sub === 'enable'
        if (target !== 'all' && !TOGGLE_KEYS.has(target)) {
          return { kind: 'error', text: `Usage: /guards ${sub} <loop|stall|stop|reasoning|action|todo|all>` }
        }
        const keys = target === 'all' ? [...TOGGLE_KEYS] : [target]
        const next = { ...eff }
        for (const k of keys) next[k] = flag
        recordPluginData(appendPluginRecord, agent.session, CONFIG_RECORD_TYPE, next, logger)
        return {
          kind: 'success',
          text:
            target === 'all'
              ? `All guards (${keys.join(', ')}) ${flag ? 'enabled' : 'disabled'} for this session.`
              : `Guard "${target}" ${flag ? 'enabled' : 'disabled'} for this session.`,
        }
      }

      return {
        kind: 'error',
        text: 'Usage: /guards [status | enable <loop|stall|stop|reasoning|action|todo|all> | disable <loop|stall|stop|reasoning|action|todo|all> | observe <on|off> | trim <bounded-cut|projection>]',
      }
    },
  }
}

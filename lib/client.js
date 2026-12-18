window.__ModuleLoader__.load({
  id: 'dsh-guards',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    const PLUGIN_ID = 'dsh-guards'
    const STYLE_ID = 'dsh-guards/GuardsControl.css'
    const CSS = `
.dshg_wrap{position:relative;display:inline-flex;align-items:center}
.dshg_pill{box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 9px;border-radius:var(--dsw-radius-sm,6px);border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-card-fill,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;white-space:nowrap}
.dshg_pill:hover{background:var(--dsw-alias-card-fill-hover,rgba(128,128,128,.14))}
.dshg_dot{width:7px;height:7px;border-radius:999px;flex:none;background:var(--dsw-alias-label-tertiary,#888)}
.dshg_dot_active{background:var(--dsw-alias-state-business-primary,#2563eb)}
.dshg_dot_observe{background:#d97706}
.dshg_dot_alert{background:var(--dsw-alias-state-error-primary,#dc2626)}
.dshg_pop{position:absolute;top:calc(100% + 6px);right:0;z-index:80;width:270px;box-sizing:border-box;padding:12px;border-radius:var(--dsw-radius-lg,10px);border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-surface-elevated,var(--dsw-alias-card-fill,#1b1c20));color:var(--dsw-alias-label-primary,inherit);box-shadow:0 10px 30px rgba(0,0,0,.22);display:flex;flex-direction:column;gap:10px;font-size:12px}
.dshg_hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;font-size:13px}
.dshg_sub{color:var(--dsw-alias-label-secondary,#9ca3af);font-size:11px;font-weight:400}
.dshg_row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dshg_btn{box-sizing:border-box;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-button-floating-fill,transparent);color:var(--dsw-alias-label-primary,inherit);padding:3px 8px;font:inherit;font-size:11px;font-weight:500;cursor:pointer}
.dshg_btn:hover:not(:disabled){background:var(--dsw-alias-card-fill-hover,rgba(128,128,128,.14))}
.dshg_btn:disabled{opacity:.55;cursor:default}
.dshg_btn_on{border-color:var(--dsw-alias-state-business-primary,#2563eb);color:var(--dsw-alias-state-business-primary,#2563eb)}
.dshg_grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dshg_event{padding:7px 8px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-card-tile-fill,rgba(128,128,128,.08));font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,#9ca3af)}
.dshg_err{color:var(--dsw-alias-state-error-primary,#dc2626);font-size:11px}
.dshg_banner{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;margin-top:6px;border-radius:var(--dsw-radius-md,8px);border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-card-fill,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit);font-size:12px;line-height:18px}
.dshg_banner_alert{border-color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshg_banner_observe{border-color:#d97706}
.dshg_banner_info{border-color:var(--dsw-alias-state-business-primary,#2563eb)}
.dshg_cfg{display:flex;flex-direction:column;gap:14px;max-width:720px;color:var(--dsw-alias-label-primary,inherit);font-size:13px}
.dshg_cfg_card{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:var(--dsw-radius-lg,10px);border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.26));background:var(--dsw-alias-card-fill,rgba(128,128,128,.06))}
.dshg_cfg_title{font-size:13px;font-weight:600;margin:0;color:var(--dsw-alias-label-primary,inherit)}
.dshg_cfg_hint{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af);margin:0;line-height:1.45}
.dshg_cfg_row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;border-top:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16))}
.dshg_cfg_row:first-of-type{border-top:none;padding-top:0}
.dshg_cfg_meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.dshg_cfg_label{font-size:12px;font-weight:500;display:inline-flex;align-items:center;gap:6px}
.dshg_cfg_badge{font-size:10px;font-weight:500;padding:1px 5px;border-radius:999px;border:0.5px solid var(--dsw-alias-state-business-primary,#2563eb);color:var(--dsw-alias-state-business-primary,#2563eb)}
.dshg_cfg_num_grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}
.dshg_cfg_field{display:flex;flex-direction:column;gap:4px}
.dshg_cfg_input{box-sizing:border-box;width:100%;height:30px;padding:0 9px;border-radius:var(--dsw-radius-sm,6px);border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.32));background:var(--dsw-alias-card-tile-fill,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px}
.dshg_cfg_input_err{border-color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshg_cfg_seg{display:inline-flex;gap:4px}
.dshg_cfg_actions{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dshg_cfg_btns{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dshg_cfg_pri{border-color:var(--dsw-alias-state-business-primary,#2563eb);background:var(--dsw-alias-state-business-primary,#2563eb);color:#fff}
.dshg_cfg_pri:hover:not(:disabled){opacity:.92;background:var(--dsw-alias-state-business-primary,#2563eb)}
.dshg_cfg_ok{color:#16a34a;font-size:12px}
.dshg_cfg_details>summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,inherit);list-style:none;display:flex;align-items:center;justify-content:space-between}
.dshg_cfg_details[open]>summary{margin-bottom:10px}
`

    function ensureStyles() {
      if (typeof document === 'undefined') return
      if (document.querySelector('style[data-plugin-css=' + JSON.stringify(STYLE_ID) + ']')) return
      const tag = document.createElement('style')
      tag.dataset.plugin = PLUGIN_ID
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    function severityClass(action) {
      if (action === 'halt' || action === 'terminal') return 'alert'
      if (action === 'observe') return 'observe'
      return 'info'
    }

    function formatEventLine(ev) {
      if (!ev) return 'No guard events in this session.'
      return `${ev.guard}/${ev.signature} (${ev.channel}) → ${ev.action} · T${ev.turn}S${ev.step} (fire #${ev.fireCount})`
    }

    function GuardsHeaderControl({ useProjection, runCommand }) {
      const guards = useProjection('guards')
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [err, setErr] = React.useState(null)
      const wrapRef = React.useRef(null)

      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return
        const onDown = (e) => {
          if (wrapRef.current && !wrapRef.current.contains(e.target)) {
            setOpen(false)
          }
        }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
      }, [open])

      if (!guards) return null

      const execCmd = async (line) => {
        setBusy(true)
        setErr(null)
        try {
          const failure = await runCommand(line)
          if (failure) setErr(failure)
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e))
        } finally {
          setBusy(false)
        }
      }

      const lastAction = guards.lastEvent?.action
      const dotClass =
        lastAction === 'halt' || lastAction === 'terminal'
          ? 'dshg_dot dshg_dot_alert'
          : guards.observeOnly
            ? 'dshg_dot dshg_dot_observe'
            : 'dshg_dot dshg_dot_active'

      const modeLabel = guards.observeOnly ? 'Guards · Observe' : 'Guards · Active'

      const guardKeys = ['loop', 'stall', 'stop', 'reasoning', 'action', 'todo']

      return h(
        'div',
        { className: 'dshg_wrap', ref: wrapRef, 'data-dsh-guards-control': 'true' },
        h(
          'button',
          {
            type: 'button',
            className: 'dshg_pill',
            title: `dsh-guards (${guards.observeOnly ? 'observe-only' : guards.trimMode})`,
            'aria-expanded': open,
            onClick: () => setOpen((v) => !v),
          },
          h('span', { className: dotClass, 'aria-hidden': true }),
          modeLabel,
        ),
        open &&
          h(
            'div',
            { className: 'dshg_pop', role: 'dialog', 'aria-label': 'Guards controls' },
            h(
              'div',
              { className: 'dshg_hdr' },
              h('span', null, 'Session Guards'),
              h('span', { className: 'dshg_sub' }, guards.trimMode),
            ),
            h(
              'div',
              { className: 'dshg_row' },
              h('span', null, 'Intervention mode'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshg_btn' + (guards.observeOnly ? '' : ' dshg_btn_on'),
                  disabled: busy,
                  onClick: () => execCmd(guards.observeOnly ? '/guards observe off' : '/guards observe on'),
                },
                guards.observeOnly ? 'Observe-only → Active' : 'Active → Observe-only',
              ),
            ),
            h(
              'div',
              { className: 'dshg_row' },
              h('span', null, 'Trim mode'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshg_btn',
                  disabled: busy,
                  onClick: () =>
                    execCmd(
                      guards.trimMode === 'projection' ? '/guards trim bounded-cut' : '/guards trim projection',
                    ),
                },
                guards.trimMode === 'projection' ? 'projection → bounded-cut' : 'bounded-cut → projection',
              ),
            ),
            h(
              'div',
              { className: 'dshg_grid' },
              ...guardKeys.map((key) => {
                const isOn = Boolean(guards.enabled?.[key])
                return h(
                  'button',
                  {
                    key,
                    type: 'button',
                    className: 'dshg_btn' + (isOn ? ' dshg_btn_on' : ''),
                    disabled: busy,
                    onClick: () => execCmd(`/guards ${isOn ? 'disable' : 'enable'} ${key}`),
                  },
                  `${key}: ${isOn ? 'on' : 'off'}`,
                )
              }),
            ),
            h('div', { className: 'dshg_event' }, formatEventLine(guards.lastEvent)),
            err && h('div', { className: 'dshg_err', role: 'status' }, err),
          ),
      )
    }

    function GuardsTurnBanner({ turn, useProjection, runCommand }) {
      const guards = useProjection('guards')
      const [busy, setBusy] = React.useState(false)
      if (!guards || !guards.lastEvent) return null
      const ev = guards.lastEvent
      if (Number(ev.turn) !== Number(turn?.turn)) return null

      const sev = severityClass(ev.action)
      const toggleableGuards = ['loop', 'stall', 'stop', 'reasoning', 'action', 'todo']
      const toggleGuard = async () => {
        if (!toggleableGuards.includes(ev.guard)) return
        setBusy(true)
        try {
          await runCommand(`/guards disable ${ev.guard}`)
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        { className: `dshg_banner dshg_banner_${sev}`, role: 'status', 'data-dsh-guards-banner': ev.action },
        h('span', null, formatEventLine(ev)),
        toggleableGuards.includes(ev.guard) &&
          Boolean(guards.enabled?.[ev.guard]) &&
          h(
            'button',
            {
              type: 'button',
              className: 'dshg_btn',
              disabled: busy,
              onClick: toggleGuard,
            },
            `Disable ${ev.guard}`,
          ),
      )
    }

    const CONFIG_ROW_KEY = 'dsh-guards#guards'

    const GUARD_META = [
      { key: 'todo', label: 'Todo nudge', hint: 'Mid-turn advisory reminder when an open todo list stays unchanged. Runs independently of observe-only.' },
      { key: 'loop', label: 'Loop guard', hint: 'Detects repetitive text, reasoning, or tool-argument loops and escalates steer → compact → halt.' },
      { key: 'stall', label: 'Stall guard', hint: 'Catches premature stop completions (eaten tool calls, silent stops, trailing colons, unexecuted intent).' },
      { key: 'stop', label: 'Stop guard', hint: 'Gates clean turn stops when open todo items remain, with progress-reset continuations.' },
      { key: 'reasoning', label: 'Reasoning guard', hint: 'Interrupts coherent reasoning that exceeds the per-step token or wall-clock budget before a tool call or answer.' },
      { key: 'action', label: 'Action guard', hint: 'Warns on repeated identical tool calls, unchanged reads, and stubs large duplicate outputs.' },
    ]

    const TODO_BUDGET_FIELDS = [
      { key: 'todoIntervalSteps', label: 'Reminder step interval', hint: 'Assistant steps since last todo_write or reminder (min 1).', min: 1 },
      { key: 'todoIntervalMinutes', label: 'Reminder minute interval', hint: 'Wall-clock minutes since last todo_write or reminder (0 disables).', min: 0 },
      { key: 'todoMaxReminderChars', label: 'Max reminder characters', hint: 'Character cap on injected checklist text (min 681).', min: 681 },
    ]

    const ADVANCED_BUDGET_FIELDS = [
      { key: 'maxCompactionRounds', label: 'Max compaction rounds', min: 0 },
      { key: 'firesPerCompaction', label: 'Fires per compaction', min: 1 },
      { key: 'loopHaltFire', label: 'Loop halt fire limit', min: 1 },
      { key: 'stallHaltFire', label: 'Stall halt fire limit', min: 1 },
      { key: 'reasoningHaltFire', label: 'Reasoning halt fire limit', min: 1 },
      { key: 'reasoningBudgetTokens', label: 'Reasoning token budget', hint: 'Approximate reasoning tokens per step (ceil(chars / 4), min 256).', min: 256 },
      { key: 'reasoningTimeBudgetMs', label: 'Reasoning time budget (ms)', hint: 'Wall-clock reasoning budget per step; 0 disables (min 0).', min: 0 },
      { key: 'stopBaseCap', label: 'Stop base cap', min: 1 },
      { key: 'stopMaxResets', label: 'Stop max progress resets', min: 0 },
      { key: 'stopAbsoluteCap', label: 'Stop absolute cap', min: 1 },
      { key: 'stopCloseoutTurns', label: 'Stop closeout turns', min: 0 },
      { key: 'maxNoFinishRetries', label: 'Max no-finish retries', min: 0 },
      { key: 'actionWarnCount', label: 'Action warn count', min: 2 },
      { key: 'actionFirmCount', label: 'Action firm count', min: 3 },
      { key: 'actionResultStreak', label: 'Action identical result streak', min: 2 },
      { key: 'actionLargeStubChars', label: 'Action large stub chars', min: 512 },
    ]

    const ALL_BUDGET_FIELDS = [...TODO_BUDGET_FIELDS, ...ADVANCED_BUDGET_FIELDS]

    function normalizeConfigSnapshot(value) {
      const v = value && typeof value === 'object' ? value : {}
      const g = v.guards && typeof v.guards === 'object' ? v.guards : {}
      const b = v.budgets && typeof v.budgets === 'object' ? v.budgets : {}
      return {
        observeOnly: typeof v.observeOnly === 'boolean' ? v.observeOnly : true,
        trimMode: v.trimMode === 'projection' ? 'projection' : 'bounded-cut',
        guards: {
          loop: typeof g.loop === 'boolean' ? g.loop : true,
          stall: typeof g.stall === 'boolean' ? g.stall : true,
          stop: typeof g.stop === 'boolean' ? g.stop : true,
          reasoning: typeof g.reasoning === 'boolean' ? g.reasoning : true,
          action: typeof g.action === 'boolean' ? g.action : false,
          todo: typeof g.todo === 'boolean' ? g.todo : true,
        },
        budgets: {
          maxCompactionRounds: String(b.maxCompactionRounds ?? 2),
          firesPerCompaction: String(b.firesPerCompaction ?? 3),
          loopHaltFire: String(b.loopHaltFire ?? 9),
          stallHaltFire: String(b.stallHaltFire ?? 9),
          reasoningHaltFire: String(b.reasoningHaltFire ?? 9),
          reasoningBudgetTokens: String(b.reasoningBudgetTokens ?? 16000),
          reasoningTimeBudgetMs: String(b.reasoningTimeBudgetMs ?? 180000),
          stopBaseCap: String(b.stopBaseCap ?? 10),
          stopMaxResets: String(b.stopMaxResets ?? 10),
          stopAbsoluteCap: String(b.stopAbsoluteCap ?? 110),
          stopCloseoutTurns: String(b.stopCloseoutTurns ?? 2),
          maxNoFinishRetries: String(b.maxNoFinishRetries ?? 2),
          actionWarnCount: String(b.actionWarnCount ?? 3),
          actionFirmCount: String(b.actionFirmCount ?? 5),
          actionResultStreak: String(b.actionResultStreak ?? 3),
          actionLargeStubChars: String(b.actionLargeStubChars ?? 8000),
          todoIntervalSteps: String(b.todoIntervalSteps ?? 8),
          todoIntervalMinutes: String(b.todoIntervalMinutes ?? 5),
          todoMaxReminderChars: String(b.todoMaxReminderChars ?? 8192),
        },
      }
    }

    function hasOwnPath(obj, path) {
      let cur = obj
      for (const seg of path) {
        if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, seg)) return false
        cur = cur[seg]
      }
      return cur !== undefined
    }

    function validateDraftBudgets(draft) {
      const errors = {}
      const parsed = {}
      for (const f of ALL_BUDGET_FIELDS) {
        const raw = String(draft.budgets[f.key] ?? '').trim()
        if (!/^\d+$/.test(raw)) {
          errors[f.key] = `Must be an integer >= ${f.min}`
          continue
        }
        const num = Number(raw)
        if (!Number.isSafeInteger(num) || num < f.min) {
          errors[f.key] = `Must be >= ${f.min}`
          continue
        }
        parsed[f.key] = num
      }
      return { errors, parsed }
    }

    function computeMutationOps(draft, accepted) {
      const ops = []
      if (draft.observeOnly !== accepted.observeOnly) {
        ops.push({ op: 'set', path: ['observeOnly'], value: draft.observeOnly })
      }
      if (draft.trimMode !== accepted.trimMode) {
        ops.push({ op: 'set', path: ['trimMode'], value: draft.trimMode })
      }
      for (const gm of GUARD_META) {
        if (draft.guards[gm.key] !== accepted.guards[gm.key]) {
          ops.push({ op: 'set', path: ['guards', gm.key], value: draft.guards[gm.key] })
        }
      }
      const { errors, parsed } = validateDraftBudgets(draft)
      if (Object.keys(errors).length === 0) {
        for (const f of ALL_BUDGET_FIELDS) {
          if (String(parsed[f.key]) !== accepted.budgets[f.key]) {
            ops.push({ op: 'set', path: ['budgets', f.key], value: parsed[f.key] })
          }
        }
      }
      return { ops, errors }
    }

    function computeResetOps(userObj) {
      const ops = []
      if (!userObj || typeof userObj !== 'object') return ops
      if (hasOwnPath(userObj, ['observeOnly'])) ops.push({ op: 'unset', path: ['observeOnly'] })
      if (hasOwnPath(userObj, ['trimMode'])) ops.push({ op: 'unset', path: ['trimMode'] })
      for (const gm of GUARD_META) {
        if (hasOwnPath(userObj, ['guards', gm.key])) ops.push({ op: 'unset', path: ['guards', gm.key] })
      }
      for (const f of ALL_BUDGET_FIELDS) {
        if (hasOwnPath(userObj, ['budgets', f.key])) ops.push({ op: 'unset', path: ['budgets', f.key] })
      }
      return ops
    }

    function GuardsConfigForm({ form }) {
      const state = form?.state
      const accepted = React.useMemo(() => normalizeConfigSnapshot(state?.value), [state?.value])
      const syncKey = React.useMemo(
        () => (state?.status === 'ready' ? `${state.revision}:${JSON.stringify(accepted)}` : null),
        [state?.status, state?.revision, accepted],
      )
      const [draft, setDraft] = React.useState(accepted)
      const [saving, setSaving] = React.useState(false)
      const [err, setErr] = React.useState(null)
      const [savedMsg, setSavedMsg] = React.useState(null)
      const lastSyncRef = React.useRef(syncKey)

      React.useEffect(() => {
        if (syncKey !== null && syncKey !== lastSyncRef.current) {
          lastSyncRef.current = syncKey
          setDraft(accepted)
        }
      }, [syncKey, accepted])

      if (!form || !state || state.status === 'loading') {
        return h('div', { className: 'dshg_cfg' }, h('p', { className: 'dshg_cfg_hint' }, 'Loading dsh-guards configuration…'))
      }
      if (state.status === 'unavailable') {
        return h('div', { className: 'dshg_cfg' }, h('p', { className: 'dshg_cfg_hint' }, 'Configuration is unavailable while the guards component is stopped.'))
      }

      const { ops, errors } = computeMutationOps(draft, accepted)
      const hasErrors = Object.keys(errors).length > 0
      const isDirty = ops.length > 0 || hasErrors
      const resetOps = computeResetOps(state.user)
      const writable = Boolean(state.writable)

      const onSave = async () => {
        if (!writable || hasErrors || ops.length === 0) return
        setSaving(true)
        setErr(null)
        setSavedMsg(null)
        try {
          const ok = await form.mutate(ops, state.revision)
          if (ok) {
            setSavedMsg('Saved — new defaults apply live.')
          } else {
            setErr('Host rejected configuration update (reload and try again).')
          }
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e))
        } finally {
          setSaving(false)
        }
      }

      const onDiscard = () => {
        setDraft(accepted)
        setErr(null)
        setSavedMsg(null)
      }

      const onReset = async () => {
        if (!writable || resetOps.length === 0) return
        setSaving(true)
        setErr(null)
        setSavedMsg(null)
        try {
          const ok = await form.mutate(resetOps, state.revision)
          if (ok) {
            setSavedMsg('Reset to bundled defaults.')
          } else {
            setErr('Host rejected reset (reload and try again).')
          }
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e))
        } finally {
          setSaving(false)
        }
      }

      const renderBudgetField = (f) => {
        const overridden = hasOwnPath(state.user, ['budgets', f.key])
        const fieldErr = errors[f.key]
        return h(
          'label',
          { key: f.key, className: 'dshg_cfg_field' },
          h(
            'span',
            { className: 'dshg_cfg_label' },
            f.label,
            overridden && h('span', { className: 'dshg_cfg_badge' }, 'custom'),
          ),
          h('input', {
            type: 'number',
            min: f.min,
            step: 1,
            disabled: !writable || saving,
            className: 'dshg_cfg_input' + (fieldErr ? ' dshg_cfg_input_err' : ''),
            value: draft.budgets[f.key],
            onChange: (e) => {
              setSavedMsg(null)
              const val = e.target.value
              setDraft((prev) => ({ ...prev, budgets: { ...prev.budgets, [f.key]: val } }))
            },
          }),
          f.hint && h('span', { className: 'dshg_cfg_hint' }, f.hint),
          fieldErr && h('span', { className: 'dshg_err' }, fieldErr),
        )
      }

      return h(
        'div',
        { className: 'dshg_cfg', 'data-dsh-guards-config': 'true' },
        h(
          'div',
          { className: 'dshg_cfg_card' },
          h('h4', { className: 'dshg_cfg_title' }, 'Global Mode'),
          h(
            'div',
            { className: 'dshg_cfg_row' },
            h(
              'div',
              { className: 'dshg_cfg_meta' },
              h(
                'span',
                { className: 'dshg_cfg_label' },
                'Observe-only mode',
                hasOwnPath(state.user, ['observeOnly']) && h('span', { className: 'dshg_cfg_badge' }, 'custom'),
              ),
              h('span', { className: 'dshg_cfg_hint' }, 'Log loop/stall/stop/reasoning/action hits without cutting streams or steering. Todo nudge still runs when enabled.'),
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: !writable || saving,
                className: 'dshg_btn' + (draft.observeOnly ? '' : ' dshg_btn_on'),
                onClick: () => {
                  setSavedMsg(null)
                  setDraft((prev) => ({ ...prev, observeOnly: !prev.observeOnly }))
                },
              },
              draft.observeOnly ? 'Observe-only' : 'Active',
            ),
          ),
          h(
            'div',
            { className: 'dshg_cfg_row' },
            h(
              'div',
              { className: 'dshg_cfg_meta' },
              h(
                'span',
                { className: 'dshg_cfg_label' },
                'Trim mode',
                hasOwnPath(state.user, ['trimMode']) && h('span', { className: 'dshg_cfg_badge' }, 'custom'),
              ),
              h('span', { className: 'dshg_cfg_hint' }, 'bounded-cut preserves full cross-profile log compatibility; projection trims loop prefixes via ignorable records.'),
            ),
            h(
              'div',
              { className: 'dshg_cfg_seg' },
              ['bounded-cut', 'projection'].map((mode) =>
                h(
                  'button',
                  {
                    key: mode,
                    type: 'button',
                    disabled: !writable || saving,
                    className: 'dshg_btn' + (draft.trimMode === mode ? ' dshg_btn_on' : ''),
                    onClick: () => {
                      setSavedMsg(null)
                      setDraft((prev) => ({ ...prev, trimMode: mode }))
                    },
                  },
                  mode,
                ),
              ),
            ),
          ),
        ),

        h(
          'div',
          { className: 'dshg_cfg_card' },
          h('h4', { className: 'dshg_cfg_title' }, 'Enabled Guards (Default for New Sessions)'),
          ...GUARD_META.map((gm) => {
            const isOn = Boolean(draft.guards[gm.key])
            return h(
              'div',
              { key: gm.key, className: 'dshg_cfg_row' },
              h(
                'div',
                { className: 'dshg_cfg_meta' },
                h(
                  'span',
                  { className: 'dshg_cfg_label' },
                  gm.label,
                  hasOwnPath(state.user, ['guards', gm.key]) && h('span', { className: 'dshg_cfg_badge' }, 'custom'),
                ),
                h('span', { className: 'dshg_cfg_hint' }, gm.hint),
              ),
              h(
                'button',
                {
                  type: 'button',
                  disabled: !writable || saving,
                  className: 'dshg_btn' + (isOn ? ' dshg_btn_on' : ''),
                  onClick: () => {
                    setSavedMsg(null)
                    setDraft((prev) => ({
                      ...prev,
                      guards: { ...prev.guards, [gm.key]: !prev.guards[gm.key] },
                    }))
                  },
                },
                isOn ? 'Enabled' : 'Disabled',
              ),
            )
          }),
        ),

        h(
          'div',
          { className: 'dshg_cfg_card' },
          h('h4', { className: 'dshg_cfg_title' }, 'Todo Nudge Cadence'),
          h('div', { className: 'dshg_cfg_num_grid' }, ...TODO_BUDGET_FIELDS.map(renderBudgetField)),
        ),

        h(
          'details',
          { className: 'dshg_cfg_card dshg_cfg_details' },
          h('summary', null, 'Advanced Guard Budgets (Loop / Stall / Stop / Action)'),
          h('div', { className: 'dshg_cfg_num_grid' }, ...ADVANCED_BUDGET_FIELDS.map(renderBudgetField)),
        ),

        h(
          'div',
          { className: 'dshg_cfg_actions' },
          h(
            'div',
            { className: 'dshg_cfg_btns' },
            h(
              'button',
              {
                type: 'button',
                disabled: !writable || saving || !isDirty || hasErrors,
                className: 'dshg_btn' + (isDirty && !hasErrors ? ' dshg_cfg_pri' : ''),
                onClick: onSave,
              },
              saving ? 'Saving…' : 'Save changes',
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: saving || !isDirty,
                className: 'dshg_btn',
                onClick: onDiscard,
              },
              'Discard',
            ),
            resetOps.length > 0 &&
              h(
                'button',
                {
                  type: 'button',
                  disabled: !writable || saving,
                  className: 'dshg_btn',
                  onClick: onReset,
                },
                'Reset to defaults',
              ),
          ),
          err && h('span', { className: 'dshg_err', role: 'alert' }, err),
          !err && savedMsg && h('span', { className: 'dshg_cfg_ok', role: 'status' }, savedMsg),
          !writable && h('span', { className: 'dshg_cfg_hint' }, 'Read-only profile'),
        ),
      )
    }

    function GuardsConfigPage({ view, form }) {
      if (view === 'summary') {
        return 'Configure global defaults for loop, stall, stop, reasoning, action, and todo-nudge guards.'
      }
      return h(GuardsConfigForm, { form })
    }

    const inject = ['slots', 'remote', 'remote.commands']

    function apply(ctx) {
      ensureStyles()

      const makeRunner = (sessionId) => ({
        runCommand: async (line) => {
          const result = await ctx.remote.commands.execute(sessionId, line, [])
          if (!result || !result.ok) {
            return result?.error ? `${result.error.message} (${result.error.code})` : `command failed: ${line}`
          }
          if (result.value === undefined) return `unknown command: ${line}`
          return null
        },
      })

      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.utilities',
            id: PLUGIN_ID,
            order: 90,
            inject: makeRunner,
          },
          GuardsHeaderControl,
        ),
      )

      ctx.slots.inject('conversation.chat.turnTail', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: PLUGIN_ID,
            order: 95,
            inject: makeRunner,
          },
          GuardsTurnBanner,
        ),
      )

      ctx.slots.inject('plugins.row.config', () =>
        ctx.slots.register(
          {
            name: 'plugins.row.config',
            key: CONFIG_ROW_KEY,
          },
          GuardsConfigPage,
        ),
      )
    }

    exports.inject = inject
    exports.apply = apply
    exports._internal = {
      GuardsHeaderControl,
      GuardsTurnBanner,
      GuardsConfigPage,
      computeMutationOps,
      computeResetOps,
      normalizeConfigSnapshot,
      validateDraftBudgets,
      formatEventLine,
      severityClass,
    }
    return module.exports
  },
})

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

      const guardKeys = ['loop', 'stall', 'stop', 'action', 'todo']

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
      const toggleableGuards = ['loop', 'stall', 'stop', 'action', 'todo']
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

    const inject = ['slots', 'remote.commands']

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
    }

    exports.inject = inject
    exports.apply = apply
    exports._internal = { GuardsHeaderControl, GuardsTurnBanner, formatEventLine, severityClass }
    return module.exports
  },
})

# `dsh-guards`

Loop, stall, stop, reasoning-runaway, and no-finish runtime guards for DeepSeek Harness (`@deepseek-ai/dsh` `>=0.2.2-rc.5 <0.4.0-0`).

## Installation & Rollback

### Install

Install the published package into the `web` profile:

```sh
dsh plugin --profile web add dsh-guards
```

Restart the running `dsh` web process after installing so the new plugin code
and configuration load.

To install directly from a local checkout instead:

```sh
dsh plugin --profile web add "file:$(pwd)"
```

To install across all local profiles (`web`, `dsh-tui`, `acp`, `headless`):

```sh
for p in web dsh-tui acp headless; do
  dsh plugin --profile "$p" add dsh-guards
done
```

For local-checkout installs, `file:` dependencies are copied into each
profile's `node_modules`, not symlinked. Re-run the install after every code
change to refresh the installed copies, then restart the running process for
each profile (`web` when your `dsh` web process restarts; restart `dsh-tui`,
`acp`, or `headless` when those processes next start).

### Recommended active configuration (all profiles)

The bundled [cordis.patch.yml](./cordis.patch.yml) keeps the conservative
`observeOnly: true` default for first-time rollouts. For a working local
deployment, enable active intervention in each profile's
`~/.dsh/profiles/<profile>/cordis.patch.yml` with an id-targeted override:

```yaml
- id: guards
  name: dsh-guards
  config:
    observeOnly: false
    trimMode: projection
    guards:
      loop: true
      stall: true
      stop: true
      reasoning: true
      action: true
      todo: true
```

This enables loop, stall, stop, reasoning, action, and todo guards with projection-based
request trimming while preserving raw stored transcripts. Apply the same block
to `web`, `dsh-tui`, `acp`, and `headless` so every profile uses the same
active policy; each profile's patch layer overrides the bundle defaults
independently. Restart the profile's process after editing, or use `/guards`
in a session for temporary per-session overrides.

### Uninstall / Rollback

Remove from the `web` profile and restart the running `dsh` web process:

```sh
dsh plugin --profile web remove dsh-guards
```

Or remove from all local profiles:

```sh
for p in web dsh-tui acp headless; do
  dsh plugin --profile "$p" remove dsh-guards
done
```

Existing session logs remain readable after uninstalling because `plugin:dsh-guards/*` records are stored with `ignorable: true`.

## Scope

`dsh-guards` installs six coordinated guards and one stream-liveness safeguard around DSH's event-sourced agent loop without duplicating protections DSH adapters already ship (`streamIdleTimeoutMs` 5-minute idle timeout and `EMPTY_RESPONSE` empty-block retry):

| Guard | Hook Point | Purpose |
|---|---|---|
| **Loop guard** | `llm/stream` + `agent/turn-stopping` | Detects 10 repetition/thrash signatures independently across `text`, `reasoning`, and per-tool-call JSON deltas with false-positive gates (code fences, blockquotes, >90% whitespace, multi-line ASCII art, concrete technical anchors). |
| **Reasoning guard** | `llm/stream` + `agent/turn-stopping` | Bounds coherent reasoning per step by estimated tokens (`ceil(chars / 4)`) and optional wall-clock time. Emits `reasoning-runaway` in observe-only mode; in active mode cuts the stream, steers toward a concrete tool call or concise answer, and in projection mode drops the runaway reasoning from the next model request while preserving raw history. Resets per step/tool progress; compaction summaries are exempt. |
| **No-finish reconcile** | `llm/stream` + `agent/request-error` | Converts provider streams that drain without a terminal `finish` chunk into retryable `STREAM_NO_FINISH` failures with a bounded retry budget. |
| **Stall guard** | `agent/turn-stopping` | Classifies premature `stop` completions: stranded tool-call markup (`eaten-call`), stray closing tags (`stray-closer`), echoed harness markers (`marker-echo`), reasoning-only stops (`silent`), trailing colons (`colon`), and unexecuted intent (`intent-without-action`). |
| **Stop guard** | `agent/turn-stopping` | Gates clean stops against `dsh-tool-todo` (`todo/write`) open items with a progress-reset continuation budget and closeout turns. Backs off automatically when an active `ctx.goals` objective is armed. |
| **Action guard** | `tools/post-execute` | Tracks canonical `(tool_name, normalized_arguments)` calls, consecutive identical result-hash streaks, unchanged reads (reset on file mutations), and large byte-identical duplicate output stubbing. Exempts polling/wait tools; off by default (`guards.action: false`). |
| **Todo nudge** | `agent/pre-step` | Injects an advisory `<system-reminder>` with the current unfinished `todo_write` checklist when an active todo list remains unchanged for `todoIntervalSteps` (default `8`) assistant steps or `todoIntervalMinutes` (default `5`) wall-clock minutes. Fires only when `todo_write` is exposed as a direct native tool (e.g., `standard` and `cordis` presets; skipped in `chat`, `minimal`, and `ptc`), skips stale lists from unrelated turns, avoids double-firing alongside upstream `dsh-tool-todo` reminders, yields to `dsh-guards` steers on the same step, and runs independently of `observeOnly` (`guards.todo: true` by default). |

## Defaults & Compatibility

- **`observeOnly: true` (default):** Interventional guards (`loop`, `stall`, `stop`, `reasoning`, `action`) run and log `plugin:dsh-guards/event` records without cutting streams, steering, or compacting. Switch globally in `cordis.patch.yml` or per-session via `/guards observe off`. The advisory `todo` nudge is controlled independently by `guards.todo` (default `true`) and still injects reminders while `observeOnly: true`.
- **Reasoning budget (default enabled):** `guards.reasoning: true`, `budgets.reasoningBudgetTokens: 16000` (~64k chars at the documented `ceil(chars / 4)` estimate), `budgets.reasoningTimeBudgetMs: 600000` (10 minutes; 0 disables the time trigger), and `budgets.reasoningHaltFire: 9`. The reasoning budget shares compaction rounds with loop/stall escalation and counts are reset on compaction. `/guards disable reasoning` disables it per session.
- **`trimMode: 'bounded-cut'` (default) and `'projection'` (opt-in):**
  - `bounded-cut` cuts looping streams cleanly without writing projection records.
  - `projection` appends `ignorable: true` `plugin:dsh-guards/trim` records interpreted via `ctx.sessions.registerMessageProjection()` to slice `trim_at` prefixes on loop/stall hits and run second-strike reasoning ramp repair across the current turn while keeping raw stored messages intact and remaining restorable even if `dsh-guards` is unloaded.
- **Per-session persistence:** Toggles recorded via `/guards` survive restarts and session forks automatically.

## Commands & WebUI

When `ctx.commands` is composed:

```text
/guards                         # show current mode, toggles, turn counters, and last event
/guards observe on|off          # switch between observe-only and active intervention
/guards trim bounded-cut|projection
/guards enable loop|stall|stop|reasoning|action|todo|all
/guards disable loop|stall|stop|reasoning|action|todo|all
```

In the `web` profile (`dsh-web-app`), [lib/client.js](./lib/client.js) registers:
- A session-header status pill and toggle popover in `conversation.session.header.utilities` (mode, trim mode, per-guard switches, and latest event).
- An inline status banner with a quick disable action in `conversation.chat.turnTail` on turns where a guard fires.
- A live global defaults configuration page in `plugins.row.config` (**Plugins → `dsh-guards` → Configure**) that edits volatile profile defaults without restarting `dsh web`.

## Calibration & Testing

Run the unit and integration test suite:

```sh
node --test test/*.test.js
```

Calibrate against stored DSH sessions before switching `observeOnly` to `false`:

```sh
node bin/calibrate.js --dir ~/.dsh/sessions --show 25
node bin/calibrate.js --dir ~/.dsh/sessions --json --fail-on-hit
node bin/calibrate.js --dir ~/.dsh/sessions --reasoning-budget-tokens 12000 --reasoning-time-ms 600000
```

Calibration replays loop, stall, and reasoning-budget detectors over stored
session streams. The reasoning replay uses the stored timing metadata when
available, falls back to token-only estimation from assembled reasoning blocks,
and reports estimated reasoning tokens plus `reasoningHits` in JSON output.
The 10-minute wall-clock default is deliberately conservative because a shorter
cap flags slow-but-bounded reasoning steps; use `--reasoning-time-ms` to
evaluate tighter values against your own corpus before changing defaults.
On a representative local corpus, the 16k estimated-token budget fired on about
1.3% of assistant messages, while a 3-minute wall-clock cap fired on about 2.9%
because slow-but-bounded reasoning commonly exceeds 180s; the 10-minute cap
added no hits beyond the token budget. Tune against your own transcripts.

## Configuration

See [cordis.patch.yml](./cordis.patch.yml) for the complete default configuration block (`observeOnly`, `trimMode`, `guards.*`, and `budgets.*`).

## Known Deviations

### `eaten-call` stall recovery uses prose steer instead of a synthetic failed tool result

- **Design requirement:** When a model emits tool-call markup inside text or reasoning instead of the structured tool-calling channel, the guard should add a fabricated failed tool result rather than relying on a prose steer alone, because the model otherwise assumes the call executed.
- **Current behavior:** [lib/turn-guard.js](./lib/turn-guard.js) trims the stranded markup (when `trimMode: 'projection'`) and delivers a prose steer (`STALL_EATEN_CALL_TEXT` in [lib/prompts.js](./lib/prompts.js)) instructing the model to re-emit the call through the structured tool-calling channel. No synthetic `tool/result` event is appended.
- **Why a standalone `tool/result` is not appended:** `@deepseek-ai/dsh-llm-pi-ai` serializes every `role: 'tool'` session message directly as a wire `toolResult` (`role: 'tool'`). OpenAI-compatible and DeepSeek `openai-completions` endpoints reject an orphan `role: 'tool'` message whose `tool_call_id` has no matching `tool_calls` entry in the preceding assistant message with HTTP 400.
- **Safe way to close the gap:** If prose recovery proves insufficient in practice, close it by pairing two changes atomically:
  1. Extend `plugin:dsh-guards/trim` in [lib/projection.js](./lib/projection.js) to project a matching synthetic `tool-call` block (with a deterministic `callId` such as `eaten-<seq>`) onto the preceding `assistant/message` while keeping raw disk history unchanged.
  2. Append the matching `tool/result` event (`{ turn, step, message: createToolResultMessage({ callId, content: [{ type: 'text', text: STALL_EATEN_CALL_TEXT }], isError: true }) }`, `surfaceOp: 'append'`) so every `openai-completions` provider sees a structurally valid `tool_calls` → `role: 'tool'` pair (and falls back cleanly if `dsh-guards` is unloaded).

import test from 'node:test'
import assert from 'node:assert/strict'
import { createChannelLoopDetector, createStreamLoopDetectors, LOOP_SIGNATURES } from '../lib/detectors/loop.js'

function feedChunks(detector, text, chunkSize = 16) {
  for (let i = 0; i < text.length; i += chunkSize) {
    const hit = detector.push(text.slice(i, i + chunkSize))
    if (hit) return hit
  }
  return detector.classify()
}

test('verbatim-tail-repeat fires on back-to-back phrase loop with valid trimAt', () => {
  const det = createChannelLoopDetector('text')
  const prefix = 'Here is the initial analysis of the configuration.\n'
  const unit = 'Let me check the configuration again.\n'
  const payload = prefix + unit.repeat(7)
  const hit = feedChunks(det, payload)
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.VERBATIM_TAIL_REPEAT)
  assert.ok(hit.trimAt >= prefix.length - 1 && hit.trimAt <= prefix.length + unit.length)
})

test('replacement-glyph-burst catches decode corruption', () => {
  const det = createChannelLoopDetector('text')
  const payload = 'Normal prefix text '.repeat(6) + '\uFFFD'.repeat(15) + 'abc'
  const hit = feedChunks(det, payload)
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.REPLACEMENT_GLYPH_BURST)
})

test('low-diversity-tail catches single-line glyph loop', () => {
  const det = createChannelLoopDetector('text')
  const payload = 'Starting output: ' + 'ab'.repeat(140)
  const hit = feedChunks(det, payload)
  assert.ok(hit)
  assert.ok(
    hit.signature === LOOP_SIGNATURES.LOW_DIVERSITY_TAIL ||
      hit.signature === LOOP_SIGNATURES.VERBATIM_TAIL_REPEAT,
  )
})

test('low-diversity-tail catches symbol-only loop (non-letter unit)', () => {
  const det = createChannelLoopDetector('text')
  const payload = 'Start: ' + '=-'.repeat(140)
  const hit = feedChunks(det, payload)
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.LOW_DIVERSITY_TAIL)
})

test('false-positive gate: whitespace padding >90% does not fire', () => {
  const det = createChannelLoopDetector('text')
  const payload = 'Header' + ' '.repeat(300) + 'end'
  const hit = feedChunks(det, payload)
  assert.equal(hit, null)
})

test('false-positive gate: multi-line ASCII map with low char diversity does not fire', () => {
  const det = createChannelLoopDetector('text')
  const row = '+---+---+---+---+\n|   |   |   |   |\n'
  const payload = 'Grid layout:\n' + row.repeat(10)
  const hit = feedChunks(det, payload)
  assert.equal(hit, null)
})

test('false-positive gate: repeated lines inside fenced code block do not fire', () => {
  const det = createChannelLoopDetector('text')
  const unit = 'console.log("repeating test output line here");\n'
  const payload = 'Example log:\n```js\n' + unit.repeat(10)
  const hit = feedChunks(det, payload)
  assert.equal(hit, null)
})

test('whitespace-collapse-repeat catches repeats separated by varying newlines', () => {
  const det = createChannelLoopDetector('text')
  const pieces = [
    'Checking status now\n',
    'Checking   status  now\n\n',
    'Checking status now\n',
    'Checking  status\tnow\n\n\n',
    'Checking status now\n',
    'Checking status  now\n',
    'Checking   status now\n',
    'Checking status now\n',
    'Checking status now\n',
    'Checking status now\n',
  ]
  const hit = feedChunks(det, pieces.join(''))
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.WHITESPACE_COLLAPSE_REPEAT)
})

test('near-duplicate-segments catches paraphrased multi-sentence repeats', () => {
  const det = createChannelLoopDetector('reasoning')
  const lines = []
  for (let i = 0; i < 10; i++) {
    lines.push(
      `We should carefully examine the exact server configuration before making any modifications to the deployment workflow step ${i}.`,
    )
  }
  const hit = feedChunks(det, lines.join('\n'))
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.NEAR_DUPLICATE_SEGMENTS)
})

test('short-frame-intent-recycle catches repeated short intent lines without anchors', () => {
  const det = createChannelLoopDetector('reasoning')
  const lines = [
    'Let me check the current state.',
    'Let me look at the overall setup.',
    'Let me verify the general behavior.',
    'Let me examine the response carefully.',
    'Let me inspect the remaining details.',
    'Let me review the earlier reasoning.',
    'Let me reconsider the next option.',
    'Let me think about the clean approach.',
    'Let me double check that assumption.',
    'Let me pause and verify everything.',
  ]
  const hit = feedChunks(det, lines.join('\n'))
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.SHORT_FRAME_INTENT_RECYCLE)
})

test('micro-frame-recycle catches one/two-word narration loop', () => {
  const det = createChannelLoopDetector('reasoning')
  const payload = 'Snapshot. Run. Now. Go. Snapshot. Run. Now. Go. Snapshot. Run. Now. Go. Snapshot. Run.'
  const hit = feedChunks(det, payload)
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.MICRO_FRAME_RECYCLE)
})

test('intent-frame-thrash catches fused run-on intent narration', () => {
  const det = createChannelLoopDetector('reasoning')
  const payload =
    'Let me check the deployment status now. ' +
    'Now let me inspect the deployment status again. ' +
    'Wait, let me verify the deployment status again. ' +
    'Okay, let me review the deployment status now. ' +
    'Let me recheck the deployment status again. ' +
    'I will confirm the deployment status now. ' +
    'Let me check the deployment status again.'
  const hit = feedChunks(det, payload)
  assert.ok(hit)
  assert.equal(hit.signature, LOOP_SIGNATURES.INTENT_FRAME_THRASH)
})

test('false-positive gate: templated numbered lists, changelogs, and test listings do not fire', () => {
  const numbered = Array.from(
    { length: 12 },
    (_, i) => `${i + 1}. Verify module configuration and validate the runtime behavior for stage ${i + 1} before deployment.`,
  ).join('\n')
  assert.equal(feedChunks(createChannelLoopDetector('text'), numbered), null)

  const changelog = Array.from(
    { length: 12 },
    (_, i) => `- Updated handler validation to ensure consistent error reporting across endpoint ${i + 1} and downstream consumers.`,
  ).join('\n')
  assert.equal(feedChunks(createChannelLoopDetector('text'), changelog), null)

  const testListing = Array.from(
    { length: 12 },
    (_, i) => `✔ verifies parser normalization and error propagation for fixture case ${i + 1} (0.4ms)`,
  ).join('\n')
  assert.equal(feedChunks(createChannelLoopDetector('text'), testListing), null)

  // R2 / Q5 regression: bulleted commit-review lists with trailing one-word verdicts
  // must not leak residual verdict tokens ("Fine.") into micro-frame-recycle.
  const reviewBullets = Array.from(
    { length: 14 },
    (_, i) => `- ${String(0x65c08d0 + i).slice(0, 7)}: reviewed stage ${i + 1} benchmark harness and verified metrics. Fine.`,
  ).join('\n')
  assert.equal(feedChunks(createChannelLoopDetector('reasoning'), reviewBullets), null)

  // True micro-frame loop occurring after a bulleted list must still fire.
  const afterListLoop =
    reviewBullets +
    '\n\nWait. Now. Run. Go. Wait. Now. Run. Go. Wait. Now. Run. Go. Wait. Now. Run. Go.'
  const hitAfter = feedChunks(createChannelLoopDetector('reasoning'), afterListLoop)
  assert.ok(hitAfter)
  assert.equal(hitAfter.signature, LOOP_SIGNATURES.MICRO_FRAME_RECYCLE)

  // R3-5 regression: long (>5 KB) fenced transcript whose opening fence scrolls out of
  // the 2,800-char segment slice and 4,096-char buffer must stay masked and not fire.
  const longFencedTranscript =
    'Here is the quoted transcript:\n```text\n' +
    Array.from({ length: 65 }, (_, i) => `Checking the deployment rollout status carefully for worker pass ${i % 2 === 0 ? 'alpha' : 'alpha'} now.`).join('\n') +
    '\n```\nSummary complete.'
  assert.equal(feedChunks(createChannelLoopDetector('reasoning'), longFencedTranscript), null)
})

test('concrete anchors disarm lexical stall on legitimate multi-file technical notes', () => {
  const det = createChannelLoopDetector('text')
  const lines = [
    'Let me inspect `lib/detectors/loop.js` for threshold handling.',
    'Let me inspect `lib/detectors/stall.js` for colon tail gates.',
    'Let me inspect `lib/detectors/stop.js` for budget resets.',
    'Let me inspect `lib/stream-guard.js` for iterator cleanup.',
    'Let me inspect `lib/turn-guard.js` for escalation rounds.',
    'Let me inspect `lib/commands.js` for slash toggle parsing.',
    'Let me inspect `lib/state.js` for projection folding.',
    'Let me inspect `lib/config.js` for schema defaults.',
    'Let me inspect `bin/calibrate.js` for zstd decompression.',
    'Let me inspect `test/integration.test.js` for mock coverage.',
  ]
  const hit = feedChunks(det, lines.join('\n'))
  assert.equal(hit, null)
})

test('tool-input-loop isolates per-tool-call detectors and catches JSON argument loops', () => {
  const bundle = createStreamLoopDetectors()
  assert.equal(bundle.text.push('Working on the edit.'), null)
  const toolDet = bundle.forToolCall(1)
  const payload = '{"path":"/tmp/x","content":"' + 'repeating_json_chunk_value_'.repeat(10) + '"}'
  const hit = feedChunks(toolDet, payload)
  assert.ok(hit)
  assert.equal(hit.channel, 'tool-input')
  assert.equal(hit.signature, LOOP_SIGNATURES.TOOL_INPUT_LOOP)
})

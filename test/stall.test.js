import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyStall, normalizeProtocolText, STALL_SIGNATURES } from '../lib/detectors/stall.js'

test('colon tail fires on incomplete lead-in prose without tool call', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'I inspected the logs and here is the fix I will apply:',
    hadToolCall: false,
  })
  assert.ok(hit)
  assert.equal(hit.signature, STALL_SIGNATURES.COLON)
  assert.equal(hit.trimAt, 'I inspected the logs and here is the fix I will apply'.length)
})

test('colon tail is suppressed when a tool call was delivered', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Let me check the configuration file:',
    hadToolCall: true,
  })
  assert.equal(hit, null)
})

test('colon tail is exempt on post-compaction continuation step', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Continuing from compacted summary with the next step:',
    hadToolCall: false,
    isContinuationStep: true,
  })
  assert.equal(hit, null)
})

test('silent fires on reasoning-only stop with no text or tool call', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: '',
    reasoning: 'I should check the git status first.',
    hadToolCall: false,
  })
  assert.ok(hit)
  assert.equal(hit.signature, STALL_SIGNATURES.SILENT)
  assert.equal(hit.channel, 'reasoning')
})

test('eaten-call detects stranded tool markup including fullwidth DeepSeek DSML variants', () => {
  const raw = 'Checking files now.\n<｜DSML｜function_calls><｜DSML｜invoke name="read"/></｜DSML｜function_calls>'
  assert.equal(normalizeProtocolText(raw).length, raw.length)
  const hit = classifyStall({
    finishReason: 'stop',
    text: raw,
    hadToolCall: false,
    isContinuationStep: true, // Markup-family signatures are never exempt!
  })
  assert.ok(hit)
  assert.equal(hit.signature, STALL_SIGNATURES.EATEN_CALL)
  assert.equal(raw.slice(0, hit.trimAt), 'Checking files now.\n')
})

test('eaten-call does not fire when tool markup is inside a fenced code block', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Example of stranded markup:\n```xml\n<tool_call>{"name":"bash"}</tool_call>\n```',
    hadToolCall: false,
  })
  assert.equal(hit, null)
})

test('stray-closer detects trailing stray closing tag outside quotes', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Done updating the file.</tool_call>',
    hadToolCall: false,
  })
  assert.ok(hit)
  assert.equal(hit.signature, STALL_SIGNATURES.STRAY_CLOSER)
})

test('stray-closer ignores quoted detector explanations', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'The stall detector checks for trailing tags like `</tool_call>` at the end of output.',
    hadToolCall: false,
  })
  assert.equal(hit, null)
})

test('marker-echo catches standalone harness reminder tag on its own line', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Here is the answer.\n<system-reminder>\nDo not echo this.',
    hadToolCall: false,
  })
  assert.ok(hit)
  assert.equal(hit.signature, STALL_SIGNATURES.MARKER_ECHO)
})

test('intent-without-action catches unexecuted action declaration', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Good catch. Let me inspect the systemd unit file now.',
    hadToolCall: false,
  })
  assert.ok(hit)
  assert.equal(hit.signature, STALL_SIGNATURES.INTENT_WITHOUT_ACTION)
})

test('intent-without-action ignores user offers, async waits, and questions', () => {
  assert.equal(
    classifyStall({
      finishReason: 'stop',
      text: 'Changes are complete. Let me know if you want me to run the full benchmark.',
      hadToolCall: false,
    }),
    null,
  )
  assert.equal(
    classifyStall({
      finishReason: 'stop',
      text: "The batch job is running in the background. I'll verify the report and wrap up when the job finishes.",
      hadToolCall: false,
    }),
    null,
  )
  assert.equal(
    classifyStall({
      finishReason: 'stop',
      text: 'Should I check the logs on the second node?',
      hadToolCall: false,
    }),
    null,
  )
})

test('compaction summary generation is exempt from stall guard', () => {
  const hit = classifyStall({
    finishReason: 'stop',
    text: 'Summary of next steps to take:',
    hadToolCall: false,
    isCompactionSummary: true,
  })
  assert.equal(hit, null)
})

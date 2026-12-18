import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ACTION_SIGNATURES,
  canonicalToolKey,
  createTurnActionTracker,
  isExemptPollingCall,
  normalizeShellCommand,
} from '../lib/detectors/action.js'

test('canonicalToolKey normalizes JSON key order and cosmetic shell suffixes', () => {
  assert.equal(
    canonicalToolKey('read_file', { b: 2, a: 1 }),
    canonicalToolKey('read_file', '{"a":1,"b":2}'),
  )
  assert.equal(
    normalizeShellCommand('git   status   --no-pager  2>&1'),
    normalizeShellCommand('git status | cat'),
  )
  assert.equal(
    canonicalToolKey('bash', { command: 'ls -la /tmp 2>&1' }),
    canonicalToolKey('bash', { command: 'ls   -la  /tmp | cat' }),
  )
  assert.notEqual(
    canonicalToolKey('bash', { command: 'ls -la /tmp' }),
    canonicalToolKey('bash', { command: 'ls -la /var' }),
  )
})

test('exempt polling and wait tools (including real DSH job/wait/question tools) never fire', () => {
  assert.equal(isExemptPollingCall('todo_write', { todos: [] }), true)
  assert.equal(isExemptPollingCall('job_output', { jobId: 'j1' }), true)
  assert.equal(isExemptPollingCall('job_list', {}), true)
  assert.equal(isExemptPollingCall('wait_agent', { id: 'a1' }), true)
  assert.equal(isExemptPollingCall('ask_user_question', { question: 'ok?' }), true)
  assert.equal(isExemptPollingCall('create_goal', { objective: 'ship' }), true)
  assert.equal(isExemptPollingCall('bash', { command: 'systemctl --user status example.service' }), true)
  assert.equal(isExemptPollingCall('bash', { command: 'sleep 5' }), true)
  assert.equal(isExemptPollingCall('bash', { command: 'nvidia-smi' }), true)

  const tracker = createTurnActionTracker({ largeStubChars: 512 })
  const bigStillRunning = 'still running... '.repeat(60)
  for (let i = 0; i < 6; i++) {
    assert.equal(
      tracker.record({
        toolName: 'job_output',
        args: { jobId: 'j1' },
        resultText: bigStillRunning,
      }),
      null,
    )
    assert.equal(
      tracker.record({
        toolName: 'bash',
        args: { command: 'systemctl --user status example.service' },
        resultText: 'active (running)',
      }),
      null,
    )
  }
})

test('identical calls warn at 3 and escalate to firm at 5', () => {
  const tracker = createTurnActionTracker()
  const call = (i) =>
    tracker.record({
      toolName: 'bash',
      args: { command: 'git diff HEAD' },
      resultText: `output-${i}`, // distinct results so only call count triggers
    })

  assert.equal(call(1), null)
  assert.equal(call(2), null)
  const warn = call(3)
  assert.ok(warn)
  assert.equal(warn.signature, ACTION_SIGNATURES.IDENTICAL_CALL_WARN)
  assert.equal(call(4), null)
  const firm = call(5)
  assert.ok(firm)
  assert.equal(firm.signature, ACTION_SIGNATURES.IDENTICAL_CALL_FIRM)
})

test('distinct targets do not trigger identical-call advisories', () => {
  const tracker = createTurnActionTracker()
  for (let i = 0; i < 6; i++) {
    assert.equal(
      tracker.record({
        toolName: 'read_file',
        args: { path: `/repo/file_${i}.js` },
        resultText: `content of file ${i}`,
      }),
      null,
    )
  }
})

test('unchanged read fires on repeat read and resets after intervening file mutation', () => {
  const tracker = createTurnActionTracker()
  assert.equal(
    tracker.record({ toolName: 'read_file', args: { path: '/repo/a.js' }, resultText: 'const x = 1\n' }),
    null,
  )
  const unchanged = tracker.record({
    toolName: 'read_file',
    args: { path: '/repo/a.js' },
    resultText: 'const x = 1\n',
  })
  assert.ok(unchanged)
  assert.equal(unchanged.signature, ACTION_SIGNATURES.UNCHANGED_READ)

  // Mutating tool clears read repetition state (including DSH `edit` / `write`).
  assert.equal(
    tracker.record({ toolName: 'edit', args: { path: '/repo/a.js' }, resultText: 'The file /repo/a.js has been updated successfully.' }),
    null,
  )
  assert.equal(
    tracker.record({ toolName: 'edit', args: { path: '/repo/a.js' }, resultText: 'The file /repo/a.js has been updated successfully.' }),
    null,
  )
  assert.equal(
    tracker.record({ toolName: 'edit', args: { path: '/repo/a.js' }, resultText: 'The file /repo/a.js has been updated successfully.' }),
    null,
  )
  assert.equal(
    tracker.record({ toolName: 'read', args: { path: '/repo/a.js' }, resultText: 'const x = 2\n' }),
    null,
  )
})

test('consecutive identical result-hash streak fires at 3 across distinct calls', () => {
  const tracker = createTurnActionTracker()
  assert.equal(tracker.record({ toolName: 'bash', args: { command: 'grep foo a.js' }, resultText: 'no matches' }), null)
  assert.equal(tracker.record({ toolName: 'bash', args: { command: 'grep foo b.js' }, resultText: 'no matches' }), null)
  const hit = tracker.record({ toolName: 'bash', args: { command: 'grep foo c.js' }, resultText: 'no matches' })
  assert.ok(hit)
  assert.equal(hit.signature, ACTION_SIGNATURES.IDENTICAL_RESULT_STREAK)
})

test('large byte-identical duplicate result marks stubEligible', () => {
  const tracker = createTurnActionTracker({ largeStubChars: 512 })
  const big = 'line of large output\n'.repeat(40)
  assert.equal(tracker.record({ toolName: 'read_file', args: { path: '/repo/big.log' }, resultText: big }), null)
  const dup = tracker.record({ toolName: 'read_file', args: { path: '/repo/big.log' }, resultText: big })
  assert.ok(dup)
  assert.equal(dup.signature, ACTION_SIGNATURES.LARGE_DUPLICATE_RESULT)
  assert.equal(dup.stubEligible, true)
})

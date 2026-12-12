import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createTurnStopState,
  evaluateStopGuard,
  hasMeaningfulTodoProgress,
  isExplicitContinuation,
} from '../lib/detectors/stop.js'

test('isExplicitContinuation matches explicit continuation prompts and ignores ordinary questions', () => {
  assert.equal(isExplicitContinuation('go'), true)
  assert.equal(isExplicitContinuation('please go.'), true)
  assert.equal(isExplicitContinuation('Can you continue with the rest?'), true)
  assert.equal(isExplicitContinuation('resume the todos'), true)
  assert.equal(isExplicitContinuation('finish this up'), true)
  assert.equal(isExplicitContinuation('What does this function return?'), false)
  assert.equal(isExplicitContinuation('Tell me about Go channels'), false)
})

test('fresh open todo list triggers continuation', () => {
  const state = createTurnStopState()
  const todos = [
    { content: 'Write unit tests', status: 'completed' },
    { content: 'Run calibration', status: 'in_progress' },
  ]
  const res = evaluateStopGuard({
    enabled: true,
    finishReason: 'stop',
    todos,
    todosUpdatedThisTurn: true,
    userPromptText: 'implement guards',
    state,
  })
  assert.equal(res.decision, 'continue')
  assert.equal(res.firstOpenTodo, 'Run calibration')
  assert.equal(res.nextState.continuationsUsed, 1)
})

test('stale todo list does not trigger without explicit user continuation', () => {
  const state = createTurnStopState()
  const todos = [{ content: 'Old task', status: 'pending' }]
  const res = evaluateStopGuard({
    enabled: true,
    finishReason: 'stop',
    todos,
    todosUpdatedThisTurn: false,
    userPromptText: 'Explain how Cordis works',
    state,
  })
  assert.equal(res.decision, 'allow')
  assert.equal(res.reason, 'stale-list')
})

test('stale todo list re-arms on explicit user continuation', () => {
  const state = createTurnStopState()
  const todos = [{ content: 'Old task', status: 'pending' }]
  const res = evaluateStopGuard({
    enabled: true,
    finishReason: 'stop',
    todos,
    todosUpdatedThisTurn: false,
    userPromptText: 'continue',
    state,
  })
  assert.equal(res.decision, 'continue')
})

test('meaningful completion extends active cap; reordering and status flips do not', () => {
  const prev = [
    { content: 'Task A', status: 'in_progress' },
    { content: 'Task B', status: 'pending' },
  ]
  // Reordering / status flip only -> no progress
  assert.equal(
    hasMeaningfulTodoProgress(prev, [
      { content: 'Task B', status: 'in_progress' },
      { content: 'Task A', status: 'pending' },
    ]),
    false,
  )
  // Deleting an item without completing any -> no progress
  assert.equal(hasMeaningfulTodoProgress(prev, [{ content: 'Task B', status: 'pending' }]), false)
  // Completing Task A while Task B stays open -> progress!
  assert.equal(
    hasMeaningfulTodoProgress(prev, [
      { content: 'Task A', status: 'completed' },
      { content: 'Task B', status: 'in_progress' },
    ]),
    true,
  )
})

test('active cap transitions through closeout turns to terminal', () => {
  const budgets = { stopBaseCap: 2, stopMaxResets: 1, stopAbsoluteCap: 10, stopCloseoutTurns: 2 }
  let state = createTurnStopState(budgets)
  const todos = [{ content: 'Unfinished item', status: 'in_progress' }]

  const evalOnce = () => {
    const r = evaluateStopGuard({
      enabled: true,
      finishReason: 'stop',
      todos,
      todosUpdatedThisTurn: true,
      state,
      budgets,
    })
    state = r.nextState
    return r
  }

  assert.equal(evalOnce().decision, 'continue')
  assert.equal(evalOnce().decision, 'continue')
  assert.equal(evalOnce().decision, 'closeout')
  assert.equal(evalOnce().decision, 'closeout')
  const term = evalOnce()
  assert.equal(term.decision, 'terminal')
  assert.equal(term.reason, 'closeout-budget-exhausted')
})

test('active same-session goal disables stop guard to avoid double-steering', () => {
  const state = createTurnStopState()
  const res = evaluateStopGuard({
    enabled: true,
    finishReason: 'stop',
    hasActiveGoal: true,
    todos: [{ content: 'Open task', status: 'in_progress' }],
    todosUpdatedThisTurn: true,
    state,
  })
  assert.equal(res.decision, 'allow')
  assert.equal(res.reason, 'exempt')
})

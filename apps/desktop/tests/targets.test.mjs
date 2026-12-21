import { test } from 'node:test'
import assert from 'node:assert/strict'
import { targetOf, isTerminal, targetsReady } from '../ui/src/targets.ts'
import { macroRun } from '../ui/src/macroRun.ts'

const tabs = [1, 2, 3].map((i) => ({
  id: 'tab-' + i,
  backendId: 'backend-' + i,
  state: 'connected',
  profile: {
    name: 'Lab',
    session: { type: 'ssh', host: 'lab.test', username: 'alice', port: 2222 },
    gateway: [{ host: 'bastion.test', username: 'bob', port: 22 }],
  },
}))
const targets = tabs.map(targetOf)
test('review pins a live session, includes the SSH route and rejects reconnects, duplicate and offline destinations', () => {
  assert.match(targets[0].label, /SSH .*alice@lab.test:2222 via bob@bastion.test:22/)
  assert.deepEqual(Object.keys(targets[0]).sort(), ['backend', 'label', 'tab'])
  assert.ok(targetsReady(targets, tabs.slice().reverse()))
  assert.ok(!targetsReady([], tabs))
  assert.ok(!targetsReady([targets[1], targets[1]], tabs))
  for (const change of [
    { state: 'closed' },
    { dormant: true },
    { backendId: 'reconnected' },
    { backendId: undefined },
  ]) {
    assert.ok(!targetsReady(targets, [{ ...tabs[0], ...change }, ...tabs.slice(1)]))
  }
  for (const type of ['sftp', 'rdp', 'vnc']) {
    assert.ok(!isTerminal({ ...tabs[0], profile: { session: { type } } }))
  }
})

test('steps wait for every destination and reject duplicate activations and stale callbacks', async () => {
  const pending = new Map()
  const steps = [
    { text: 'pwd', enter: true, delayMs: 0, waitFor: 'GO' },
    { text: '', enter: false, delayMs: 50 },
  ]
  let count = 0
  const run = macroRun(
    targets,
    steps,
    (target, data, signal, match, ack) => {
      assert.equal(data, 'pwd\r')
      assert.equal(match, 'GO')
      assert.equal(signal.aborted, false)
      count++
      ack()
      return new Promise((resolve) => pending.set(target.tab, resolve))
    },
    () => {},
  )
  const first = run.next(0)
  await run.next(0)
  assert.equal(count, 3)
  pending.get('tab-1')()
  pending.get('tab-3')()
  await run.next(1)
  assert.deepEqual(run.snapshot().phases, ['sent', 'waiting', 'sent'])
  pending.get('tab-2')()
  await first
  await run.next(0)
  assert.equal(run.snapshot().index, 1)
  assert.equal(await run.next(1), true)
  assert.equal(count, 3)
})

test('interruption freezes delivery status even if a transport reports success later', async () => {
  const late = Promise.withResolvers()
  const run = macroRun(
    targets,
    [{ text: 'x', enter: false, delayMs: 0, waitFor: 'GO' }],
    async (target, _, signal, __, ack) => {
      if (target.tab === 'tab-1') return
      if (target.tab === 'tab-2') ack()
      await late.promise
      assert.ok(signal.aborted)
    },
    () => {},
  )
  const pending = run.next(0)
  await Promise.resolve()
  const receipt = run.stop()
  assert.deepEqual(receipt.phases, ['sent', 'waiting', 'sending'])
  late.resolve()
  await pending
  assert.equal(run.snapshot(), receipt)
  assert.equal(run.stop(), undefined)
})

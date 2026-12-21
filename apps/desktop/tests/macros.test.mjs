import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFile, validation } from '../ui/src/macroFormat.ts'
const decode = (s, file = 'demo.mxtmacros') => parseFile(file, Buffer.from(s))
const one = { name: 'Check', steps: [{ text: 'pwd', enter: true, delayMs: 0 }] }
const pack = (macros) => JSON.stringify({ format: 'alpine-ty/macros', version: 1, macros })
test('MobaXterm macro import matches character codes, handles delays and never includes unrelated INI data', () => {
  const src =
    '[Misc]\nIgnored=hidden\n[Macros]\r\nCheck=258:112:2228225:p|258:119:2228225:w|258:100:2228225:d|258:13:1835009:RETURN|0:0:0:SLEEPEQUAL1250|258:32:3735553:SPACE|258:124:2818049:PIPE|258:32:2228225: |258:58:123::|258:61:123:EQUAL|\n[Passwords]\nOther=hidden'
  const expected = [
    {
      name: 'Check',
      value: { name: 'Check', steps: [...one.steps, { text: ' | :=', delayMs: 1250, enter: false }] },
    },
  ]
  assert.deepEqual(decode(src), expected)
  assert.deepEqual(parseFile('MobaXterm.ini', Buffer.from('\ufeff' + src, 'utf16le')), expected)
})
test('rejects an entire unsupported record without losing adjacent valid entries', () => {
  const out = decode(
    '[Macros]\nValid=258:65:12:A|\nUnknown=258:65:12:A|256:10:3:UNKNOWN|\nMismatch=258:65:12:B|\nHidden=258:27:1:ESC|\nTooLong=0:0:0:SLEEPEQUAL90000|258:65:12:A|',
  )
  assert.ok(out[0].value)
  assert.ok(out.slice(1).every((x) => !x.value && x.problem))
})
test('strict portable version rejects unknown operations, invisible controls and excessive delays', () => {
  assert.deepEqual(decode(pack([one]), 'test.json')[0].value, one)
  assert.throws(() => decode('['.repeat(10000), 'test.json'))
  assert.throws(() => decode(pack([one]).replace('version":1', 'version":2'), 'test.json'))
  for (const entry of [
    { ...one, autorun: true },
    { ...one, steps: [{ ...one.steps[0], exec: true }] },
    { ...one, steps: [{ text: 'abc\n', enter: true, delayMs: 0 }] },
    { ...one, steps: Array(257).fill(one.steps[0]) },
  ]) {
    assert.equal(decode(pack([entry]), 'test.json')[0].value, undefined)
  }
  for (const text of ['\u202e', '\x1b', '\x7f', '\r', '\u200b', '\ud800', 'ü'.repeat(2049)])
    assert.ok(validation({ ...one, steps: [{ text, enter: true, delayMs: 0 }] }))
})
test('deterministic malformed-input corpus cannot produce a partially decoded command', () => {
  const bytes = Buffer.from('[Macros]\nA=258:97:12:a|258:13:12:RETURN|')
  for (let i = 0; i < bytes.length; i++)
    for (const b of [0, 27, 124, 255, 13, 58, 61, 65]) {
      const v = Buffer.from(bytes)
      v[i] = b
      for (const ext of ['.json', '.ini', '.mxtmacros']) {
        let data
        try {
          data = parseFile('test' + ext, v)
        } catch {
          continue
        }
        for (const entry of data) if (entry.value) assert.equal(validation(entry.value), '')
      }
    }
})
test('published JSON and MobaXterm examples describe identical actions', async () => {
  const { readFile } = await import('node:fs/promises')
  const examples = await Promise.all(
    ['Workspace.macros.json', 'Workspace.mxtmacros'].map(async (name) =>
      parseFile(name, await readFile(new URL('../../../docs/examples/' + name, import.meta.url))),
    ),
  )
  assert.deepEqual(examples[0], examples[1])
  assert.ok(examples[0].length === 2 && examples[0].every((row) => row.value))
})

test('portable literal waitFor checks round-trip and have bounded work', () => {
  const waiting = { ...one.steps[0], waitFor: 'ready.' }
  const item = { ...one, steps: [waiting] }
  assert.deepEqual(decode(pack([item]), 'steps.json')[0].value, item)
  for (const bad of [null, 3, true, ' ', 'a\n', 'a'.repeat(129)]) {
    assert.equal(
      decode(pack([{ ...item, steps: [{ ...waiting, waitFor: bad }] }]), 'steps.json')[0].value,
      undefined,
    )
  }
  assert.ok(validation({ ...item, steps: Array(21).fill(waiting) }))
})
test('missing literal output times out and stops listening', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { waitForOutput } = await import('../ui/src/outputWait.ts')
  const waiting = waitForOutput('ready.', new AbortController().signal)
  waiting.push('readyX')
  t.mock.timers.tick(30000)
  await assert.rejects(waiting.done, /30 seconds/)
  waiting.push('ready.')
})

test('group examples import with an output marker absent from the echoed command', async () => {
  const { readFile } = await import('node:fs/promises')
  const name = 'Group-check.macros.json'
  const data = await readFile(new URL('../../../docs/examples/' + name, import.meta.url))
  const items = parseFile(name, data)
  assert.equal(items.length, 2)
  for (const { value } of items) {
    assert.equal(validation(value), '')
    const first = value.steps[0]
    assert.equal(first.waitFor, 'ALPTY-READY')
    assert.ok(!first.text.includes(first.waitFor))
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parameterNames, resolveParameters } from '../ui/src/parameters.ts'
test('single pass replacement deduplicates a name across steps and treats object keys as ordinary names', () => {
  const lines = ['echo %a% %b%', 'echo %a% %constructor% %__proto__%']
  assert.deepEqual(parameterNames(lines), ['a', 'b', 'constructor', '__proto__'])
  assert.deepEqual(
    resolveParameters(
      lines,
      new Map([
        ['a', 'example.test'],
        ['b', 'path/to/x'],
        ['constructor', '1'],
        ['__proto__', 'two'],
      ]),
    ),
    ['echo example.test path/to/x', 'echo example.test 1 two'],
  )
})
test('parameter values reject control characters, operators, missing fields and oversized substitutions', () => {
  for (const s of [
    '',
    'a b',
    'x;id',
    'x\r',
    'x\n',
    'x\u202e',
    '-x',
    '%other%',
    'x|cat',
    'x&',
    'a'.repeat(129),
  ]) {
    assert.equal(resolveParameters(['echo %v%'], new Map([['v', s]])), undefined)
  }
  assert.equal(resolveParameters(['%v%'.repeat(540)], new Map([['v', 'x'.repeat(128)]])), undefined)
  const names = Array.from({ length: 17 }, (_, i) => 'p' + i)
  assert.equal(
    resolveParameters(
      names.map((n) => '%' + n + '%'),
      new Map(names.map((n) => [n, 'abc'])),
    ),
    undefined,
  )
})

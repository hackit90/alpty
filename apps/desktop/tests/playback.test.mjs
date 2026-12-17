import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCast } from '../ui/src/cast.ts'

const header = '{"version":2,"width":90,"height":30}\n'
test('asciicast v2 preserves output and resize order, omitting inputs and markers', () => {
  const cast = parseCast(
    header + '[0,"o","Hallo\\r\\n"]\r\n[0.2,"i","private"]\n[0.2,"r","100x40"]\n[1,"m","marker"]\n',
  )
  assert.deepEqual(cast, {
    width: 90,
    height: 30,
    duration: 1,
    events: [
      { time: 0, text: 'Hallo\r\n' },
      { time: 0.2, size: { width: 100, height: 40 } },
    ],
  })
})
test('rejects invalid files, dimensions, timestamps and oversized events', () => {
  for (const text of [
    '',
    header,
    header.replace('"version":2', '"version":3') + '[0,"o","hi"]',
    header.replace('90', '99999') + '[0,"o","hi"]',
    header + '[-1,"o","a"]',
    header + '[1e999,"o","x"]',
    header + '[1,"o","x"]\n[0,"o","a"]',
    header + '[1,"o","x"]\n[1,"r","65535x500"]',
    header + '[0,"o",7]',
    header + '[0,"o","' + 'x'.repeat(1024 * 1024) + '"]',
  ])
    assert.throws(() => parseCast(text))
})

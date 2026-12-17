import { test } from 'node:test'
import assert from 'node:assert/strict'
import { address, folderTree, matches, quickProfile } from '../ui/src/profiles.ts'

test('Quick connect extracts account and port, defaults match each service', () => {
  const p = quickProfile('ssh', 'ssh alice@example.org:2222')
  assert.equal(address(p), 'alice@example.org:2222')
  assert.equal(p.session.port, 2222)
  assert.equal(p.session.username, 'alice')
  assert.equal(quickProfile('rdp', 'example.org').session.port, 3389)
  assert.equal(quickProfile('sftp', 'example.org').session.port, 22)
  assert.equal(address(quickProfile('ssh', 'alex@[2001:db8::1]:2022')), 'alex@[2001:db8::1]:2022')
})
test('Quick connect rejects embedded passwords, port errors and command strings', () => {
  for (const value of ['me:secret@host', 'h:0', 'h:65536', 'ssh -X host', 'foo/bar', 'a@b@c', '[xyz]', ''])
    assert.throws(() => quickProfile('ssh', value))
  assert.throws(() => quickProfile('vnc', 'user@host'))
})
test('Imported folders nest and search includes tags, username and path', () => {
  const p = quickProfile('ssh', 'alice@example.org')
  p.tags = ['Storage']
  p.folder = 'Prod/Zurich'
  assert.ok(matches(p, 'zurICH   alice stora'))
  assert.ok(!matches(p, 'Berlin'))
  assert.deepEqual(folderTree([p]).folders.get('Prod').folders.get('Zurich').items, [p])
})
import { remoteDirectory } from '../ui/src/profiles.ts'
test('OSC 7 only proposes absolute paths for the active remote browser', () => {
  assert.equal(remoteDirectory('file://host/home/alice/a%20b'), '/home/alice/a b')
  for (const value of ['http://host/root', 'file://host/a%0ab', 'file://host/%af', '/etc'])
    assert.equal(remoteDirectory(value), undefined)
})

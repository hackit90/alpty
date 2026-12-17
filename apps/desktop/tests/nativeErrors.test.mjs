import assert from 'node:assert/strict'
import test from 'node:test'
import { setLanguage } from '../ui/src/i18n.ts'
import { nativeError } from '../ui/src/nativeErrors.ts'

test('SSH host key changes retain the endpoint, fingerprint and blocking decision', () => {
  const endpoint = '[2001:db8::7]:2222'
  const fingerprint = 'SHA256:exAmPlE+9/aBc'
  const message = `Geänderter SSH-Hostschlüssel für ${endpoint}. Verbindung blockiert. Neuer Fingerabdruck: ${fingerprint}`
  const english = `The SSH host key for ${endpoint} has changed. Connection blocked. New fingerprint: ${fingerprint}`
  assert.equal(nativeError(message), english)
  assert.equal(
    nativeError('Error: SSH-Verbindung fehlgeschlagen: ' + message),
    'Error: SSH connection failed: ' + english,
  )
  assert.equal(
    nativeError('SSH-Verbindung fehlgeschlagen: known_hosts.json ist beschädigt: EOF at line 1'),
    'SSH connection failed: known_hosts.json is damaged: EOF at line 1',
  )
})

test('file and tool errors preserve paths, nested causes and diagnostic output', () => {
  const path = 'C:\\Users\\alice\\Tresor ist gesperrt.\\Schlüssel'
  assert.equal(nativeError('Verzeichnis nicht gefunden: ' + path), 'Directory not found: ' + path)
  assert.equal(nativeError('SFTP: Ungültiger Dateiname.'), 'SFTP: Invalid filename.')
  assert.equal(
    nativeError('SSH-Schlüsseldatei nicht gefunden.: No such file or directory (os error 2)'),
    'SSH key file not found: No such file or directory (os error 2)',
  )
  const detail = '(exit status: 1) server error: foo\nTresor ist gesperrt.'
  assert.equal(nativeError('whois fehlgeschlagen ' + detail), 'whois failed ' + detail)
  assert.equal(
    nativeError('„netstat“ konnte nicht gestartet werden: ENOENT'),
    'Could not start netstat: ENOENT',
  )
  assert.equal(nativeError('Zeitüberschreitung bei tracert'), 'tracert timed out')
  assert.equal(
    nativeError('Der Client „mosh“ ist nicht installiert oder nicht im Suchpfad.'),
    'The mosh client is not installed or is missing from PATH.',
  )
  assert.equal(
    nativeError(
      'Kein passender VNC-Client verfügbar. Bitte einen VNC-Client installieren und als Standard auswählen.',
    ),
    'No matching VNC client. Install a VNC client and set it as the default.',
  )
})

test('only recognized command errors are localized and the current language is read on every call', () => {
  const error = 'Tresor ist gesperrt.'
  for (const value of [
    null,
    undefined,
    new Error(error),
    { message: error },
    'toString',
    'remote: ' + error,
    '/tmp/' + error,
  ]) {
    assert.equal(nativeError(value), value)
  }
  assert.equal(nativeError(error), 'The vault is locked.')
  try {
    setLanguage('de')
    assert.equal(nativeError(error), error)
    const nested = 'SFTP: Die Datei wurde nicht vollständig übertragen.'
    assert.equal(nativeError(nested), nested)
  } finally {
    setLanguage('en')
  }
  assert.equal(nativeError(error), 'The vault is locked.')
})

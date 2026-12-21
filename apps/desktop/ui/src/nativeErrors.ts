import { language } from './i18n.ts'

// These keys are the messages emitted by the Rust commands. Only localize
// rejected invocations. A command result or a terminal stream is user data.
const messages = new Map<string, string>([
  // Profiles and snippets
  ['Name und ID der Sitzung fehlen.', 'The session needs a name and an ID.'],
  ['Die Datei ist größer als 16 MiB.', 'The file exceeds 16 MiB.'],
  ['Ungültige Sitzungsdatei', 'Invalid session file'],
  ['Mindestens eine Sitzung hat keinen Namen.', 'At least one session has no name.'],
  ['Unbekanntes Importformat.', 'Unknown import format.'],
  [
    'Bitte einen Speicherort außerhalb des App-Datenordners wählen.',
    'Choose a location outside the app data folder.',
  ],
  ['Bitte Name und Inhalt des Snippets angeben.', 'Enter a name and content for the snippet.'],

  // Local Git workspace
  [
    'Bitte den Stammordner eines Git-Arbeitsverzeichnisses wählen.',
    'Choose the root folder of a Git working tree.',
  ],
  ['Das Git-Repository konnte nicht gelesen werden.', 'Could not read the Git repository.'],
  ['Das Repository wird bereits gelesen.', 'The repository is already loading.'],

  // Vault
  ['Die Tresorsicherung konnte nicht geprüft werden.', 'Could not verify the vault backup.'],
  ['Bitte zuerst den Tresor im aktuellen Format speichern.', 'Save the vault in the current format first.'],
  [
    'Diese Sicherung existiert bereits. Bitte einen neuen Dateinamen wählen.',
    'That backup already exists. Choose a new filename.',
  ],
  ['Die Tresorsicherung konnte nicht gespeichert werden.', 'Could not save the vault backup.'],
  ['Ein Tresor ist bereits vorhanden.', 'A vault already exists.'],
  ['Die Tresorsicherung konnte nicht wiederhergestellt werden.', 'Could not restore the vault backup.'],
  ['Die Tresordatei ist größer als 32 MiB.', 'The vault file exceeds 32 MiB.'],
  ['Bitte eine reguläre Datei ohne Verknüpfung verwenden.', 'Choose a regular file instead of a link.'],
  ['Ein anderer Vorgang verwendet den Tresor. Bitte erneut versuchen.', 'The vault is busy. Try again.'],
  ['Die Tresordatei fehlt.', 'Vault file missing.'],
  ['Tresor ist gesperrt.', 'The vault is locked.'],
  ['Eintrag nicht gefunden.', 'Entry not found.'],
  ['Falsches Passwort oder beschädigter Tresor.', 'Incorrect password or damaged vault.'],
  ['Unbekanntes oder ungültiges Tresorformat.', 'Unknown or invalid vault format.'],
  ['Master-Passwort fehlt.', 'Enter the master password.'],
  ['Wähle ein anderes Master-Passwort.', 'Choose a different master password.'],
  ['Das aktuelle Master-Passwort stimmt nicht.', 'The current master password is incorrect.'],
  ['Der SSH-Schlüssel konnte nicht erzeugt werden.', 'Could not generate the SSH key.'],
  ['Verschlüsselung fehlgeschlagen.', 'Encryption failed.'],
  ['Tresor kann nicht gelesen oder geschrieben werden', 'Could not read or write the vault'],
  [
    'Der Tresor wurde extern geändert. Bitte sperren und erneut entsperren.',
    'Another process changed the vault. Lock it and unlock it again.',
  ],
  ['Schlüsselableitung fehlgeschlagen.', 'Key derivation failed.'],
  ['Zufallsquelle nicht verfügbar.', 'The random number generator is unavailable.'],
  ['Bitte einen Namen und einen Wert angeben.', 'Enter a name and a value.'],
  ['Der öffentliche Schlüssel konnte nicht gelesen werden.', 'Could not read the public key.'],
  [
    'Ungültiger SSH-Schlüssel oder falsche Passphrase. Bitte OpenSSH, PEM oder PPK verwenden.',
    'Invalid SSH key or incorrect passphrase. Use an OpenSSH, PEM or PPK key.',
  ],
  ['Bitte eine Schlüsseldatei mit höchstens 512 KiB auswählen.', 'Choose a key file no larger than 512 KiB.'],

  // SSH, agent and interactive authentication
  ['Keine SSH-Shell geöffnet.', 'No SSH shell is open.'],
  ['SSH-Sitzung ist geschlossen.', 'The SSH session is closed.'],
  ['Tresoreintrag nicht gefunden.', 'Vault entry not found.'],
  ['Ungültiger SSH-Tresoreintrag.', 'Invalid SSH vault entry.'],
  ['SSH-Schlüsseldatei nicht gefunden.', 'SSH key file not found.'],
  ['Ungültige SSH-Schlüsseldatei.', 'Invalid SSH key file.'],
  ['SSH-Schlüssel kann nicht gelesen werden.', 'Could not read the SSH key.'],
  ['SSH-Schlüssel oder Passphrase ungültig.', 'Invalid SSH key or passphrase.'],
  ['Keine SSH-Anmeldedaten angegeben.', 'No SSH credentials supplied.'],
  [
    'SSH-Anmeldung abgelehnt. Benutzername und Anmeldedaten prüfen.',
    'SSH authentication failed. Check your username and credentials.',
  ],
  ['SSH_AUTH_SOCK fehlt. Bitte SSH-Agent starten.', 'SSH_AUTH_SOCK is missing. Start the SSH agent.'],
  ['SSH-Agent nicht erreichbar.', 'Could not reach the SSH agent.'],
  ['Keine Schlüssel im SSH-Agent.', 'The SSH agent has no keys.'],
  ['Kein Schlüssel im SSH-Agent wurde akzeptiert.', 'The server rejected all keys offered by the SSH agent.'],
  ['SSH-Server hat PTY abgelehnt.', 'The SSH server rejected the PTY request.'],
  ['SSH-Server hat Shell abgelehnt.', 'The SSH server rejected the shell request.'],
  ['Ungültiger SSH-Host, Port oder Benutzername.', 'Invalid SSH host, port or username.'],
  ['Zeitüberschreitung beim SSH-Verbindungsaufbau.', 'The SSH connection timed out.'],
  ['SSH-Verbindung fehlgeschlagen', 'SSH connection failed'],
  ['Kein SSH-Hostschlüssel empfangen.', 'The server did not send an SSH host key.'],
  [
    'Interaktive Anmeldung darf nicht mit anderen Zugangsdaten kombiniert werden.',
    'Interactive authentication cannot be combined with other credentials.',
  ],
  ['Zeitüberschreitung bei der SSH-Anmeldung.', 'SSH authentication timed out.'],
  ['SSH-Shell antwortet nicht.', 'The SSH shell is not responding.'],
  ['SSH-Anmeldeabfrage ist zu groß.', 'The SSH authentication prompt is too large.'],
  ['Zeitüberschreitung bei der SSH-Anmeldeabfrage.', 'The SSH authentication prompt timed out.'],
  ['SSH-Anmeldung abgebrochen.', 'SSH authentication canceled.'],
  ['Diese Anmeldeabfrage ist nicht mehr aktiv.', 'This authentication prompt has expired.'],
  ['Ungültige Antwort auf die SSH-Anmeldeabfrage.', 'Invalid response to the SSH authentication prompt.'],
  [
    'Der SSH-Server antwortet nicht auf die Anmeldung.',
    'The SSH server did not respond to the authentication request.',
  ],
  ['Interaktive SSH-Anmeldung abgelehnt.', 'The server rejected interactive SSH authentication.'],
  ['Zu viele SSH-Anmeldeabfragen.', 'Too many SSH authentication prompts.'],

  // Host verification, forwarding and file transfers
  ['known_hosts.json ist beschädigt', 'known_hosts.json is damaged'],
  ['known_hosts.json kann nicht gelesen werden', 'Could not read known_hosts.json'],
  [
    'Der SSH-Hostschlüssel hat sich während der Bestätigung geändert.',
    'The SSH host key changed during confirmation.',
  ],
  ['SSH-Hostschlüssel konnte nicht gespeichert werden', 'Could not save the SSH host key'],
  [
    'SSH-Hostzertifikate werden ohne eingerichtete Zertifizierungsstelle abgelehnt.',
    'SSH host certificates are rejected because no certificate authority is configured.',
  ],
  [
    'Der lokale Tunnel darf nur an eine Loopback-Adresse gebunden werden.',
    'Local tunnels can only bind to a loopback address.',
  ],
  ['Ungültiges Tunnelziel.', 'Invalid tunnel destination.'],
  ['Lokaler Port nicht verfügbar', 'Local port unavailable'],
  ['Der SFTP-Server antwortet nicht.', 'The SFTP server is not responding.'],
  ['Ungültiger Dateiname.', 'Invalid filename.'],
  ['Nur reguläre Dateien können übertragen werden.', 'Only regular files can be transferred.'],
  [
    'Die Zieldatei existiert bereits. Bitte zuerst umbenennen.',
    'The destination file already exists. Rename it first.',
  ],
  [
    'Lokale Dateigröße hat sich während der Übertragung geändert.',
    'The local file size changed during transfer.',
  ],
  ['Die Datei wurde nicht vollständig übertragen.', 'The file transfer was incomplete.'],

  // Local and external terminals
  ['Verzeichnis nicht gefunden', 'Directory not found'],
  ['Terminalstart fehlgeschlagen', 'Could not start the terminal'],
  ['Terminal beendet', 'Terminal closed'],
  ['Ungültiger Port', 'Invalid port'],
  ['Ungültige IPv6-Adresse', 'Invalid IPv6 address'],
  ['Ungültiger Hostname', 'Invalid hostname'],
  ['Ungültiger Benutzername', 'Invalid username'],
  [
    'Kein X11-Display. Bitte XQuartz installieren, anmelden und Alpine Ty neu starten.',
    'No X11 display. Install XQuartz, sign in again and restart Alpine Ty.',
  ],
  [
    'Kein X11-Display. Bitte X-Server starten und DISPLAY setzen.',
    'No X11 display. Start an X server and set DISPLAY.',
  ],
  ['Dieser Verbindungstyp hat kein externes Terminal.', 'This connection type has no external terminal.'],
  ['Ungültiger RDP-Benutzername', 'Invalid RDP username'],
  ['SystemRoot fehlt', 'SystemRoot is missing'],
  ['Nur RDP und VNC können extern geöffnet werden.', 'Only RDP and VNC can open in external clients.'],
  ['Zeitüberschreitung beim Verbindungsaufbau', 'Connection timed out'],

  // Serial ports and network utilities
  [
    'Die Baudrate muss zwischen 300 und 4 000 000 liegen.',
    'The baud rate must be between 300 and 4,000,000.',
  ],
  ['Ungültige Datenbits', 'Invalid data bits'],
  ['Ungültige Stoppbits', 'Invalid stop bits'],
  ['Ungültige Parität', 'Invalid parity'],
  ['Ungültige Flusssteuerung', 'Invalid flow control'],
  [
    'Anschluss nicht verfügbar. Bitte die Geräteliste aktualisieren.',
    'Serial port unavailable. Refresh the device list.',
  ],
  ['Anschluss nicht verfügbar', 'Serial port unavailable'],
  ['Anschluss geschlossen', 'Serial port closed'],
  ['Fehler beim Schliessen des Anschlusses', 'Could not close the serial port'],
  ['DNS-Resolver nicht verfügbar', 'DNS resolver unavailable'],
  ['Fehler im DNS-Resolver', 'DNS resolver error'],
  ['Unbekannter DNS-Eintragstyp', 'Unknown DNS record type'],
  ['DNS-Abfrage fehlgeschlagen', 'DNS lookup failed'],

  // Recordings
  ['Die Aufnahme ist grösser als 64 MiB.', 'The recording exceeds 64 MiB.'],
  ['Ungültiger Aufnahmeheader', 'Invalid recording header'],
  [
    'Asciicast v2 mit gültiger Terminalgrösse erwartet.',
    'Expected an Asciicast v2 recording with valid terminal dimensions.',
  ],
  ['Ungültiges Aufnahmeereignis', 'Invalid recording event'],
  [
    'Nur Ausgabe, Grössenänderungen und Markierungen in zeitlicher Reihenfolge erlaubt.',
    'Only output, resize events and markers in chronological order are allowed.',
  ],
  ['Bitte die Dateiendung .cast verwenden.', 'Use the .cast file extension.'],
  [
    'Die Datei existiert bereits. Bitte einen neuen Namen wählen.',
    'The file already exists. Choose another name.',
  ],
])

function translate(text: string): string {
  const separator = text.indexOf(': ')
  const key = separator === -1 ? text : text.slice(0, separator)
  const english = messages.get(key)
  if (english) {
    if (separator === -1) return english
    // anyhow appends the cause to the command's context. Keep the OS error,
    // path or other detail verbatim, including colons and line breaks.
    return english.replace(/\.$/, '') + text.slice(separator)
  }

  const changedKey = /^Geänderter SSH-Hostschlüssel für (\S+)\. Verbindung blockiert\. Neuer Fingerabdruck: /
  if (changedKey.test(text))
    return text.replace(
      changedKey,
      'The SSH host key for $1 has changed. Connection blocked. New fingerprint: ',
    )

  const client = /^Der Client „(ssh|mosh|xfreerdp3?)“ ist nicht installiert oder nicht im Suchpfad\.$/
  if (client.test(text))
    return text.replace(client, 'The $1 client is not installed or is missing from PATH.')
  const desktop =
    /^Kein passender (RDP|VNC)-Client verfügbar\. Bitte einen \1-Client installieren und als Standard auswählen\.$/
  if (desktop.test(text))
    return text.replace(desktop, 'No matching $1 client. Install a $1 client and set it as the default.')

  // Only these four local programs are launched by nettools.rs. Preserve
  // every byte after the program's status, including any text from stderr.
  for (const program of ['traceroute', 'tracert', 'whois', 'netstat']) {
    if (text === `Zeitüberschreitung bei ${program}`) return `${program} timed out`
    if (key === `„${program}“ konnte nicht gestartet werden` && separator !== -1)
      return `Could not start ${program}` + text.slice(separator)
    if (text.startsWith(`${program} fehlgeschlagen (`))
      return `${program} failed` + text.slice(`${program} fehlgeschlagen`.length)
  }
  return text
}

export function nativeError(message: unknown): unknown {
  if (typeof message !== 'string' || language() === 'de') return message
  const prefix = message.match(/^(?:(?:Error|SFTP|SSH|Task error): )+/)?.[0] ?? ''
  const text = message.slice(prefix.length)
  // A failed handshake may carry another Alpine Ty error from host verification.
  const connection = 'SSH-Verbindung fehlgeschlagen: '
  if (text.startsWith(connection))
    return prefix + 'SSH connection failed: ' + translate(text.slice(connection.length))
  return prefix + translate(text)
}

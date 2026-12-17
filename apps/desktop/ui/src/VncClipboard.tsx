import { useRef, useState } from 'react'
import { Clipboard, Copy, Send } from 'lucide-react'
import { Modal, mod, Notice } from './common'
import { t } from './i18n'
import type { VncChannel } from './vnc'

const limit = 16 * 1024
export type ReceivedText = { text?: string; rejected?: boolean }

// Keep just the latest server event in the session. The dialog takes a
// snapshot so a second event cannot silently change what the user copies.
export function receiveText(text: unknown): ReceivedText {
  if (
    typeof text !== 'string' ||
    text.length > limit ||
    text.includes('\0') ||
    new TextEncoder().encode(text).byteLength > limit
  )
    return { rejected: true }
  return { text }
}

// noVNC's extended clipboardPasteFrom caches a string that the server can
// request repeatedly. A standard RFB ClientCutText sends exactly one Latin-1
// message on the same ordered channel, without populating that cache.
function clientCutText(text: string) {
  const message = new Uint8Array(8 + text.length)
  message[0] = 6
  new DataView(message.buffer).setUint32(4, text.length)
  for (let i = 0; i < text.length; i++) message[8 + i] = text.charCodeAt(i)
  return message
}

type Props = {
  channel: VncChannel
  direct: boolean
  target: string
  received: ReceivedText
  close: () => void
}

export function VncClipboard({ channel, direct, target, received, close }: Props) {
  const incoming = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState('')
  const [status, setStatus] = useState('')
  const locale = t('en-US', 'de-CH')
  const error =
    draft.length > limit
      ? t('Send at most 16 KiB at a time.', 'Sende höchstens 16 KiB auf einmal.')
      : /[^\x01-\xff]/.test(draft)
        ? t('Use Latin-1 text without null characters.', 'Verwende Latin-1-Text ohne Nullzeichen.')
        : ''
  async function copy() {
    if (!received.text) return
    try {
      await navigator.clipboard.writeText(received.text)
      setStatus(t('Copied.', 'Kopiert.'))
    } catch {
      incoming.current?.select()
      setStatus(t('Press ' + mod + 'C to copy.', 'Zum Kopieren ' + mod + 'C drücken.'))
    }
  }
  function send() {
    if (!draft || error || channel.readyState !== WebSocket.OPEN) return
    channel.send(clientCutText(draft))
    setDraft('')
    setStatus(
      t('Text sent. Paste it on the remote desktop.', 'Text gesendet. Füge ihn auf dem Remote-Desktop ein.'),
    )
  }
  return (
    <Modal title={t('VNC clipboard', 'VNC-Zwischenablage')} icon={Clipboard} close={close}>
      <div className="stack">
        <div>
          <strong>{target}</strong>
          {direct && (
            <Notice>
              {t(
                'Direct VNC may send text unencrypted. Avoid sensitive data.',
                'Direktes VNC kann Text unverschlüsselt übertragen. Vermeide vertrauliche Daten.',
              )}
            </Notice>
          )}
        </div>
        <label>
          {t('From remote desktop', 'Vom Remote-Desktop')}
          <textarea
            ref={incoming}
            rows={3}
            readOnly
            spellCheck={false}
            value={received.text || ''}
            placeholder={
              received.rejected
                ? t(
                    'Remote data rejected. Only text up to 16 KiB is supported.',
                    'Daten abgelehnt. Nur Text bis 16 KiB wird unterstützt.',
                  )
                : t(
                    'Copy text on the remote desktop, then open this dialog.',
                    'Kopiere Text auf dem Remote-Desktop und öffne dann diesen Dialog.',
                  )
            }
          />
        </label>
        <div className="actions">
          <button type="button" className="textbutton" onClick={copy} disabled={!received.text}>
            <Copy />
            {t('Copy text', 'Text kopieren')}
          </button>
        </div>
        <label>
          {t('To remote desktop', 'Zum Remote-Desktop')}
          <textarea
            rows={3}
            maxLength={limit + 1}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setStatus('')
            }}
            placeholder={t('Type or paste text here', 'Text hier eingeben oder einfügen')}
          />
          <small>
            Latin-1 · {draft.length.toLocaleString(locale)} / {limit.toLocaleString(locale)}
          </small>
        </label>
        <Notice>{error}</Notice>
        {status && <p role="status">{status}</p>}
        <div className="bottom">
          <button type="button" className="btn" onClick={close}>
            {t('Close', 'Schließen')}
          </button>
          <button type="button" className="btn primary" disabled={!draft || !!error} onClick={send}>
            <Send />
            {t('Send text', 'Text senden')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

import type { ClipboardEvent, DragEvent } from 'react'
import { t } from './i18n'

// Treat shell metacharacters as ordinary text. Flag hidden controls, including
// bidirectional overrides, and literal line endings (even a trailing newline).
const hidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
export const needsReview = (value: string) => hidden.test(value)

export function guardLineTransfer(
  event: ClipboardEvent<HTMLInputElement> | DragEvent<HTMLInputElement>,
  reject: (message: string) => void,
) {
  const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
  if (!needsReview(data.getData('text/plain'))) return
  event.preventDefault()
  reject(t('Use one line without control characters.', 'Verwende eine Zeile ohne Steuerzeichen.'))
}

export function PastePreview({ text }: { text: string }) {
  const preview = text.slice(0, 65536).replace(/\r\n|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => {
    if (['\r', '\n', '\r\n'].includes(ch)) return '↵\n'
    if (ch === '\t') return '⟨Tab⟩'
    return '⟨U+' + ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0') + '⟩'
  })
  return (
    <>
      {needsReview(text) && (
        <p className="paste-warning">
          {t(
            'Line breaks and control characters can run commands immediately.',
            'Zeilenumbrüche und Steuerzeichen können Befehle sofort ausführen.',
          )}
        </p>
      )}
      <pre dir="ltr" className="paste-preview">
        {preview}
      </pre>
      {text.length > 65536 && (
        <p>
          {t(
            'Preview shortened. Pasting sends all characters.',
            'Vorschau gekürzt. Beim Einfügen werden alle Zeichen gesendet.',
          )}
        </p>
      )}
    </>
  )
}

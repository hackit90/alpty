import { useState } from 'react'
import { Modal, Notice } from './common'
import { t } from './i18n'
import { parameterNames, resolveParameters, type Arguments } from './parameters'
import { PastePreview } from './PasteReview'

type Props = {
  lines: string[]
  target: string
  ready: boolean
  close: () => void
  check?: (lines: string[]) => string
  apply: (lines: string[]) => void
}
export function Parameters({ lines, target, ready, close, apply, check }: Props) {
  const names = parameterNames(lines)
  const [values, setValues] = useState<Arguments>(new Map())
  const [literal, asLiteral] = useState(false)
  const overflow = names.length > 16
  const resolved = literal ? lines : resolveParameters(lines, values)
  const issue = resolved ? check?.(resolved) : ''
  return (
    <Modal title={t('Fill parameters', 'Parameter ausfüllen')} close={close} wide>
      <div className="stack">
        <strong dir="auto">{target}</strong>
        <p>
          {t(
            'Use short names or paths. No spaces, shell operators or secrets. Values are inserted as typed.',
            'Verwende kurze Namen oder Pfade ohne Leerzeichen, Shell-Operatoren oder Geheimnisse. Werte werden unverändert eingesetzt.',
          )}
        </p>
        {!literal && !overflow && (
          <div className="parameter-grid">
            {names.map((name) => (
              <label key={name}>
                %{name}%
                <input
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={values.get(name) ?? ''}
                  onPaste={(e) => {
                    e.preventDefault()
                    const value = e.clipboardData.getData('text/plain')
                    setValues(new Map(values).set(name, value))
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const value = e.dataTransfer.getData('text/plain')
                    setValues(new Map(values).set(name, value))
                  }}
                  onChange={(e) => setValues(new Map(values).set(name, e.target.value))}
                />
              </label>
            ))}
          </div>
        )}
        <label className="check">
          <input type="checkbox" checked={literal} onChange={(e) => asLiteral(e.target.checked)} />
          {t(
            'Keep literal %names% (e.g. Windows variables)',
            '%Namen% unverändert lassen (z. B. Windows-Variablen)',
          )}
        </label>
        {resolved && <PastePreview text={resolved.join('  ·  ')} />}
        {!literal && overflow && (
          <Notice>{t('At most 16 different parameters.', 'Höchstens 16 verschiedene Parameter.')}</Notice>
        )}
        {!resolved && !overflow && names.every((k) => values.get(k)) && (
          <Notice>
            {t(
              'Use 1–128 letters A–Z, numbers or _ . / @ : + - without a leading dash. Limit 64 KiB.',
              'Nutze 1–128 Buchstaben A–Z, Ziffern oder _ . / @ : + - ohne führenden Bindestrich. Maximal 64 KiB.',
            )}
          </Notice>
        )}
        {!ready && (
          <Notice>
            {t(
              'The terminal changed. Reopen the action.',
              'Das Terminal hat sich geändert. Öffne die Aktion erneut.',
            )}
          </Notice>
        )}
        <Notice>{issue}</Notice>
        <div className="bottom">
          <button type="button" className="btn" onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!resolved || !ready || !!issue}
            onClick={() => {
              if (ready && resolved && !issue) apply(resolved)
            }}
          >
            {check ? t('Review macro', 'Makro prüfen') : t('Paste into terminal', 'Ins Terminal einfügen')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

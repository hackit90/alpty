import { useLayoutEffect, useRef, useState } from 'react'
import { Square } from 'lucide-react'
import type { Connection, Snippet } from './api'
import { Modal, Notice } from './common'
import { t } from './i18n'
import { validation } from './macroFormat'
import { parameterNames } from './parameters'
import { TargetPicker } from './TargetPicker'
import { targetsReady, type Target } from './targets'
import './Broadcast.css'

type Props = {
  tabs: Connection[]
  visible: string[]
  snippets: Snippet[]
  done: () => void
  destinationsLive: (targets: Target[]) => boolean
  send: (target: Target, data: string, signal: AbortSignal) => Promise<void>
  close: () => void
}
type Progress = { targets: Target[]; index: number }
const changed = () =>
  t(
    'A session changed. Select destinations again.',
    'Eine Sitzung hat sich geändert. Ziele erneut auswählen.',
  )
const check = (text: string) => validation({ name: 'Input', steps: [{ text, enter: false, delayMs: 0 }] })

function Destinations({
  targets,
  visible,
  index,
  stopped,
  unconfirmed,
}: {
  targets: Target[]
  visible: string[]
  index?: number
  stopped?: boolean
  unconfirmed?: boolean
}) {
  const current = useRef<HTMLLIElement>(null)
  useLayoutEffect(() => {
    const row = current.current
    const list = row?.parentElement
    if (row && list) list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2
  }, [index])
  return (
    <ul className="broadcast-list" aria-live="polite" tabIndex={0}>
      {targets.map((target, i) => (
        <li key={target.tab} ref={i === index ? current : undefined}>
          <bdi>{target.label}</bdi>
          {index === undefined ? (
            !visible.includes(target.tab) && <small>{t('Background', 'Hintergrund')}</small>
          ) : (
            <strong>
              {i < index
                ? t('Sent', 'Gesendet')
                : i === index && (!stopped || unconfirmed)
                  ? stopped
                    ? t('Unconfirmed', 'Unbestätigt')
                    : t('Sending…', 'Wird gesendet…')
                  : t('Not sent', 'Nicht gesendet')}
            </strong>
          )}
        </li>
      ))}
    </ul>
  )
}

export function Broadcast({ tabs, visible, snippets, done, destinationsLive, send, close }: Props) {
  const [selected, select] = useState<Target[]>([])
  const [data, type] = useState('')
  const [execute, setExecute] = useState(false)
  const [keep, setKeep] = useState(false)
  const [review, setReview] = useState<Target[]>()
  const [index, setIndex] = useState<number>()
  const [failure, setFailure] = useState<Progress & { reason: string; unconfirmed: boolean }>()
  const [error, setError] = useState('')
  const running = useRef<Progress & { controller: AbortController }>()
  const input = useRef<HTMLInputElement>(null)
  const busy = index !== undefined
  const ready = targetsReady(review ?? selected, tabs)
  const message = data + (execute ? '\r' : '')
  const issue = data && check(data)
  const choices = snippets.filter(
    (s) => s.content && !check(s.content) && !parameterNames([s.content]).length,
  )

  function stop(reason = t('Sending stopped.', 'Versand gestoppt.'), unconfirmed = true) {
    const run = running.current
    if (!run) return
    running.current = undefined
    run.controller.abort()
    // An interrupted write may already have reached its destination.
    select(run.targets.slice(run.index + Number(unconfirmed)))
    setFailure({ targets: run.targets, index: run.index, reason, unconfirmed })
    setReview(undefined)
    setIndex(undefined)
    setExecute(false)
    setKeep(false)
  }
  useLayoutEffect(() => {
    if (!ready) stop(changed())
  }, [ready])
  useLayoutEffect(() => {
    const cancel = () => stop()
    const hide = () => {
      if (document.hidden) cancel()
    }
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', hide)
      running.current?.controller.abort()
      running.current = undefined
    }
  }, [])

  async function submit() {
    if (!review || !ready || running.current || document.hidden) return
    const run = { controller: new AbortController(), targets: review, index: 0 }
    running.current = run
    for (const [i, target] of review.entries()) {
      run.index = i
      // A native exit can arrive before React commits the updated tab state.
      if (!destinationsLive(review)) {
        stop(changed(), false)
        return
      }
      setIndex(i)
      try {
        await send(target, message, run.controller.signal)
      } catch {
        if (running.current === run) stop(t('Write failed.', 'Schreiben fehlgeschlagen.'))
        return
      }
      if (running.current !== run) return
    }
    running.current = undefined
    done()
    if (!keep) return close()
    setReview(undefined)
    setIndex(undefined)
    type('')
    setExecute(false)
  }

  return (
    <Modal
      wide
      title={t('Send to multiple terminals', 'An mehrere Terminals senden')}
      close={() => (running.current ? stop() : close())}
    >
      {review ? (
        <div className="stack broadcast">
          <strong>{t('Review destinations', 'Ziele überprüfen')}</strong>
          <Destinations targets={review} visible={visible} index={index} />
          <pre className="paste-preview" dir="ltr">
            {data}
            {execute && '↵'}
          </pre>
          {execute && (
            <p className="paste-warning">
              {t(
                'Enter can run the command immediately on each terminal.',
                'Enter kann den Befehl auf jedem Terminal sofort ausführen.',
              )}
            </p>
          )}
          <Notice>{!ready && changed()}</Notice>
          <div
            className="bottom"
            onKeyDown={(e) => {
              if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
            }}
          >
            {busy ? (
              <button key="stop" className="btn" autoFocus onClick={() => stop()}>
                <Square />
                {t('Stop', 'Stopp')} · Esc
              </button>
            ) : (
              <button className="btn" autoFocus onClick={() => setReview(undefined)}>
                {t('Back', 'Zurück')}
              </button>
            )}
            <button
              className={'btn ' + (execute ? 'redbtn' : 'primary')}
              disabled={busy || !ready}
              onClick={(e) => {
                // A second click from “Review input” can land on this button.
                if (e.detail <= 1) void submit()
              }}
            >
              {review.length === 1
                ? t('Send to 1 terminal', 'An 1 Terminal senden')
                : t('Send to ' + review.length + ' terminals', 'An ' + review.length + ' Terminals senden')}
            </button>
          </div>
        </div>
      ) : (
        <form
          className={failure ? 'stack broadcast interrupted' : 'stack broadcast'}
          onSubmit={(e) => {
            e.preventDefault()
            if (ready && data && !issue && !error) {
              setFailure(undefined)
              setReview(selected)
            }
          }}
        >
          {failure && (
            <div>
              <Notice>
                {failure.reason}{' '}
                {t(
                  `Sent to ${failure.index} of ${failure.targets.length}.`,
                  `An ${failure.index} von ${failure.targets.length} gesendet.`,
                )}
                {failure.unconfirmed && (
                  <>
                    {t(' Check ', ' Prüfe ')}
                    <bdi>{failure.targets[failure.index].label}</bdi>
                    {t(' before retrying.', ' vor einem neuen Versuch.')}
                  </>
                )}
              </Notice>
              <Destinations {...failure} visible={visible} stopped />
            </div>
          )}
          <TargetPicker tabs={tabs} visible={visible} selected={selected} onChange={select} />
          <label>
            {t('Command', 'Befehl')}
            <input
              ref={input}
              required
              autoFocus
              data-focus=""
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              value={data}
              onChange={(e) => {
                type(e.target.value)
                setError('')
              }}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text/plain')
                if (check(text)) {
                  e.preventDefault()
                  setError(
                    t(
                      'Paste one printable line at a time.',
                      'Füge jeweils eine Zeile ohne Steuerzeichen ein.',
                    ),
                  )
                }
              }}
              onDrop={(e) => {
                e.preventDefault()
                const text = e.dataTransfer.getData('text/plain')
                if (check(text)) {
                  setError(
                    t('Drop one printable line at a time.', 'Lege nur eine Zeile ohne Steuerzeichen ab.'),
                  )
                  return
                }
                type(text)
                setError('')
              }}
            />
          </label>
          {!!choices.length && (
            <select
              aria-label={t('Insert snippet', 'Snippet einfügen')}
              value=""
              onChange={(e) => {
                const snippet = choices.find((s) => s.id === e.target.value)
                if (snippet) {
                  type(snippet.content)
                  setError('')
                  input.current?.focus()
                }
              }}
            >
              <option value="" disabled>
                {t('Insert snippet', 'Snippet einfügen')}
              </option>
              {choices.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <Notice>{error || issue}</Notice>
          <label className="check">
            <input type="checkbox" checked={execute} onChange={(e) => setExecute(e.target.checked)} />
            {t('Press Enter after sending', 'Mit Eingabetaste ausführen')}
          </label>
          <div className="bottom">
            <label className="check">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              {t('Keep targets for the next command', 'Ziele für nächsten Befehl behalten')}
            </label>
            <button disabled={!ready || !data || !!issue || !!error} className="btn primary">
              {t('Review input', 'Eingabe prüfen')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

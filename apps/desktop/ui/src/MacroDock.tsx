import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft, Pause, Play, Send, Square, Video } from 'lucide-react'
import { MacroEditor, emptyMacro, type Operation } from './Macros'
import { type Step, type Macro, validation, maxSteps } from './macroFormat'
import { t } from './i18n'
import { Notice } from './common'
import { macroRun, type Progress, type Phase, type Write } from './macroRun'
import { guardLineTransfer } from './PasteReview'
import { targetsReady, type Target } from './targets'
import type { Connection } from './api'
import './MacroDock.css'

type Props = {
  op: Operation
  valid: boolean
  write: Write
  close: (message?: string, result?: RunResult) => void
  focus: () => void
}
const stopped = () =>
  t(
    'Macro stopped. Check the terminal before continuing.',
    'Makro gestoppt. Prüfe das Terminal, bevor du fortfährst.',
  )
const unconfirmed = () =>
  t(
    'Delivery of the last command is uncertain. Check the terminal before resending.',
    'Der Versand des letzten Befehls ist unklar. Prüfe das Terminal, bevor du ihn erneut sendest.',
  )

export default function MacroDock(props: Props) {
  return props.op.play ? <Playback {...props} play={props.op.play} /> : <Recorder {...props} />
}

function phaseText(phase: Phase, final: boolean) {
  switch (phase) {
    case 'ready':
      return final ? t('Not sent', 'Nicht gesendet') : t('Ready', 'Bereit')
    case 'sending':
      return final ? t('Delivery uncertain', 'Versand unklar') : t('Sending…', 'Sende …')
    case 'waiting':
      return final
        ? t('Sent · match unconfirmed', 'Gesendet · Treffer offen')
        : t('Waiting for output', 'Warte auf Ausgabe')
    case 'sent':
      return t('Sent', 'Gesendet')
    case 'delay':
      return t('Delay', 'Pause')
  }
}

export type RunResult = {
  name: string
  total: number
  targets: Target[]
  progress: Progress
  complete: boolean
  message?: string
}

export function PlaybackSummary({
  result,
  tabs,
  select,
  close,
}: {
  result: RunResult
  tabs: Connection[]
  select: (id: string) => void
  close: () => void
}) {
  const { name, targets, progress, total, complete, message } = result
  const region = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!document.querySelector('dialog[open]')) region.current?.focus({ preventScroll: true })
  }, [])
  return (
    <section
      ref={region}
      tabIndex={-1}
      className="macro-dock macro-summary"
      aria-label={t('Macro results', 'Makroergebnis')}
    >
      <div className="macro-tools">
        <b className="truncate">{name}</b>
        <span role="status">
          {complete
            ? t('All steps sent', 'Alle Schritte gesendet')
            : t('Stopped at step ', 'Gestoppt bei Schritt ') +
              (progress.index + 1) +
              ' · ' +
              progress.index +
              t(' of ', ' von ') +
              total +
              t(' completed', ' abgeschlossen')}
        </span>
        <div className="grow" />
        <button className="btn" onClick={close}>
          {t('Dismiss', 'Schließen')}
        </button>
      </div>
      {message && <div role="alert">{message}</div>}
      <ul className="macro-progress">
        {targets.map((target, i) => (
          <li key={target.tab}>
            <b className="macro-number">#{i + 1}</b>
            <button
              className="textbutton truncate"
              title={target.label}
              disabled={!targetsReady([target], tabs)}
              onClick={() => select(target.tab)}
            >
              <bdi>{target.label}</bdi>
            </button>
            <small>{phaseText(progress.phases[i], true)}</small>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Playback({ play, valid, write, close, op }: Props & { play: NonNullable<Operation['play']> }) {
  const { manual, item, targets } = play
  const group = targets.length > 1
  const [, render] = useState<Progress>()
  const [run] = useState(() => macroRun(targets, item.steps, write, render))
  const { index, busy: sending, phases } = run.snapshot()
  const step = item.steps[index]
  const action = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const stop = (message?: string, complete = false) => {
    const progress = run.stop()
    if (!progress) return
    if (group) {
      close(undefined, { name: item.name, targets, progress, total: item.steps.length, complete, message })
    } else {
      close(
        message ??
          (complete
            ? t(
                'All steps sent. Check the terminal output.',
                'Alle Schritte gesendet. Prüfe die Terminalausgabe.',
              )
            : stopped()),
      )
    }
  }
  async function next() {
    if (!valid || document.hidden || document.querySelector('dialog[open]')) return stop()
    try {
      if (await run.next(index)) stop(undefined, true)
    } catch (e) {
      stop(t('Macro stopped. ', 'Makro gestoppt. ') + (e instanceof Error ? e.message : String(e)))
    }
  }
  useLayoutEffect(() => {
    if (!valid)
      stop(
        t(
          'Session or view changed. Check the terminals.',
          'Sitzung oder Ansicht geändert. Prüfe die Terminals.',
        ),
      )
  }, [valid])
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        stop()
      } else if (e.target instanceof Element && e.target.closest('.xterm')) {
        e.preventDefault()
        e.stopPropagation()
        stop()
      }
    }
    const cancel = () => stop()
    const visibility = () => {
      if (document.hidden) stop()
    }
    const outside = (e: Event) => {
      if (!(e.target instanceof Element) || e.target.closest('.macro-dock')) return
      if (e.type === 'paste') {
        e.preventDefault()
        e.stopPropagation()
        stop()
        return
      }
      // The start dialog disappears after the first click. Its second click
      // may land on a pane. Only mouse events carry the system click count.
      if (e instanceof PointerEvent && e.type === 'pointerdown' && e.pointerType === 'mouse') return
      if (e instanceof MouseEvent && e.detail > 1) {
        e.preventDefault()
        e.stopPropagation()
      } else if (e.type !== 'click') stop()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('mousedown', outside, true)
    window.addEventListener('click', outside, true)
    window.addEventListener('paste', outside, true)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      run.stop()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('mousedown', outside, true)
      window.removeEventListener('click', outside, true)
      window.removeEventListener('paste', outside, true)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  useEffect(() => {
    if (manual && !sending) action.current?.focus({ preventScroll: true })
    else cancelButton.current?.focus({ preventScroll: true })
  }, [manual, sending, index])
  useEffect(() => {
    if (manual) return
    const timeout = window.setTimeout(() => void next(), step.delayMs)
    return () => clearTimeout(timeout)
  }, [manual, index])
  return (
    <section className="macro-dock" aria-label={t('Macro playback', 'Makrowiedergabe')}>
      <div className="macro-tools">
        <Play size={15} />
        <b className="truncate">{item.name}</b>
        <span className="truncate">
          {group ? t(targets.length + ' terminals', targets.length + ' Terminals') : op.target.label}
        </span>
        <div className="grow" />
        <small role="status">
          {index + 1} / {item.steps.length}
        </small>
        <button ref={cancelButton} type="button" className="btn" onClick={() => stop()}>
          <Square />
          {t('Stop', 'Stopp')} · Esc
        </button>
      </div>
      <div className="macro-tools">
        <code dir="ltr">{step.text || (!step.enter ? t('Wait', 'Pause') : '')}</code>
        {step.enter && (
          <span>
            <CornerDownLeft size={14} /> Enter
          </span>
        )}
        {step.waitFor && (
          <small className="truncate" title={step.waitFor}>
            {sending ? t('Waiting for ', 'Warte auf ') : t('Then wait for ', 'Dann warten auf ')}
            <bdi>{step.waitFor}</bdi>
          </small>
        )}
        {manual ? (
          <button
            ref={action}
            className="btn primary"
            onClick={(e) => {
              if (e.detail <= 1) void next()
            }}
            disabled={sending || !valid}
          >
            {step.enter || step.text
              ? t('Send step', 'Schritt senden')
              : t('Skip wait', 'Pause überspringen')}
          </button>
        ) : (
          <small>{step.delayMs} ms</small>
        )}
      </div>
      {group && (
        <ul className="macro-progress" aria-live="polite">
          {targets.map((target, i) => (
            <li key={target.tab}>
              <b className="macro-number">#{i + 1}</b>
              <bdi title={target.label} className="truncate">
                {target.label}
              </bdi>
              <small>{phaseText(phases[i], false)}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// Recording takes input exclusively from this visible composer. It does not
// subscribe to terminal key events, backend output, clipboard or auth forms.
function Recorder({ op, valid, write, close, focus }: Props) {
  const [steps, setSteps] = useState<Step[]>([])
  const [text, setText] = useState('')
  const [paused, pause] = useState(false)
  const [saving, review] = useState<{ item: Macro; notice?: string }>()
  const [error, showError] = useState('')
  const [blockedInput, blockInput] = useState(false)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const start = useRef<number>()
  const field = useRef<HTMLInputElement>(null)
  const controller = useRef(new AbortController())
  const finish = () => {
    if (saving) return
    const notice = sending.current ? unconfirmed() : undefined
    controller.current.abort()
    if (!steps.length) {
      close(notice)
      return
    }
    review({ item: { ...emptyMacro(), steps }, notice })
  }
  useLayoutEffect(() => {
    if (!valid && !saving) finish()
  }, [valid, busy])
  useLayoutEffect(() => () => controller.current.abort(), [])
  useEffect(() => {
    if (!paused && !saving && !busy && valid) field.current?.focus()
  }, [paused, saving, busy, valid])
  async function send() {
    if (!valid || paused || blockedInput || sending.current || controller.current.signal.aborted) return
    const time = performance.now()
    const delayMs = start.current === undefined ? 0 : Math.min(60000, Math.round(time - start.current))
    const next = [...steps, { text, enter: true, delayMs }]
    const issue = validation({ name: 'REC', steps: next })
    if (issue) {
      showError(issue)
      return
    }
    showError('')
    sending.current = true
    setBusy(true)
    try {
      await write(op.target, text + '\r', controller.current.signal)
      if (controller.current.signal.aborted) return
      setSteps(next)
      start.current = time
      setText('')
    } catch (e) {
      if (controller.current.signal.aborted) return
      showError(String(e))
      pause(true)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  function rejectTransfer(message: string) {
    blockInput(true)
    showError(message)
  }
  if (saving)
    return (
      <MacroEditor
        initial={saving.item}
        recorded
        notice={saving.notice}
        close={() => close()}
        saved={() => close(t('Macro saved.', 'Makro gespeichert.'))}
      />
    )
  return (
    <section className="macro-dock" data-macro-draft="" aria-label={t('Macro recorder', 'Makroaufnahme')}>
      <div className="macro-tools">
        <Video size={16} />
        <b>{paused ? t('Paused', 'Pausiert') : t('Recording', 'Aufnahme')}</b>
        <span className="truncate">{op.target.label}</span>
        <div className="grow" />
        <small role="status">
          {steps.length} / {maxSteps}
        </small>
        <button
          type="button"
          className="textbutton"
          disabled={busy}
          onClick={() => {
            pause(!paused)
            start.current = undefined
            if (!paused) focus()
          }}
        >
          {paused ? <Play /> : <Pause />}
          {paused ? t('Resume', 'Fortsetzen') : t('Pause', 'Pause')}
        </button>
        <button type="button" className="btn" onClick={finish}>
          <Square />
          {t('Stop recording', 'Aufnahme beenden')}
        </button>
      </div>
      {!paused && (
        <form
          className="macro-tools"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <input
            type="text"
            ref={field}
            disabled={busy || !valid || steps.length === maxSteps}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={t('Macro command', 'Makrobefehl')}
            placeholder={t('Enter one command', 'Einen Befehl eingeben')}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              blockInput(false)
              showError('')
            }}
            onPaste={(e) => guardLineTransfer(e, rejectTransfer)}
            onDrop={(e) => guardLineTransfer(e, rejectTransfer)}
          />
          <button
            className="btn primary"
            disabled={!valid || busy || blockedInput || steps.length === maxSteps}
          >
            <Send />
            {t('Send & record', 'Senden und aufnehmen')}
          </button>
        </form>
      )}
      <Notice>{error}</Notice>
      <small>
        {paused
          ? t(
              'Use the terminal normally. Nothing is added while paused.',
              'Verwende das Terminal wie gewohnt. In der Pause wird nichts aufgenommen.',
            )
          : t(
              'Only submissions from this field are recorded. Each sends Enter. Never enter secrets here.',
              'Nur Eingaben aus diesem Feld werden mit Enter gesendet und aufgenommen. Keine Zugangsdaten eingeben.',
            )}
      </small>
    </section>
  )
}

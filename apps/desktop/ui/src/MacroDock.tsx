import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft, Pause, Play, Send, Square, Video } from 'lucide-react'
import { MacroEditor, emptyMacro, type Operation } from './Macros'
import { type Step, type Macro, validation, maxSteps } from './macroFormat'
import { t } from './i18n'
import { Notice } from './common'

type Props = {
  op: Operation
  valid: boolean
  write: (data: string, signal: AbortSignal, waitFor?: string) => Promise<void>
  close: (message?: string) => void
  focus: () => void
}
const stopped = () =>
  t(
    'Macro stopped. Check the terminal before continuing.',
    'Makro gestoppt. Prüfe das Terminal, bevor du fortfährst.',
  )

export default function MacroDock(props: Props) {
  return props.op.play ? <Playback {...props} play={props.op.play} /> : <Recorder {...props} />
}

function Playback({ play, valid, write, close, op }: Props & { play: NonNullable<Operation['play']> }) {
  const [index, advance] = useState(0)
  const [sending, setSending] = useState(false)
  const { manual, item } = play
  const step = item.steps[index]
  const lock = useRef(false)
  const controller = useRef(new AbortController())
  const stop = (message = stopped()) => {
    if (controller.current.signal.aborted) return
    controller.current.abort()
    close(message)
  }
  // Only one step can reach the PTY write queue at a time. The pane also
  // checks the abort signal immediately before the actual IPC write.
  async function next() {
    const { signal } = controller.current
    if (lock.current || signal.aborted) return
    if (!valid || document.hidden || document.querySelector('dialog[open]')) return stop()
    lock.current = true
    setSending(true)
    try {
      const data = step.text + (step.enter ? '\r' : '')
      if (data) await write(data, signal, step.waitFor)
      if (signal.aborted) return
      if (index + 1 === item.steps.length)
        stop(
          t(
            'All steps sent. Check the terminal output.',
            'Alle Schritte gesendet. Prüfe die Terminalausgabe.',
          ),
        )
      else advance(index + 1)
    } catch (e) {
      stop(t('Macro stopped. ', 'Makro gestoppt. ') + String(e))
    } finally {
      lock.current = false
      setSending(false)
    }
  }
  useLayoutEffect(() => {
    if (!valid) stop()
  }, [valid])
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        stop()
      } else if (e.target instanceof Element && e.target.closest('.xterm')) stop()
    }
    const cancel = () => stop()
    const visibility = () => {
      if (document.hidden) stop()
    }
    const pointer = (e: Event) => {
      if (e.target instanceof Element && !e.target.closest('.macro-dock')) stop()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', pointer, true)
    window.addEventListener('paste', pointer, true)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      controller.current.abort()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', pointer, true)
      window.removeEventListener('paste', pointer, true)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  useEffect(() => {
    if (manual) return
    const timeout = window.setTimeout(() => void next(), step.delayMs)
    return () => clearTimeout(timeout)
  }, [manual, index])
  return (
    <section className="macro-dock" aria-label={t('Macro playback', 'Makrowiedergabe')}>
      <div className="macro-tools">
        <Play size={15} />
        <b>{item.name}</b>
        <span className="truncate">{op.target.label}</span>
        <div className="grow" />
        <small role="status">
          {index + 1} / {item.steps.length}
        </small>
        <button type="button" className="btn" onClick={() => stop()}>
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
          <small className="truncate">
            {sending ? t('Waiting for ', 'Warte auf ') : t('Then wait for ', 'Dann warten auf ')}
            <bdi>{step.waitFor}</bdi>
          </small>
        )}
        {manual ? (
          <button className="btn primary" onClick={next} disabled={sending || !valid}>
            {step.enter || step.text
              ? t('Send step', 'Schritt senden')
              : t('Skip wait', 'Pause überspringen')}
          </button>
        ) : (
          <small>{step.delayMs} ms</small>
        )}
      </div>
    </section>
  )
}

// Recording takes input exclusively from this visible composer. It does not
// subscribe to terminal key events, backend output, clipboard or auth forms.
function Recorder({ op, valid, write, close, focus }: Props) {
  const [steps, setSteps] = useState<Step[]>([])
  const [text, setText] = useState('')
  const [paused, pause] = useState(false)
  const [saving, review] = useState<Macro>()
  const [error, showError] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const start = useRef<number>()
  const field = useRef<HTMLInputElement>(null)
  const controller = useRef(new AbortController())
  const finish = () => {
    if (saving) return
    controller.current.abort()
    if (!steps.length) {
      close()
      return
    }
    review({ ...emptyMacro(), steps })
  }
  useLayoutEffect(() => {
    if (!valid && !saving) finish()
  }, [valid, busy])
  useLayoutEffect(() => () => controller.current.abort(), [])
  useEffect(() => {
    if (!paused && !saving && !busy && valid) field.current?.focus()
  }, [paused, saving, busy, valid])
  async function send() {
    if (!valid || paused || sending.current || controller.current.signal.aborted) return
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
      await write(text + '\r', controller.current.signal)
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
  if (saving)
    return (
      <MacroEditor
        initial={saving}
        recorded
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
              showError('')
            }}
            onPaste={(e) => {
              if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(e.clipboardData.getData('text/plain'))) {
                e.preventDefault()
                showError(
                  t('Paste one printable line at a time.', 'Füge jeweils eine Zeile ohne Steuerzeichen ein.'),
                )
              }
            }}
          />
          <button className="btn primary" disabled={!valid || busy || steps.length === maxSteps}>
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

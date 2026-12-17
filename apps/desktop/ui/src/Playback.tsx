import { useEffect, useMemo, useRef, useState } from 'react'
import { FileUp, Pause, Play, RotateCcw, SquareTerminal, X } from 'lucide-react'
import { Terminal, type ITerminalOptions } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { Preferences } from './api'
import { Busy, Empty, IconBtn, Notice, PageHead, useTask } from './common'
import { t, uiError } from './i18n'
import { parseCast, maxCastBytes, type Cast } from './cast'
import { terminalTheme } from './themes'
import './Playback.css'

type Props = { prefs: Preferences; light: boolean }

function clock(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return String(minutes).padStart(2, '0') + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

// Keep the original terminal geometry so cursor-addressed output stays intact.
// There is no connection to the host, PTY, link opener or clipboard.
function display(container: HTMLElement, cast: Cast, appearance: ITerminalOptions) {
  const term = new Terminal({
    ...appearance,
    cols: cast.width,
    rows: cast.height,
    disableStdin: true,
    cursorInactiveStyle: 'none',
    linkHandler: { activate: () => {} },
  })
  for (const code of [0, 1, 2, 8, 52]) term.parser.registerOscHandler(code, () => true)
  term.open(container)
  const stage = container.parentElement!
  const fit = () => {
    const scale = Math.min(
      1,
      stage.clientWidth / container.offsetWidth,
      stage.clientHeight / container.offsetHeight,
    )
    if (scale > 0) container.style.transform = 'scale(' + scale + ')'
  }
  const observer = new ResizeObserver(fit)
  observer.observe(stage)
  observer.observe(container)
  fit()

  let cursor = 0,
    goal = 0,
    writing = false,
    disposed = false,
    frame = 0
  // Seek backward by resetting the emulator, then replay into it. Wait for
  // queued writes before a resize and coalesce rapid slider updates.
  function draw() {
    frame = 0
    if (disposed || writing) return
    if (cursor && cast.events[cursor - 1].time > goal) {
      term.reset()
      term.resize(cast.width, cast.height)
      cursor = 0
    }
    let text = ''
    for (let i = 0; i < 2048 && cursor < cast.events.length; i++) {
      const event = cast.events[cursor]
      if (event.time > goal) break
      if ('size' in event) {
        if (text) break
        term.resize(event.size.width, event.size.height)
        cursor++
        break
      }
      cursor++
      text += event.text
      if (text.length >= 65536) break
    }
    if (text) {
      writing = true
      term.write(text, () => {
        writing = false
        draw()
      })
    } else if (cast.events[cursor]?.time <= goal) {
      frame = requestAnimationFrame(draw)
    }
  }
  return {
    applyAppearance(options: ITerminalOptions) {
      term.options = options
    },
    seek(seconds: number) {
      goal = seconds
      if (!frame && !writing) draw()
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      term.dispose()
    },
  }
}

export default function Playback({ prefs, light }: Props) {
  const [file, setFile] = useState<{ cast: Cast; name: string }>()
  const [running, setRunning] = useState(false),
    [speed, setSpeed] = useState(1),
    [time, setTime] = useState(0)
  const container = useRef<HTMLDivElement>(null)
  const player = useRef<ReturnType<typeof display>>()
  const appearance = useMemo(
    () => ({
      fontFamily: '"' + prefs.font + '", Menlo, Consolas, monospace',
      fontSize: prefs.fontSize,
      scrollback: Math.min(prefs.scrollback, 2000),
      lineHeight: prefs.lineHeight ?? 1.22,
      theme: terminalTheme(prefs.theme, light, prefs.terminalColors),
    }),
    [
      prefs.font,
      prefs.fontSize,
      prefs.lineHeight,
      prefs.scrollback,
      prefs.theme,
      prefs.terminalColors,
      light,
    ],
  )
  const position = useRef(0)
  const { busy, error, run, setError } = useTask()
  const duration = file?.cast.duration ?? 0
  const seek = (seconds: number) => {
    position.current = seconds
    setTime(seconds)
    player.current?.seek(seconds)
  }
  useEffect(() => {
    if (!file || !container.current) return
    const view = display(container.current, file.cast, appearance)
    player.current = view
    view.seek(position.current)
    return () => {
      view.dispose()
      player.current = undefined
    }
  }, [file])
  useEffect(() => {
    player.current?.applyAppearance(appearance)
  }, [appearance])

  useEffect(() => {
    if (!running) return
    const start = performance.now(),
      from = position.current
    let frame = requestAnimationFrame(tick)
    function tick(now: number) {
      const elapsed = Math.max(0, now - start) / 1000
      const next = Math.min(duration, from + elapsed * speed)
      seek(next)
      if (next >= duration) setRunning(false)
      else frame = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(frame)
  }, [running, speed, duration])

  const open = (selected: File) =>
    run(async () => {
      setRunning(false)
      if (selected.size > maxCastBytes)
        throw uiError('The recording exceeds 64 MiB.', 'Die Aufnahme überschreitet 64 MiB.')
      const bytes = await selected.arrayBuffer()
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw uiError(
          'The recording must use UTF-8 encoding.',
          'Die Aufnahme muss als UTF-8 gespeichert sein.',
        )
      }
      const cast = parseCast(text)
      position.current = 0
      setTime(0)
      setFile({ cast, name: selected.name })
    })
  const picker = (
    <label className="btn primary cast-open">
      {busy ? <Busy /> : <FileUp />}
      {busy ? t('Loading…', 'Wird geladen …') : t('Open recording', 'Aufnahme öffnen')}
      <input
        type="file"
        disabled={busy}
        accept=".cast"
        onChange={(e) => {
          const selected = e.target.files?.[0]
          e.target.value = ''
          if (selected) void open(selected)
        }}
      />
    </label>
  )

  return (
    <div className="page playback">
      <PageHead
        title={t('Recordings', 'Aufnahmen')}
        description={t('Play terminal recordings on this device.', 'Terminalausgaben lokal wiedergeben.')}
      >
        {file && picker}
      </PageHead>
      <div className="stack">
        <Notice>{error}</Notice>
        {!file ? (
          <Empty icon={SquareTerminal} title={t('Choose a recording', 'Terminalaufnahme auswählen')}>
            <p>
              {t(
                'Open an Asciicast v2 file (.cast) up to 64 MiB. Playback shows recorded output without running commands.',
                'Öffne eine .cast-Datei im Format Asciicast v2 mit bis zu 64 MiB. Bei der Wiedergabe werden keine Befehle ausgeführt.',
              )}
            </p>
            {picker}
          </Empty>
        ) : (
          <section className="list cast-player" aria-label={t('Terminal playback', 'Terminalwiedergabe')}>
            <div className="cast-bar">
              <SquareTerminal className="mint" size={16} />
              <b className="grow truncate" title={file.name}>
                {file.name}
              </b>
              <small>
                {file.cast.width} × {file.cast.height}
              </small>
              <IconBtn
                title={t('Close recording', 'Aufnahme schließen')}
                onClick={() => {
                  setRunning(false)
                  setFile(undefined)
                  setError('')
                }}
              >
                <X />
              </IconBtn>
            </div>
            <div className="cast-screen" style={{ backgroundColor: appearance.theme.background }}>
              <div className="cast-stage">
                <div ref={container} className="cast-content" />
              </div>
            </div>
            <div className="cast-bar">
              <button
                type="button"
                className="btn primary"
                aria-label={running ? 'Pause' : t('Play', 'Abspielen')}
                title={running ? 'Pause' : t('Play', 'Abspielen')}
                disabled={!duration || busy}
                onClick={() => {
                  if (time >= duration) seek(0)
                  setRunning(!running)
                }}
              >
                {running ? <Pause /> : <Play />}
              </button>
              <IconBtn
                title={t('Back to start', 'Zum Anfang')}
                onClick={() => {
                  setRunning(false)
                  seek(0)
                }}
              >
                <RotateCcw />
              </IconBtn>
              <code>{clock(time)}</code>
              <input
                className="grow"
                aria-label={t('Playback position', 'Wiedergabeposition')}
                aria-valuetext={clock(time)}
                type="range"
                min={0}
                max={duration}
                step="any"
                disabled={!duration}
                value={time}
                onChange={(e) => {
                  setRunning(false)
                  seek(e.target.valueAsNumber)
                }}
              />
              <code>{clock(duration)}</code>
              <select
                aria-label={t('Playback speed', 'Geschwindigkeit')}
                value={speed}
                onChange={(e) => setSpeed(+e.target.value)}
              >
                {[0.5, 1, 1.5, 2, 4].map((rate) => (
                  <option key={rate} value={rate}>
                    {rate.toLocaleString(t('en-US', 'de-DE'))}×
                  </option>
                ))}
              </select>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

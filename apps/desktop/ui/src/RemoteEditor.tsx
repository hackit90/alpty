import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, FilePenLine, Save, Search, X } from 'lucide-react'
import { invoke } from './api'
import { Busy, IconBtn, Modal, mod, Notice } from './common'
import { t } from './i18n'
import './RemoteEditor.css'

type Props = {
  id: string | undefined
  target: string
  path: string
  close: () => void
  saved: () => void
}
type TextFile = { text: string; digest: string }
type Prompt = 'replace' | 'copy' | 'discard'

const limit = 1024 * 1024
const lineHeight = 22
const endings = { LF: '\n', CRLF: '\r\n', CR: '\r', mixed: '\n' }

// Textarea values always use LF. Keep the byte order mark outside the
// editable buffer and restore the original separators on save.
function decode(path: string, { text, digest }: TextFile) {
  const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
  const body = text.slice(bom.length)
  const rest = body.replace(/\r\n/g, '')
  const crlf = rest.length !== body.length
  const cr = rest.includes('\r')
  const lf = rest.includes('\n')
  const format: keyof typeof endings =
    (crlf && (cr || lf)) || (cr && lf) ? 'mixed' : crlf ? 'CRLF' : cr ? 'CR' : 'LF'
  return { path, digest, bom, format, original: body.replace(/\r\n?/g, '\n') }
}

function lineOffsets(text: string) {
  const offsets = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) offsets.push(i + 1)
  return offsets
}

function lineAt(offsets: number[], position: number) {
  let start = 0
  let end = offsets.length
  while (start + 1 < end) {
    const mid = (start + end) >>> 1
    if (offsets[mid] > position) end = mid
    else start = mid
  }
  return start
}

// setSelectionRange doesn't scroll a textarea to the selection. Measure the
// prefix in the editor's own font so tabs and wide glyphs count correctly.
function reveal(field: HTMLTextAreaElement, offsets: number[]) {
  const index = field.selectionStart
  const line = lineAt(offsets, index)
  field.scrollTop = line * lineHeight - field.clientHeight / 2
  if (field.scrollWidth <= field.clientWidth) return
  const prefix = document.createElement('span')
  prefix.className = 'editor-measure'
  prefix.textContent = field.value.slice(offsets[line], index)
  field.before(prefix)
  const width = prefix.getBoundingClientRect().width
  prefix.remove()
  field.scrollLeft = width - field.clientWidth / 2
}

export default function RemoteEditor({ id, target, path, close, saved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<ReturnType<typeof decode>>()
  const [text, setText] = useState('')
  const [failure, setFailure] = useState('')
  const [prompt, setPrompt] = useState<Prompt>()
  const [copyName, setCopyName] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<'saved' | 'copied'>()
  const [caret, setCaret] = useState(0)
  const [scroll, setScroll] = useState(0)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [match, setMatch] = useState(-1)
  const currentPath = file?.path ?? path
  const location = target + ' · ' + currentPath
  const name = currentPath.slice(currentPath.lastIndexOf('/') + 1)
  const dirty = !!file && text !== file.original
  const encoded = useMemo(() => {
    if (!file) return { body: '', size: 0 }
    const body = file.bom + text.replace(/\n/g, endings[file.format])
    return { body, size: new TextEncoder().encode(body).byteLength }
  }, [file, text])
  const canSave = !!id && !!file && !saving && encoded.size <= limit
  const offsets = useMemo(() => lineOffsets(text), [text])
  const line = lineAt(offsets, caret)
  const column = caret - offsets[line] + 1
  const matches = useMemo(() => {
    if (!finding || !query) return []
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return Array.from(text.matchAll(new RegExp(literal, 'gi')), (m) => m.index!)
  }, [finding, query, text])

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    // A new transport after automatic reconnect must never replace a draft.
    if (!id || file) return
    let active = true
    setFailure('')
    invoke<TextFile>('sftp_read_text', { sshId: id, path })
      .then((result) => {
        if (!active) return
        const opened = decode(path, result)
        setFile(opened)
        setText(opened.original)
      })
      .catch((e) => {
        if (active) setFailure(String(e))
      })
    return () => {
      active = false
    }
  }, [id, file, path])
  useEffect(() => {
    if (file) editor.current?.focus()
  }, [file])
  useEffect(() => {
    if (finding) search.current?.select()
  }, [finding])
  useEffect(() => {
    const field = editor.current
    if (!field || !finding || match < 0) return
    const resize = () => {
      if (field.selectionStart === matches[match]) reveal(field, offsets)
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [finding, match, matches, offsets])
  useEffect(() => {
    if (!id && prompt !== 'discard') setPrompt(undefined)
  }, [id, prompt])

  function requestClose() {
    if (saving) return
    if (dirty) setPrompt('discard')
    else close()
  }
  function find() {
    const field = editor.current!
    const selection = text.slice(field.selectionStart, field.selectionEnd)
    if (selection && selection.length <= 256 && !selection.includes('\n')) {
      setQuery(selection)
      setMatch(-1)
    }
    if (finding) search.current?.select()
    else setFinding(true)
  }
  function jump(direction: number) {
    if (!matches.length) return
    const next =
      match < 0
        ? direction < 0
          ? matches.length - 1
          : 0
        : (match + direction + matches.length) % matches.length
    const index = matches[next]
    const field = editor.current!
    field.focus()
    field.setSelectionRange(index, index + query.length)
    reveal(field, offsets)
    setCaret(index + query.length)
    setMatch(next)
  }
  function hideFind() {
    setFinding(false)
    editor.current?.focus()
  }
  async function save(copy?: string) {
    if (!canSave || !file) return
    setPrompt(undefined)
    setSaving(true)
    setFailure('')
    setStatus(undefined)
    try {
      const digest = await invoke<string>('sftp_save_text', {
        sshId: id,
        path: file.path,
        digest: file.digest,
        text: encoded.body,
        copyTo: copy,
      })
      const nextPath = copy ? file.path.slice(0, file.path.lastIndexOf('/') + 1) + copy : file.path
      setFile({
        ...file,
        path: nextPath,
        digest,
        original: text,
        format: file.format === 'mixed' ? 'LF' : file.format,
      })
      setStatus('saved')
      saved()
    } catch (e) {
      setFailure(String(e))
    } finally {
      setSaving(false)
    }
  }
  async function copyText() {
    try {
      await navigator.clipboard.writeText(encoded.body)
      setStatus('copied')
    } catch {
      editor.current?.select()
      setFailure(
        t('Press ' + mod + 'C to copy the selection.', 'Drücke ' + mod + 'C, um die Auswahl zu kopieren.'),
      )
    }
  }

  const copyLabel = t('Save a copy', 'Kopie speichern')
  const findLabel = t('Find in file', 'In Datei suchen')
  const saveLabel = t('Save', 'Speichern')
  const discardLabel = t('Discard changes', 'Änderungen verwerfen')
  const title = t('Remote editor', 'Remote-Editor')
  const first = Math.max(0, Math.floor(scroll / lineHeight) - 2)
  // Bound the gutter to one screenful even for files with thousands of lines.
  const visible = Math.min(offsets.length - first, Math.ceil(820 / lineHeight) + 5)

  return (
    <dialog
      ref={dialog}
      className="remote-editor"
      aria-label={title}
      data-dirty={dirty || saving || undefined}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (finding) hideFind()
        else requestClose()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || !(e.metaKey || e.ctrlKey)) return
        const key = e.key.toLowerCase()
        if (!['s', 'f', 'g', 'w'].includes(key)) return
        e.preventDefault()
        if (prompt || saving || e.repeat) return
        if (key === 'w') requestClose()
        if (key === 's' && canSave && dirty) setPrompt('replace')
        if (key === 'f' && file) find()
        if (key === 'g' && finding) jump(e.shiftKey ? -1 : 1)
      }}
    >
      <div className="editor-head">
        <FilePenLine size={19} />
        <div className="editor-title">
          <h2 className="truncate">{name}</h2>
          <div className="truncate" title={location}>
            {location}
          </div>
        </div>
        {file && (
          <>
            <IconBtn title={findLabel + ' · ' + mod + 'F'} onClick={find}>
              <Search />
            </IconBtn>
            <button
              type="button"
              className="btn ghost"
              disabled={!canSave}
              onClick={() => {
                setCopyName(name + '.copy')
                setPrompt('copy')
              }}
            >
              {copyLabel}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!canSave || !dirty}
              title={saveLabel + ' · ' + mod + 'S'}
              onClick={() => setPrompt('replace')}
            >
              {saving ? <Busy /> : <Save />}
              {saveLabel}
            </button>
          </>
        )}
        <IconBtn title={t('Close editor', 'Editor schließen')} disabled={saving} onClick={requestClose}>
          <X />
        </IconBtn>
      </div>
      {!id && (
        <div className="editor-offline">
          {file
            ? t(
                'Disconnected. Your text is still here. Copy it before closing.',
                'Verbindung getrennt. Dein Text bleibt im Editor. Kopiere ihn vor dem Schließen.',
              )
            : t('Disconnected.', 'Verbindung getrennt.')}
          {file && (
            <button type="button" className="btn" onClick={copyText}>
              <Copy />
              {t('Copy text', 'Text kopieren')}
            </button>
          )}
        </div>
      )}
      <Notice>
        {encoded.size > limit
          ? t('The editor supports files up to 1 MiB.', 'Der Editor unterstützt Dateien bis 1 MiB.')
          : failure}
      </Notice>
      {!file && !failure && id && (
        <div className="editor-loading">
          <Busy />
          {t('Opening file…', 'Datei wird geöffnet …')}
        </div>
      )}
      {file && (
        <>
          {finding && (
            <div className="editor-search">
              <Search size={15} />
              <input
                ref={search}
                aria-label={findLabel}
                placeholder={findLabel}
                maxLength={256}
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setMatch(-1)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    jump(e.shiftKey ? -1 : 1)
                  }
                }}
              />
              <span aria-live="polite">
                {query &&
                  (matches.length
                    ? (match >= 0 ? match + 1 + ' / ' : '') + matches.length
                    : t('No matches', '0 Treffer'))}
              </span>
              <IconBtn
                title={t('Previous match', 'Vorheriger Treffer')}
                disabled={!matches.length}
                onClick={() => jump(-1)}
              >
                <ArrowUp />
              </IconBtn>
              <IconBtn
                title={t('Next match', 'Nächster Treffer')}
                disabled={!matches.length}
                onClick={() => jump(1)}
              >
                <ArrowDown />
              </IconBtn>
              <IconBtn title={t('Close search', 'Suche schließen')} onClick={hideFind}>
                <X />
              </IconBtn>
            </div>
          )}
          <div className="editor-code" style={{ lineHeight: lineHeight + 'px' }}>
            <div
              className="editor-gutter"
              aria-hidden="true"
              style={{ width: Math.max(3, String(offsets.length).length) + 3 + 'ch' }}
            >
              <div style={{ transform: 'translateY(' + (first * lineHeight - scroll) + 'px)' }}>
                {Array.from({ length: visible }, (_, i) => (
                  <div key={first + i} className={first + i === line ? 'current' : ''}>
                    {first + i + 1}
                  </div>
                ))}
              </div>
            </div>
            <textarea
              ref={editor}
              aria-label={t('File contents', 'Dateiinhalt')}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              readOnly={saving}
              wrap="off"
              value={text}
              onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
              onSelect={(e) => setCaret(e.currentTarget.selectionEnd)}
              onChange={(e) => {
                setText(e.target.value)
                setCaret(e.target.selectionEnd)
                setStatus(undefined)
                setMatch(-1)
              }}
            />
          </div>
          <div className="editor-status">
            <span role="status">
              {status === 'copied' ? (
                <>
                  <Check />
                  {t('Copied', 'Kopiert')}
                </>
              ) : dirty ? (
                t('Unsaved changes', 'Ungespeicherte Änderungen')
              ) : status === 'saved' ? (
                <>
                  <Check />
                  {t('Saved', 'Gespeichert')}
                </>
              ) : (
                'SFTP'
              )}
            </span>
            <span>
              {t('Ln ', 'Z. ')}
              {line + 1}
              {t(', Col ', ', Sp. ')}
              {column}
            </span>
            <span>
              {encoded.size < 1024 ? encoded.size + ' B' : (encoded.size / 1024).toFixed(1) + ' KiB'}
            </span>
            <span>UTF-8{file.bom && ' BOM'}</span>
            <span>{file.format === 'mixed' ? t('Mixed → LF', 'Gemischt → LF') : file.format}</span>
          </div>
        </>
      )}
      {prompt && file && (
        <Modal
          title={
            prompt === 'discard'
              ? discardLabel + '?'
              : prompt === 'copy'
                ? copyLabel
                : t('Save changes?', 'Änderungen speichern?')
          }
          close={() => setPrompt(undefined)}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (prompt === 'discard') close()
              else save(prompt === 'copy' ? copyName : undefined)
            }}
          >
            {prompt === 'copy' ? (
              <label>
                {t('New filename in the same folder', 'Neuer Dateiname im selben Ordner')}
                <input
                  required
                  autoFocus
                  value={copyName}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setCopyName(e.target.value)}
                />
              </label>
            ) : (
              <p>
                {prompt === 'discard'
                  ? t(
                      'Your unsaved edits to this file will be lost.',
                      'Deine ungespeicherten Änderungen gehen verloren.',
                    )
                  : t('Replace this file on the server?', 'Diese Datei auf dem Server ersetzen?')}
              </p>
            )}
            <code>
              {target + '\n'}
              {prompt === 'copy'
                ? currentPath.slice(0, currentPath.lastIndexOf('/') + 1) + copyName
                : currentPath}
            </code>
            {prompt !== 'discard' && file.format === 'mixed' && (
              <p>
                {t(
                  'Mixed line endings will be converted to LF.',
                  'Gemischte Zeilenenden werden in LF umgewandelt.',
                )}
              </p>
            )}
            <div className="bottom">
              <button type="button" className="btn" onClick={() => setPrompt(undefined)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                type="submit"
                className={'btn ' + (prompt === 'discard' ? 'redbtn' : 'primary')}
                disabled={
                  prompt === 'copy' &&
                  (!copyName.trim() || ['.', '..', name].includes(copyName) || /[/\\]/.test(copyName))
                }
              >
                {prompt === 'discard'
                  ? discardLabel
                  : prompt === 'copy'
                    ? copyLabel
                    : t('Replace file', 'Datei ersetzen')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </dialog>
  )
}

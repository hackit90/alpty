import { useEffect, useState } from 'react'
import { Check, Copy, FolderOpen, GitBranch, RefreshCw, X } from 'lucide-react'
import { invoke } from './api'
import { Busy, Empty, IconBtn, Notice, PageHead, native, useTask } from './common'
import { language, t } from './i18n'
import './GitView.css'

type Snapshot = {
  name: string
  head: string | null
  branch: string | null
  tracking: { name: string; ahead: number; behind: number } | null
  total: number
  changes: { path: string; index: string; worktree: string }[]
  history: { id: string; subject: string; author: string; seconds: number }[]
}

function status(key: string) {
  const labels: Record<string, string> = {
    added: t('Added', 'Neu'),
    modified: t('Modified', 'Geändert'),
    untracked: t('Untracked', 'Unversioniert'),
    type: t('Type changed', 'Typ geändert'),
    conflict: t('Conflict', 'Konflikt'),
    deleted: t('Deleted', 'Gelöscht'),
    renamed: t('Renamed', 'Umbenannt'),
    unreadable: t('Unreadable', 'Nicht lesbar'),
  }
  return labels[key] || '—'
}

export default function GitView() {
  const [repo, show] = useState<Snapshot>()
  const [filter, setFilter] = useState('')
  const [copied, setCopied] = useState('')
  const [copyFailed, setCopyFailed] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const { run, error, busy } = useTask()
  const load = (choose: boolean) =>
    run(async () => {
      let next: Snapshot | null
      try {
        next = await invoke<Snapshot | null>('git_snapshot', { choose })
      } catch (e) {
        if (!choose) {
          show(undefined)
          setUnavailable(true)
        }
        throw e
      }
      if (next) {
        show(next)
        setUnavailable(false)
        setCopyFailed('')
        setCopied('')
        if (choose) setFilter('')
      }
    })
  useEffect(() => {
    if (native) void load(false)
  }, [])
  const chooseButton = (
    <button className={repo ? 'btn' : 'btn primary'} disabled={busy} onClick={() => load(true)}>
      <FolderOpen />
      {t('Choose repository', 'Repository wählen')}
    </button>
  )
  const rows = repo?.changes.filter((row) => row.path.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <div className="page git-view">
      <PageHead
        title="Git"
        description={t('Local changes and recent commits', 'Lokale Änderungen und letzte Commits')}
      >
        {(repo || unavailable) && (
          <>
            {chooseButton}
            <button className="btn" onClick={() => load(false)} disabled={busy}>
              {busy ? <Busy /> : <RefreshCw />}
              {t('Refresh', 'Aktualisieren')}
            </button>
            <IconBtn
              title={t('Close repository', 'Repository schließen')}
              onClick={() =>
                run(async () => {
                  await invoke('git_close')
                  show(undefined)
                  setUnavailable(false)
                  setCopyFailed('')
                  setCopied('')
                  setFilter('')
                })
              }
              disabled={busy}
            >
              <X />
            </IconBtn>
          </>
        )}
      </PageHead>
      <Notice>{error}</Notice>
      {!native ? (
        <Empty icon={GitBranch} title={t('Available in the desktop app', 'In der Desktop-App verfügbar')} />
      ) : !repo ? (
        <Empty icon={GitBranch} title={t('Open a local repository', 'Lokales Repository öffnen')}>
          <p>
            {t(
              'Choose the project folder that contains .git. Alpine Ty reads the working tree and commit history.',
              'Wähle den Projektordner mit .git. Alpine Ty liest den Arbeitsstand und den Commit-Verlauf.',
            )}
          </p>
          {!unavailable && (busy ? <Busy /> : chooseButton)}
        </Empty>
      ) : (
        <>
          <div className="git-current">
            <h2 dir="auto">{repo.name}</h2>
            <span>
              <GitBranch size={16} />
              {repo.branch || 'Detached HEAD'}
            </span>
            {repo.head && <code>{repo.head.slice(0, 10)}</code>}
            {repo.tracking ? (
              <span className="hint">
                {repo.tracking.name} · {repo.tracking.ahead} {t('ahead', 'voraus')}, {repo.tracking.behind}{' '}
                {t('behind', 'zurück')} {t('at last fetch', 'beim letzten Abruf')}
              </span>
            ) : (
              repo.branch && <span className="hint">{t('No upstream', 'Kein Upstream')}</span>
            )}
          </div>
          <section aria-label={t('Changes', 'Änderungen')}>
            <div className="git-heading">
              <h2>
                {t('Changes', 'Änderungen')} ({repo.total})
              </h2>
              {repo.total > 0 && (
                <input
                  type="search"
                  aria-label={t('Filter paths', 'Pfade filtern')}
                  placeholder={t('Filter paths', 'Pfade filtern')}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
            </div>
            {repo.total > repo.changes.length && (
              <p>
                {t('Showing the first', 'Angezeigt werden die ersten')} {repo.changes.length}{' '}
                {t('paths.', 'Pfade.')}
              </p>
            )}
            {rows?.length ? (
              <table aria-label={t('Changed paths', 'Geänderte Pfade')}>
                <thead>
                  <tr>
                    <th>{t('Path', 'Pfad')}</th>
                    <th>{t('Staged', 'Im Index')}</th>
                    <th>{t('Working tree', 'Arbeitsverzeichnis')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, i) => (
                    <tr key={i}>
                      <td>
                        <code dir="auto">{row.path}</code>
                      </td>
                      <td>{status(row.index)}</td>
                      <td>{status(row.worktree)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>
                {repo.total
                  ? t('No matching paths.', 'Keine passenden Pfade.')
                  : t('No changes outside submodules.', 'Keine Änderungen außerhalb von Submodulen.')}
              </p>
            )}
          </section>
          <section aria-label={t('Recent commits', 'Letzte Commits')}>
            <h2>{t('Recent commits', 'Letzte Commits')}</h2>
            {repo.history.length === 0 ? (
              <p>{t('No commits yet.', 'Noch keine Commits.')}</p>
            ) : (
              <ul>
                {repo.history.map((c) => {
                  const date = new Date(c.seconds * 1000)
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        className="git-id"
                        title={t('Copy commit ID', 'Commit-ID kopieren') + ' · ' + c.id}
                        aria-label={t('Copy commit ID', 'Commit-ID kopieren') + ' ' + c.id.slice(0, 10)}
                        onClick={() =>
                          run(async () => {
                            setCopied('')
                            setCopyFailed('')
                            try {
                              await navigator.clipboard.writeText(c.id)
                              setCopied(c.id)
                            } catch {
                              setCopyFailed(c.id)
                            }
                          })
                        }
                      >
                        {copied === c.id ? <Check size={13} /> : <Copy size={13} />}
                        {c.id.slice(0, 10)}
                        {copied === c.id && <small role="status">{t('Copied', 'Kopiert')}</small>}
                        {copyFailed === c.id && (
                          <small role="alert">{t('Copy failed', 'Kopieren fehlgeschlagen')}</small>
                        )}
                      </button>
                      <span>
                        <bdi>{c.subject || t('(no subject)', '(ohne Betreff)')}</bdi>
                        <small>
                          <bdi>{c.author}</bdi>
                        </small>
                      </span>
                      {Number.isFinite(+date) && (
                        <time dateTime={date.toISOString()}>{date.toLocaleDateString(language())}</time>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}

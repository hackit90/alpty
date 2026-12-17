import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import * as api from './api'
import { Busy, Modal, Notice, useTask } from './common'
import { t } from './i18n'

export type Change = {
  mode: 'delete' | 'rename' | 'mkdir' | 'permissions'
  items: api.SftpEntry[]
}
type Failure = { path: string; reason: string }
export function octal(mode?: number) {
  return mode != null ? (mode & 0o7777).toString(8).padStart(3, '0') : '–'
}

export function metadata(item: api.SftpEntry) {
  const when =
    item.modified != null ? new Date(item.modified * 1000).toLocaleString(t('en-US', 'de-CH')) : '–'
  return [
    item.is_dir || item.size == null ? '' : item.size.toLocaleString(t('en-US', 'de-CH')) + ' B',
    when,
    'UID ' + (item.uid ?? '–'),
    'GID ' + (item.gid ?? '–'),
    octal(item.permissions),
  ]
    .filter(Boolean)
    .join(' · ')
}

function unsupported({ permissions, is_link }: api.SftpEntry) {
  if (is_link || permissions == null || permissions & 0o7000) return true
  const type = permissions & 0o170000
  return type !== 0 && type !== 0o100000 && type !== 0o40000
}

function validateName(name: string) {
  return !!name.trim() && !['.', '..'].includes(name) && !/[\u0000-\u001f\u007f/]/.test(name)
}

function Rights({ value, update }: { value: string; update: (text: string) => void }) {
  const mode = /^[0-7]{3}$/.test(value) ? parseInt(value, 8) : undefined
  const roles = [t('Owner', 'Eigentümer'), t('Group', 'Gruppe'), t('Others', 'Andere')]
  const permissions = [t('Read', 'Lesen'), t('Write', 'Schreiben'), t('Execute', 'Ausführen')]
  return (
    <>
      <label>
        {t('Octal mode', 'Oktalwert')}
        <input
          autoFocus
          data-focus
          value={value}
          placeholder={t('Mixed', 'Unterschiedlich')}
          inputMode="numeric"
          maxLength={3}
          pattern="[0-7]{3}"
          required
          onChange={(e) => update(e.target.value)}
        />
      </label>
      <table className="access-rights">
        <thead>
          <tr>
            <th />
            {permissions.map((name) => (
              <th key={name}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {roles.map((role, row) => (
            <tr key={role}>
              <th scope="row">{role}</th>
              {permissions.map((name, col) => {
                const bit = 1 << (8 - row * 3 - col)
                return (
                  <td key={name}>
                    <input
                      type="checkbox"
                      aria-label={role + ' · ' + name}
                      disabled={mode == null}
                      checked={!!((mode ?? 0) & bit)}
                      onChange={() => update(octal((mode ?? 0) ^ bit))}
                    />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {mode == null ? (
        <small>
          {t(
            'Enter three octal digits (000–777) for the entire selection.',
            'Drei Oktalziffern (000–777) für die gesamte Auswahl eingeben.',
          )}
        </small>
      ) : (
        <small>
          {t(
            'Applies only to these entries. File contents and subfolders stay untouched.',
            'Gilt nur für diese Einträge. Inhalte und Unterordner bleiben unverändert.',
          )}
        </small>
      )}
    </>
  )
}

export default function FileChanges({
  change: { mode, items },
  path,
  id,
  target,
  close,
}: {
  change: Change
  path: string
  id: string
  target: string
  close: (changed: boolean) => void
}) {
  const task = useTask()
  const multi = items.length > 1
  const [name, setName] = useState(mode === 'rename' && !multi ? items[0].name : '')
  const [suffix, setSuffix] = useState('')
  const [failures, setFailures] = useState<Failure[]>()
  const [value, update] = useState(() =>
    items.every((item) => item.permissions === items[0]?.permissions) ? octal(items[0]?.permissions) : '',
  )
  const modeBits = /^[0-7]{3}$/.test(value) ? parseInt(value, 8) : undefined
  const lockout =
    mode === 'permissions' &&
    modeBits != null &&
    (!(modeBits & 0o400) || (!(modeBits & 0o100) && items.some((item) => item.is_dir)))
  const denied = mode === 'permissions' && items.some(unsupported)
  const invalid =
    items.length > 256 ||
    (mode === 'permissions' && (denied || !/^[0-7]{3}$/.test(value))) ||
    (mode === 'mkdir' && !validateName(name)) ||
    (mode === 'rename' && items.some((item) => !validateName(next(item)) || next(item) === item.name))
  const title = {
    permissions: t('Permissions', 'Berechtigungen'),
    mkdir: t('New folder', 'Neuer Ordner'),
    delete: t('Delete', 'Löschen'),
    rename: t('Rename', 'Umbenennen'),
  }[mode]
  function next(item: api.SftpEntry) {
    return multi ? name + item.name + suffix : name
  }
  function address(leaf: string) {
    return path.replace(/\/$/, '') + '/' + leaf
  }
  function dismiss() {
    if (!task.busy) close(!!failures)
  }
  function apply() {
    if (task.busy || invalid || failures) return
    void task.run(async () => {
      let failed: Failure[] = []
      if (mode === 'permissions') {
        failed = await api.invoke<Failure[]>('sftp_chmod', {
          sshId: id,
          mode: parseInt(value, 8),
          targets: items.map((item) => ({ path: item.path, ...api.sftpSnapshot(item) })),
        })
      } else if (mode === 'mkdir') {
        await api.sftpMkdir(id, address(name))
      } else {
        for (const item of items) {
          try {
            if (mode === 'delete') await api.sftpDelete(id, item)
            else await api.sftpRename(id, item, address(next(item)))
          } catch (error) {
            failed.push({ path: item.path, reason: String(error) })
          }
        }
      }
      if (failed.length) setFailures(failed)
      else close(true)
    })
  }
  return (
    <Modal title={title} icon={mode === 'permissions' ? ShieldCheck : undefined} close={dismiss}>
      <form
        className="stack transfer-confirm file-changes"
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
      >
        <div>
          <bdi>{target}</bdi> <bdi>{path}</bdi>
        </div>
        {items.length > 0 && !failures && (
          <ul>
            {items.map((item) => (
              <li key={item.path}>
                <bdi>{item.name}</bdi>
                {mode === 'rename' && multi ? <bdi>→ {next(item)}</bdi> : <small>{metadata(item)}</small>}
              </li>
            ))}
          </ul>
        )}
        {failures ? (
          <>
            <Notice>
              {t(
                `${failures.length} of ${items.length} changes failed.`,
                `${failures.length} von ${items.length} Änderungen fehlgeschlagen.`,
              )}
            </Notice>
            <ul>
              {failures.map((item) => (
                <li key={item.path}>
                  <bdi>{item.path}</bdi>
                  <span>{item.reason}</span>
                </li>
              ))}
            </ul>
            <div className="bottom">
              <button type="button" className="btn" onClick={dismiss}>
                {t('Refresh folder', 'Ordner aktualisieren')}
              </button>
            </div>
          </>
        ) : (
          <>
            {items.length > 256 && (
              <Notice>
                {t('Choose up to 256 items at a time.', 'Wähle bis zu 256 Einträge auf einmal.')}
              </Notice>
            )}
            {mode === 'delete' && (
              <p>
                {t(
                  'Delete these entries permanently from the server? Only empty folders can be removed.',
                  'Diese Einträge endgültig vom Server löschen? Nur leere Ordner können gelöscht werden.',
                )}
              </p>
            )}
            {mode === 'permissions' &&
              (denied ? (
                <Notice>
                  {t(
                    'Select files or folders with known permissions. Links and special mode bits are excluded.',
                    'Wähle Dateien oder Ordner mit bekannten Rechten. Links und Sonderrechte sind ausgeschlossen.',
                  )}
                </Notice>
              ) : (
                <Rights value={value} update={update} />
              ))}
            {(mode === 'mkdir' || mode === 'rename') &&
              (multi ? (
                <div className="fields">
                  <label>
                    {t('Prefix', 'Präfix')}
                    <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    {t('Suffix', 'Suffix')}
                    <input value={suffix} onChange={(e) => setSuffix(e.target.value)} />
                  </label>
                </div>
              ) : (
                <label>
                  Name
                  <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
                </label>
              ))}
            {mode === 'rename' && multi && (
              <small>
                {t('Existing names are never replaced.', 'Bestehende Einträge werden nicht überschrieben.')}
              </small>
            )}
            {lockout && (
              <Notice>
                {t(
                  'Removing owner read or folder execute permission can lock you out. Alpine Ty needs read access to change file permissions again.',
                  'Ohne Leserecht des Eigentümers oder Ausführungsrecht am Ordner kannst du den Zugriff verlieren. Alpine Ty benötigt Lesezugriff, um Dateirechte erneut zu ändern.',
                )}
              </Notice>
            )}
            <Notice>{task.error}</Notice>
            <div className="bottom">
              <button type="button" className="btn" disabled={task.busy} onClick={dismiss}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                type="submit"
                className={'btn ' + (mode === 'delete' ? 'redbtn' : 'primary')}
                disabled={task.busy || invalid}
              >
                {task.busy && <Busy />}
                {mode === 'permissions' ? t('Apply permissions', 'Rechte anwenden') : title}
              </button>
            </div>
          </>
        )}
      </form>
    </Modal>
  )
}

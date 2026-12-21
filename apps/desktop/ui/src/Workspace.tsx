import { useEffect, useRef } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  Copy,
  CopyPlus,
  Pencil,
  X,
  Power,
  PanelTop,
  RefreshCw,
} from 'lucide-react'
import type { Connection, SessionProfile } from './api'
import { Modal, ProtocolIcon } from './common'
import { address, local, tabTitle } from './profiles'
import { t } from './i18n'
import { shortcuts } from './shortcuts'
import './Workspace.css'

const labels = ['blue', 'good', 'yellow', 'purple', 'danger'] as const
export type Label = (typeof labels)[number]
export type Layout = 'auto' | 'stack' | 'columns'
const key = 'alpty.workspace'
type Saved = {
  profile: string
  title?: string
  ordinal?: number
  label?: Label
  active: boolean
  visible: boolean
}
type View = { tabs: Connection[]; split: string[]; active: string; layout: Layout }

// Only persist pointers to saved profiles. Reading a workspace can never start
// a process, restore a remote endpoint from Web storage or replay input.
function read(profiles: SessionProfile[]): View | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key) || 'null')
    if (!Array.isArray(data?.tabs)) return
    const tabs: Connection[] = [],
      split: string[] = []
    let active = ''
    const saved = new Map([local, ...profiles].map((p) => [p.id, p]))
    for (const item of data.tabs.slice(0, 128) as Saved[]) {
      const profile = saved.get(item?.profile)
      if (!profile) continue
      const id = crypto.randomUUID()
      tabs.push({
        id,
        profile,
        state: 'closed',
        dormant: true,
        title: typeof item.title === 'string' ? item.title.slice(0, 100) : undefined,
        ordinal: Number.isSafeInteger(item.ordinal) ? item.ordinal : undefined,
        label: item.label && labels.includes(item.label) ? item.label : undefined,
      })
      if (item.visible && split.length < 8) split.push(id)
      if (item.active) active = id
    }
    if (!tabs.length) return
    const layout: Layout = data.layout === 'stack' || data.layout === 'columns' ? data.layout : 'auto'
    return {
      tabs,
      split: split.length >= 2 ? split : [],
      active: split.length ? (split.includes(active) ? active : split[0]) : active || tabs[0].id,
      layout,
    }
  } catch {
    return
  }
}

export function useWorkspace(
  enabled: boolean,
  profiles: SessionProfile[],
  loaded: boolean,
  view: View,
  restore: (v: View) => void,
) {
  const initialized = useRef(false)
  const { tabs, split, active, layout } = view
  useEffect(() => {
    if (!loaded) return
    try {
      if (!enabled) {
        initialized.current = true
        localStorage.removeItem(key)
        return
      }
      if (!initialized.current) {
        initialized.current = true
        const previous = read(profiles)
        if (previous && !tabs.length) {
          restore(previous)
          return
        }
      }
      const saved = new Set([local.id, ...profiles.map((p) => p.id)])
      const refs: Saved[] = tabs
        .filter((t) => saved.has(t.profile.id))
        .slice(0, 128)
        .map((t) => ({
          profile: t.profile.id,
          ordinal: t.ordinal,
          label: t.label,
          title: t.title,
          active: t.id === active,
          visible: split.includes(t.id),
        }))
      const json = JSON.stringify({ tabs: refs, layout })
      if (localStorage.getItem(key) !== json) localStorage.setItem(key, json)
    } catch {
      /* Storage may be unavailable in private webviews. */
    }
  }, [tabs, split, active, layout, enabled, profiles, loaded])
}

export function Restored({
  tab,
  active,
  select,
  connect,
}: {
  tab: Connection
  active: boolean
  select: () => void
  connect: () => void
}) {
  const name = tabTitle(tab)
  const endpoint = address(tab.profile)
  const nameId = 'offline-name-' + tab.id
  const addressId = 'offline-address-' + tab.id
  return (
    <section className={'pane restored' + (active ? ' active' : '')} onPointerDown={select} onFocus={select}>
      <ProtocolIcon type={tab.profile.session.type} size={24} />
      <strong className="truncate" id={nameId} title={name}>
        {name}
      </strong>
      <code className="truncate" id={addressId} title={endpoint}>
        {endpoint}
      </code>
      <span>Offline</span>
      <button
        className="btn primary"
        aria-describedby={nameId + ' ' + addressId}
        onClick={(event) => {
          // The second click on “Open offline” can land on a newly shown pane.
          if (event.detail <= 1) connect()
        }}
      >
        <Power />
        {t('Connect', 'Verbinden')}
      </button>
    </section>
  )
}

export const copyOutputLabel = () => t('Copy all output', 'Gesamte Ausgabe kopieren')

export function TabActions({
  tab,
  close,
  rename,
  duplicate,
  duplicateSplit,
  copyOutput,
  restart,
  remove,
  move,
  index,
  total,
  color,
}: {
  tab: Connection
  close: () => void
  rename: () => void
  duplicate?: () => void
  duplicateSplit?: () => void
  copyOutput?: () => void
  restart?: () => void
  remove: () => void
  move: (n: number) => void
  index: number
  total: number
  color: (c?: Label) => void
}) {
  const act = (fn: () => void) => () => {
    close()
    fn()
  }
  const names = [
    t('Blue', 'Blau'),
    t('Green', 'Grün'),
    t('Yellow', 'Gelb'),
    t('Purple', 'Lila'),
    t('Red', 'Rot'),
  ]
  return (
    <Modal title={t('Tab options', 'Tab-Optionen')} icon={PanelTop} close={close}>
      <div className="stack">
        <strong className="truncate">
          {tabTitle(tab)} · {address(tab.profile)}
        </strong>
        <div className="tab-colors">
          <span>{t('Label', 'Markierung')}</span>
          {labels.map((c, i) => (
            <button
              key={c}
              aria-label={names[i]}
              aria-pressed={tab.label === c}
              title={names[i]}
              style={{ background: 'var(--' + c + ')' }}
              onClick={act(() => color(c))}
            />
          ))}
          <button className="textbutton" onClick={act(() => color())}>
            {t('Clear', 'Entfernen')}
          </button>
        </div>
        <div className="tab-actions">
          <button className={duplicate ? 'btn' : 'btn tab-wide'} onClick={act(rename)}>
            <Pencil />
            {t('Rename', 'Umbenennen')}
          </button>
          {duplicate && (
            <button className="btn" onClick={act(duplicate)}>
              <CopyPlus />
              {t('Duplicate', 'Duplizieren')}
            </button>
          )}
          {duplicateSplit && (
            <button className="btn tab-wide" onClick={act(duplicateSplit)}>
              <Columns2 />
              {shortcuts.duplicateSplit.label()}
            </button>
          )}
          {restart && (
            <button className="btn tab-wide" onClick={act(restart)}>
              <RefreshCw />
              {shortcuts.restart.label()}
            </button>
          )}
          {copyOutput && (
            <button className="btn tab-wide" onClick={act(copyOutput)}>
              <Copy />
              {copyOutputLabel()}
            </button>
          )}
          <button className="btn" disabled={index <= 0} onClick={act(() => move(-1))}>
            <ArrowLeft />
            {t('Move left', 'Nach links')}
          </button>
          <button className="btn" disabled={index >= total - 1} onClick={act(() => move(1))}>
            <ArrowRight />
            {t('Move right', 'Nach rechts')}
          </button>
        </div>
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn redbtn" onClick={act(remove)}>
            <X />
            {t('Close tab', 'Tab schließen')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

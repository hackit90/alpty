import { useRef, useEffect, useState, type ReactNode, type ComponentProps } from 'react'
import {
  AlertCircle,
  Cable,
  FolderOpen,
  LoaderCircle,
  Monitor,
  PanelsTopLeft,
  Radio,
  SquareTerminal,
  Terminal,
  X,
  Waypoints,
  ScreenShare,
  type LucideIcon,
} from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import type { Protocol } from './api'

export const native = isTauri()
export const mac = navigator.platform.toLowerCase().includes('mac')
export const mod = mac ? '⌘' : 'Ctrl+'
export const protocols: Record<Protocol, [LucideIcon, string, string]> = {
  ssh: [Terminal, 'mint', 'Secure Shell'],
  sftp: [FolderOpen, 'blue', 'Dateitransfer'],
  rdp: [Monitor, 'purple', 'Remote Desktop'],
  vnc: [ScreenShare, 'orange', 'Bildschirmfreigabe'],
  serial: [Cable, 'rose', 'Serielle Konsole'],
  telnet: [Waypoints, 'yellow', 'Unverschlüsselt'],
  mosh: [Radio, 'mint', 'Mobile Shell'],
  x11: [PanelsTopLeft, 'purple', 'SSH mit X11'],
  local_shell: [SquareTerminal, 'mint', 'Lokale Shell'],
}
export function ProtocolIcon({
  type,
  size = 18,
  box = false,
}: {
  type: Protocol
  size?: number
  box?: boolean
}) {
  const [Icon, color] = protocols[type]
  return (
    <span className={'picon ' + color + (box ? ' boxed' : '')}>
      <Icon size={size} />
    </span>
  )
}

export function IconBtn({
  title,
  children,
  className = '',
  ...rest
}: ComponentProps<'button'> & { title: string }) {
  return (
    <button type="button" aria-label={title} title={title} className={'iconbtn ' + className} {...rest}>
      {children}
    </button>
  )
}
export function Modal({
  title,
  children,
  close,
  wide = false,
  icon: Icon,
}: {
  title: string
  icon?: LucideIcon
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    const first = d.querySelector<HTMLElement>(
      '.modalbody input:not([type=checkbox],[type=file],[disabled]):placeholder-shown,.modalbody input[type=search],.modalbody input[type=password],.modalbody input[data-focus]',
    )
    const fallback = d.querySelector<HTMLElement>(
      '.modalbody input:not([type=checkbox],[type=file],[disabled]),.modalbody textarea,.modalbody button:not([disabled],.redbtn)',
    )
    ;(first || fallback)?.focus({ preventScroll: true })
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modalinner">
        <div className="modalhead">
          {Icon && <Icon size={19} />}
          <h2>{title}</h2>
          <IconBtn title="Dialog schließen" onClick={close}>
            <X />
          </IconBtn>
        </div>
        <div className="modalbody">{children}</div>
      </div>
    </dialog>
  )
}
export function Notice({ children }: { children: ReactNode }) {
  return children ? (
    <div className="notice" role="alert">
      <AlertCircle size={16} />
      <div>{children}</div>
    </div>
  ) : null
}
export function Busy() {
  return <LoaderCircle size={16} className="spin" />
}
export function useTask() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const run = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(String(e).replace(/^Error: /, ''))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, setError }
}
export function useStored<T>(name: string, initial: T) {
  const [v, update] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem('alpty.' + name) || 'null') ?? initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    localStorage.setItem('alpty.' + name, JSON.stringify(v))
  }, [v, name])
  return [v, update] as const
}
export function Empty({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <Icon size={28} />
      <h3>{title}</h3>
      {children}
    </div>
  )
}
export function PageHead({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children?: ReactNode
}) {
  return (
    <div className="pagehead">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className="actions">{children}</div>
    </div>
  )
}

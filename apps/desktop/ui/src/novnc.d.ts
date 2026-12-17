declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: object)
    scaleViewport: boolean
    viewOnly: boolean
    disconnect(): void
    sendCtrlAltDel(): void
    approveServer(): void
    sendCredentials(credentials: Record<string, string>): void
    focus(): void
  }
}

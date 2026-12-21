import type { Step } from './macroFormat'
import type { Target } from './targets'

export type Write = (
  target: Target,
  data: string,
  signal: AbortSignal,
  waitFor?: string,
  onSent?: () => void,
) => Promise<void>
export type Phase = 'ready' | 'sending' | 'waiting' | 'sent' | 'delay'
export type Progress = { index: number; phases: Phase[]; busy: boolean }

// The snapshot is also the final receipt. After cancellation, 'sending' means
// unknown delivery and 'waiting' means the transport acknowledged the write.
// No shell input or output is stored in the receipt.
export function macroRun(
  targets: Target[],
  steps: Step[],
  write: Write,
  update: (progress: Progress) => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  let current: Progress = { index: 0, phases: targets.map(() => 'ready'), busy: false }
  function publish(progress: Progress) {
    if (signal.aborted) return
    current = progress
    update(current)
  }
  function mark(i: number, phase: Phase) {
    publish({ ...current, phases: current.phases.map((previous, pos) => (pos === i ? phase : previous)) })
  }
  function stop() {
    if (signal.aborted) return
    controller.abort()
    return current
  }
  async function next(index: number) {
    if (signal.aborted || current.busy || index !== current.index) return
    const step = steps[index]
    const data = step.text + (step.enter ? '\r' : '')
    publish({ index, busy: true, phases: targets.map(() => (data ? 'sending' : 'delay')) })
    // Start all writes for this step together. The caller stops the entire
    // group on the first failure. No next step is scheduled while any target
    // still needs an acknowledgement or its own output match.
    if (data)
      await Promise.all(
        targets.map(async (target, i) => {
          try {
            await write(target, data, signal, step.waitFor, () => {
              if (step.waitFor) mark(i, 'waiting')
            })
            mark(i, 'sent')
          } catch (error) {
            if (targets.length === 1) throw error
            const reason = error instanceof Error ? error.message : String(error)
            throw new Error('#' + (i + 1) + ' · ' + reason)
          }
        }),
      )
    if (signal.aborted) return
    if (index + 1 === steps.length) return true
    publish({ index: index + 1, phases: targets.map(() => 'ready'), busy: false })
  }
  return { next, stop, snapshot: () => current }
}

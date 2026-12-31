import type { ReactNode } from 'react'
import type { RunInfo } from '../../api'

/** Why there is no answer. After an error of the assistant, its work can go on from there. */
export function Failure({
  failed,
  error,
  waits,
  goOn,
  children,
}: {
  failed?: RunInfo
  /** What went wrong elsewhere. */
  error?: string
  /** Why that has to wait. */
  waits: string
  goOn: (run: RunInfo) => void
  children?: ReactNode
}) {
  const text = error || failed?.error
  if (!text) return null
  return (
    <div className="ai-warning" role="alert">
      <span>{text}</span>
      {failed && (
        <button disabled={!!waits} title={waits || undefined} onClick={() => goOn(failed)}>
          Continue
        </button>
      )}
      {children}
    </div>
  )
}

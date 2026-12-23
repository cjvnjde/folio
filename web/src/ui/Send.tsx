import { ArrowUp, Square } from 'lucide-react'

/** The round button of a prompt. While a request runs, it stops the request. */
export function Send({
  stop,
  label,
  disabled,
  send,
}: {
  /** Ends the request that is running. Without one, the button sends. */
  stop?: () => void
  label: string
  disabled: boolean
  send: () => void
}) {
  return (
    <button
      className="ai-send"
      aria-label={stop ? 'Stop' : label}
      title={stop ? 'Stop' : label}
      disabled={!stop && disabled}
      onClick={stop ?? send}
    >
      {stop ? <Square fill="currentColor" size={12} /> : <ArrowUp size={19} />}
    </button>
  )
}

import { useId, useState } from 'react'
import { Plug } from 'lucide-react'
import type { ServerQuestion } from '../../api'

/** A call to an MCP server that waits for the owner. */
export interface AskedPermission extends ServerQuestion {
  /** What went wrong with the answer before. */
  error?: string
  answer: (allow: boolean) => void
}

/** Asks the owner whether a tool of an MCP server may run, and shows all that is sent. */
export function Permission({ question }: { question: AskedPermission }) {
  const { server, tool, arguments: sent, error, answer } = question
  const [answered, setAnswered] = useState(false)
  const id = useId()
  function choose(allow: boolean) {
    setAnswered(true)
    answer(allow)
  }
  return (
    // The focus stays where it is: a key that is meant for the prompt must not allow anything.
    <div className="ai-permission" role="group" aria-labelledby={id}>
      <div id={id} className="ai-permission-title" role="status">
        <Plug size={15} />
        <span>
          Allow <strong>{server}</strong> to run <code>{tool}</code>?
        </span>
      </div>
      {sent !== '{}' && (
        <pre tabIndex={0} aria-label="What is sent" dir="ltr">
          {sent}
        </pre>
      )}
      {error && (
        <div className="ai-warning" role="alert">
          {error}
        </div>
      )}
      <div className="ai-permission-actions">
        <button disabled={answered && !error} onClick={() => choose(false)}>
          Don’t allow
        </button>
        <button className="primary" disabled={answered && !error} onClick={() => choose(true)}>
          Allow
        </button>
      </div>
    </div>
  )
}

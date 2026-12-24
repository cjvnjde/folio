import { ChevronRight } from 'lucide-react'
import type { ServerCall } from '../api'

const outcomes: Partial<Record<ServerCall['status'], string>> = {
  declined: 'Not allowed',
  failed: 'Failed',
  unknown: 'No answer',
}

/** The MCP servers that an answer is based on, with what they were asked. */
export function ServerCalls({ calls }: { calls: ServerCall[] }) {
  const used = calls.filter(({ status }) => status !== 'declined')
  const servers = [...new Set((used.length ? used : calls).map(({ server }) => server))].join(', ')
  return (
    <details className="ai-changes ai-calls">
      <summary>
        {used.length ? `Used ${servers}` : `${servers} not used`} <ChevronRight size={13} />
      </summary>
      <ul>
        {calls.map(({ server, tool, arguments: sent, status }, index) => (
          <li key={index}>
            <strong>{tool}</strong> {servers.includes(',') && <span>{server}</span>}
            {outcomes[status] && <em>{outcomes[status]}</em>}
            {sent !== '{}' && <code dir="ltr">{sent}</code>}
          </li>
        ))}
      </ul>
    </details>
  )
}

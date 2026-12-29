import { useRef, type ReactNode } from 'react'
import type { ServerInfo } from '../../api'
import { serversIn } from '../marks/serverNames'

/**
 * Marks the MCP servers that the text of a field names. A field can't do that by itself, so the
 * same text with the marks lies behind it.
 */
export function ServerMarks({
  text,
  servers,
  children,
}: {
  text: string
  servers?: ServerInfo[]
  children: ReactNode
}) {
  const behind = useRef<HTMLDivElement>(null)
  let end = 0
  const pieces = serversIn(text, servers).flatMap(({ from, to }) => {
    const before = text.slice(end, from)
    end = to
    return [before, <mark key={from}>{text.slice(from, to)}</mark>]
  })
  return (
    <div
      className="property-marked"
      onScrollCapture={({ target }) => {
        behind.current!.scrollTop = (target as HTMLElement).scrollTop
      }}
    >
      <div aria-hidden="true" ref={behind}>
        {pieces}
        {text.slice(end)}
      </div>
      {children}
    </div>
  )
}

import { ChevronRight } from 'lucide-react'
import type { Change } from './changes'

/** What the last answer did to the note. */
export function ChangeSummary({ change, reuse }: { change: Change; reuse: () => void }) {
  if (!change.applied)
    return (
      <section className="ai-changes row" aria-label="Assistant changes">
        <span role="status">The text changed. No edits applied.</span>
        <button onClick={reuse}>Reuse request</button>
      </section>
    )
  if (!change.edits?.length) return <div className="ai-changes">Layout updated</div>
  return (
    <details className="ai-changes">
      <summary>
        Edited <ChevronRight size={13} />
      </summary>
      <div className="ai-diff" aria-label="Markdown changes">
        {change.edits.map(({ quote, replacement }, index) => (
          <div key={index}>
            {quote && <del>{quote}</del>}
            {replacement && <ins>{replacement}</ins>}
          </div>
        ))}
      </div>
    </details>
  )
}

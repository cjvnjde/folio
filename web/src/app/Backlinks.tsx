import { useEffect, useState } from 'react'
import { Link2 } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import { snippet } from '../markdown/plain'
import type { Vault } from '../sync/types'
import { PanelHeader } from '../ui/PanelHeader'
import { withoutEnding } from '../vault/paths'

/** The panel with the notes that link to this one. */
export function Backlinks({
  id,
  vault,
  open,
  close,
}: {
  id: string
  vault: Vault
  // Opens a note at the link in it.
  open: (id: string, anchor: number) => void
  close: () => void
}) {
  return (
    <>
      <PanelHeader title="Backlinks" close={close} />
      <div className="context-body note-navigation">
        <IncomingLinks key={id} id={id} vault={vault} open={open} />
      </div>
    </>
  )
}

function IncomingLinks({
  id,
  vault,
  open,
}: {
  id: string
  vault: Vault
  open: (id: string, anchor: number) => void
}) {
  const { entries, links } = vault
  const [found, setFound] = useState<Awaited<ReturnType<Vault['links']>> | string>()
  // Editing another note can change the incoming links without changing this note's revision.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void links(id, signal)
      .then((refs) => {
        if (!signal.aborted) setFound(refs)
      })
      .catch((error) => {
        if (!signal.aborted) setFound(errorMessage(error))
      })
    return () => controller.abort()
  }, [id, entries, links])
  if (!found) return <p role="status">Loading backlinks…</p>
  if (typeof found === 'string') return <p role="alert">{found}</p>
  const { hits, partial } = found
  return (
    <>
      {partial && <p role="status">Only cached notes were searched.</p>}
      {!hits.length && (
        <div className="review-empty">
          <Link2 size={23} />
          <strong>No incoming links</strong>
        </div>
      )}
      {hits.map((h) => (
        <button key={h.id + ':' + h.from} onClick={() => open(h.id, h.from)}>
          {withoutEnding(h.path)}
          <small>{snippet(h.excerpt)}</small>
        </button>
      ))}
    </>
  )
}

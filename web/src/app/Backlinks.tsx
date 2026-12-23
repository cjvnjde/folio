import { useEffect, useState } from 'react'
import { Link2 } from 'lucide-react'
import type { Hit } from '../api'
import { snippet } from '../markdown/plain'
import type { Vault } from '../sync/types'
import { PanelHeader } from '../ui/PanelHeader'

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
  const [hits, setHits] = useState<Hit[] | string>()
  // Editing another note can change the incoming links without changing this note's revision.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void links(id, signal)
      .then((refs) => {
        if (!signal.aborted) setHits(refs.inbound)
      })
      .catch((error) => {
        if (!signal.aborted) setHits(error.message || 'Couldn’t load backlinks.')
      })
    return () => controller.abort()
  }, [id, entries, links])
  if (!hits) return <p>Loading backlinks…</p>
  if (typeof hits === 'string') return <p role="alert">{hits}</p>
  if (!hits.length)
    return (
      <div className="review-empty">
        <Link2 size={23} />
        <strong>No incoming links</strong>
      </div>
    )
  return hits.map((h) => (
    <button key={h.id + ':' + h.from} onClick={() => open(h.id, h.from)}>
      {h.path.replace(/\.md$/i, '')}
      <small>{snippet(h.excerpt)}</small>
    </button>
  ))
}

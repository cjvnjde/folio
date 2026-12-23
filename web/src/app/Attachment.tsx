import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Entry } from '../api'
import { previewAsset } from '../editor/render'
import { errorMessage } from '../lib/errors'
import { saveFile } from '../lib/saveFile'
import type { Vault } from '../sync/types'
import { basename } from '../vault/paths'

/** An open file that is not a note. */
export function Attachment({ entry, vault }: { entry: Entry; vault: Vault }) {
  const host = useRef<HTMLDivElement>(null)
  // Other changes to the entry are not visible in the preview.
  const preview = useEffectEvent(() => previewAsset(host.current!, entry, vault.assetURL))
  useEffect(() => preview(), [entry.id, entry.path, entry.hash])
  const [error, setError] = useState('')
  async function original() {
    try {
      saveFile(basename(entry.path), await vault.assetURL(entry.id))
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  return (
    <div className="asset-view">
      <div ref={host} />
      <p>
        {entry.path} · {(entry.size / 1024).toFixed(1)} KB
      </p>
      <button onClick={original}>Download original</button>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

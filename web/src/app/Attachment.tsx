import { useEffect, useEffectEvent, useRef } from 'react'
import type { Entry } from '../api'
import { previewAsset } from '../editor/asset'
import type { Vault } from '../sync/types'
import type { VoiceNotes } from '../voice/voiceNotes'

/** An open file that is not a note. Its preview also says its name and downloads it. */
export function Attachment({ entry, vault, voice }: { entry: Entry; vault: Vault; voice: VoiceNotes }) {
  const host = useRef<HTMLDivElement>(null)
  // Other changes to the entry are not visible in the preview.
  const preview = useEffectEvent(() => previewAsset(host.current!, entry, vault.assetURL, voice))
  useEffect(() => preview(), [entry.id, entry.path, entry.hash])
  return (
    <div className="asset-view">
      <div ref={host} />
    </div>
  )
}

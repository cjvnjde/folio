import { useEffect, useEffectEvent, useRef, type ComponentProps } from 'react'
import type { Entry } from '../api'
import { previewAsset } from '../editor/media/asset'
import type { Vault } from '../sync/types'
import { textLook } from '../vault/fileTypes'
import type { VoiceNotes } from '../voice/voiceNotes'
import { TextPage } from './TextPage'

interface Props {
  entry: Entry
  vault: Vault
  voice: VoiceNotes
}

function Preview({ entry, vault, voice }: Props) {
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

/** An open file that is not a note. Its page also says its name and downloads it. */
export function Attachment({ voice, ...page }: Props & ComponentProps<typeof TextPage>) {
  const { entry, vault } = page
  if (textLook(entry)) return <TextPage key={entry.id} {...page} />
  return <Preview entry={entry} vault={vault} voice={voice} />
}

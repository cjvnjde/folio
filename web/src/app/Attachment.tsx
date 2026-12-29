import { useEffect, useEffectEvent, useRef, type ComponentProps } from 'react'
import type { Entry } from '../api'
import { fullKind } from '../editor/full/openFile'
import { fileTitle, previewAsset } from '../editor/media/asset'
import type { Vault } from '../sync/types'
import { useContent } from '../sync/useContent'
import type { VoiceNotes } from '../voice/voiceNotes'
import { FilePage } from './FilePage'

interface Props {
  entry: Entry
  vault: Vault
  voice: VoiceNotes
}

/** Says its name and downloads it too. */
function Preview({ entry, vault, voice }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const content = useContent(entry)
  const preview = useEffectEvent(() => previewAsset(host.current!, entry, vault.assetURL, voice))
  useEffect(() => preview(), [content, entry.path])
  // The size of a new file is known once the server has it.
  useEffect(() => {
    host.current!.querySelector('.fr-filename')?.replaceWith(fileTitle(entry))
  }, [entry])
  return (
    <div className="asset-view">
      <div ref={host} />
    </div>
  )
}

/** An open file that is not a note, such as a picture. */
export function Attachment({ voice, ...page }: Props & ComponentProps<typeof FilePage>) {
  const { entry, vault } = page
  const kind = fullKind(entry)
  // With another kind of name it opens again.
  if (kind) return <FilePage key={`${entry.id} ${kind}`} {...page} />
  return <Preview entry={entry} vault={vault} voice={voice} />
}

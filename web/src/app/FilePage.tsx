import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import type { Entry } from '../api'
import { openFilePage } from '../editor/full/openFile'
import type { FilePlace, FileProps, FullView } from '../editor/parts/fullView'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { useStableCallback } from '../ui/useStableCallback'
import { useAttachments } from './useAttachments'

/** The page of a file that opens at full size. It is as over a note, with its tools in the header. */
export function FilePage({
  entry,
  vault,
  assets,
  dark,
  vimMode,
  onSave,
  onLink,
  toChat,
  place,
}: {
  entry: Entry
  vault: Vault
  dark: boolean
  vimMode: boolean
  /** The setting for the folder of attachments. */
  assets: string
  onSave: () => void
  onLink: FileProps['onLink']
  /** Takes a part of it to the chat beside it, if there is one. */
  toChat?: FileProps['onFilePassage']
  /** Where to go in it. */
  place?: FilePlace
}) {
  const host = useRef<HTMLDivElement>(null)
  const page = useRef<FullView>(null)
  const { entries, assetURL, openAsset, editAsset } = vault
  const onUpload = useStableCallback(useAttachments(entry, vault, assets).upload)
  const follow = useStableCallback(onLink)
  const props = useMemo<FileProps>(
    () => ({
      ...{ entries, assetURL, openAsset, editAsset, dark, vimMode, onSave, onError: notify },
      ...{ onUpload, onLink: follow },
      comments: !!toChat,
      onFilePassage: toChat,
    }),
    [entries, assetURL, openAsset, editAsset, dark, vimMode, onSave, onUpload, follow, toChat],
  )
  const now = useRef(props)
  // Before the page opens, which asks for them.
  useEffect(() => {
    now.current = props
    page.current?.changed()
  }, [props])
  const open = useEffectEvent(() => openFilePage(host.current!, entry, () => now.current))
  useEffect(() => {
    const opened = open()
    page.current = opened
    return () => opened.gone()
  }, [])
  useEffect(() => {
    if (place) page.current!.show(place)
  }, [place])
  return <div ref={host} />
}

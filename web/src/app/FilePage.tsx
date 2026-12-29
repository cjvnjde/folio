import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import type { Entry } from '../api'
import { openFilePage } from '../editor/full/openFile'
import type { FilePlace, FileProps, FullView } from '../editor/parts/fullView'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'

/** The page of a file that opens at full size. It is as over a note, with its tools in the header. */
export function FilePage({
  entry,
  vault: { entries, assetURL, openAsset, editAsset },
  dark,
  vimMode,
  onSave,
  toChat,
  place,
}: {
  entry: Entry
  vault: Vault
  dark: boolean
  vimMode: boolean
  onSave: () => void
  /** Takes a part of it to the chat beside it, if there is one. */
  toChat?: FileProps['onFilePassage']
  /** Where to go in it. */
  place?: FilePlace
}) {
  const host = useRef<HTMLDivElement>(null)
  const page = useRef<FullView>(null)
  const props = useMemo<FileProps>(
    () => ({
      ...{ entries, assetURL, openAsset, editAsset, dark, vimMode, onSave, onError: notify },
      comments: !!toChat,
      onFilePassage: toChat,
    }),
    [entries, assetURL, openAsset, editAsset, dark, vimMode, onSave, toChat],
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

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MessageCircle, Paperclip, X } from 'lucide-react'
import type { Entry, Passage } from '../api'
import type { ChatLink } from '../chats/links'
import { detailPicture } from '../editor/media/detailPicture'
import { partKey } from '../markdown/passages'
import type { Vault } from '../sync/types'
import { basename } from '../vault/paths'
import { partName, standFor } from './parts'
import { partWords } from './partWords'
import { hasThumbnail, Thumbnail } from './Thumbnail'
import '../editor/parts/partMarks.css'

/** The number of a part, as it stands beside it everywhere. */
export const PartNumber = ({ id }: { id: number }) => <span className="part-number">{id}</span>

/** A picture of a part that is one, or a detail of one or of a page. */
export function PartPicture({ part, file, vault }: { part: Passage; file: Entry; vault: Vault }) {
  const { page, frame } = part
  const { assetURL } = vault
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!frame) return
    let active = true
    detailPicture(file, { page, frame }, assetURL).then(
      (src) => active && setSrc(src),
      () => active && setSrc(undefined),
    )
    return () => {
      active = false
    }
  }, [file, page, frame, assetURL])
  if (!frame) return <Thumbnail file={file} vault={vault} />
  return src ? <img className="ai-thumbnail" src={src} alt="" /> : <span className="ai-thumbnail" />
}

/** The file of a part that has a picture for a preview. */
export const pictured = ({ file, frame }: Passage, entries: Entry[]) =>
  entries.find((entry) => entry.id === file && !entry.deleted && (!!frame || hasThumbnail(entry)))

function PartPreview({ part, vault }: { part: Passage; vault: Vault }) {
  const { entries } = vault
  const file = useMemo(() => pictured(part, entries), [part, entries])
  if (file && !part.quote) return <PartPicture {...{ part, file, vault }} />
  const name = entries.find(({ id }) => id === part.file)?.path
  return <span>{partWords(part) || (name ? basename(name) : 'A file that is gone')}</span>
}

/** Fades the ends of a row that goes on there. The wheel moves it as well. */
function useSideways(count: number) {
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = row.current!
    const measure = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element
      element.classList.toggle('has-before', scrollLeft > 1)
      element.classList.toggle('has-after', scrollWidth - clientWidth - scrollLeft > 1)
    }
    const turn = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      const before = element.scrollLeft
      element.scrollLeft += event.deltaY
      if (element.scrollLeft !== before) event.preventDefault()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    for (const child of element.children) observer.observe(child)
    element.addEventListener('scroll', measure, { passive: true })
    element.addEventListener('wheel', turn, { passive: false })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', measure)
      element.removeEventListener('wheel', turn)
    }
  }, [count])
  return row
}

interface Props {
  parts?: Passage[]
  files: Entry[]
  chats?: ChatLink[]
  vault: Vault
  /** Shows a picture large. Without it, a file is not pressed. */
  enlarge?: (image: HTMLImageElement) => void
  /** Takes something out of an unsent message. */
  remove?: {
    part?: (part: Passage) => void
    file: (file: Entry) => void
    chat?: (address: string) => void
    disabled: boolean
  }
}

/** What goes along with a message, on one line above it: the parts it points at, files and other chats. */
export function Attached({ parts = [], files, chats: named = [], vault, enlarge, remove }: Props) {
  const chats = [...new Map(named.map((chat) => [chat.address, chat])).values()]
  const count = parts.length + files.length + chats.length
  const row = useSideways(count)
  const before = useRef(count)
  // What was added is at the end.
  useLayoutEffect(() => {
    if (remove && count > before.current) row.current!.scrollLeft = row.current!.scrollWidth
    before.current = count
  }, [row, remove, count])
  const takeOut = (name: string, act: () => void) => (
    <button
      type="button"
      className="ai-attached-remove"
      aria-label={`Remove ${name}`}
      title="Remove"
      disabled={remove!.disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={act}
    >
      <X size={13} />
    </button>
  )
  return (
    <div className="ai-attached" role="group" aria-label="Attached" ref={row}>
      {parts.map((part) => (
        <div
          key={partKey(part)}
          className="ai-attachment"
          ref={(element) => {
            if (element) standFor(element, part)
          }}
        >
          <button type="button" className="ai-attached-show" aria-label={`Show ${partName(part).slice(1)}`}>
            <PartNumber id={part.id} />
            <PartPreview {...{ part, vault }} />
          </button>
          {remove?.part && takeOut(partName(part).slice(1), () => remove.part!(part))}
        </div>
      ))}
      {files.map((file) => {
        const face = hasThumbnail(file) ? (
          <Thumbnail {...{ file, vault }} />
        ) : (
          <>
            <Paperclip size={14} />
            <span>{basename(file.path)}</span>
          </>
        )
        return (
          <div key={file.id} className="ai-attachment" title={file.path}>
            {enlarge && hasThumbnail(file) ? (
              <button
                type="button"
                className="ai-attached-show"
                aria-label="Show large"
                onClick={(event) => enlarge(event.currentTarget.querySelector('img')!)}
              >
                {face}
              </button>
            ) : (
              <span className="ai-attached-show">{face}</span>
            )}
            {remove && takeOut(file.path, () => remove.file(file))}
          </div>
        )
      })}
      {chats.map(({ address, title }) => (
        <div key={address} className="ai-attachment">
          <a className="ai-attached-show" href={address}>
            <MessageCircle size={14} />
            <span>{title}</span>
          </a>
          {remove?.chat && takeOut(title, () => remove.chat!(address))}
        </div>
      ))}
    </div>
  )
}

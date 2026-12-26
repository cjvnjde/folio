import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import { excerpt } from '../../markdown/plain'
import type { ShownGroup, ViewParts } from './DynamicView'
import { firstPicture } from './firstPicture'
import { svgImage } from '../parts/svgImage'
import { CardTitle, CardValues, opensNote } from './ViewCard'
import { Sections } from './ViewGroups'
import { glideId, type ViewRow } from './views'

/** The rows as cards, each with the first picture of its note. */
export function ViewCards({ groups, ...view }: ViewParts & { groups: ShownGroup[] }) {
  const { settings, props } = view
  return (
    <Sections groups={groups} view={view}>
      {({ value, rows }) => (
        <ul className="view-cards">
          {rows.map((row) => (
            <li
              key={row.key}
              className="view-card"
              data-glide={glideId(row, settings.group, value)}
              onClick={opensNote(row, props)}
            >
              {!settings.tasks && <Cover row={row} props={props} />}
              <CardTitle row={row} {...view} />
              <CardValues row={row} {...view} seen={[settings.group]} />
            </li>
          ))}
        </ul>
      )}
    </Sections>
  )
}

interface Shown {
  src?: string
  text?: string
}

/** The first picture of a note, or how its text begins. It loads when it comes near the screen. */
function Cover({ row: { entry, data }, props }: { row: ViewRow } & Pick<ViewParts, 'props'>) {
  const host = useRef<HTMLSpanElement>(null)
  const { wait } = props
  const [near, setNear] = useState(!!wait)
  const [shown, setShown] = useState<Shown>()
  useEffect(() => {
    if (near) return
    const observer = new IntersectionObserver(
      (records) => setNear(records.some((one) => one.isIntersecting)),
      {
        // The note clips what is in it, so the margin has to be around that.
        root: host.current!.closest('.cm-scroller'),
        rootMargin: '600px 0px',
      },
    )
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [near])

  const load = useEffectEvent(async (signal: AbortSignal) => {
    const { text } = await props.read(entry.id)
    const words = { text: beginning(text, data.get('note')!) }
    const picture = firstPicture(text, entry.path, props.entries)
    const src = await addressOf(picture, props, signal).catch(() => undefined)
    if (!signal.aborted) setShown({ ...words, src })
  })
  // What it showed stays until something else is there.
  useEffect(() => {
    if (!near) return
    const controller = new AbortController()
    const loaded = load(controller.signal).catch(() => {})
    wait?.(loaded)
    return () => controller.abort()
  }, [near, entry.id, entry.hash, entry.path, wait])
  return (
    <span ref={host} className="view-cover">
      {shown?.src ? (
        <img
          key={shown.src}
          src={shown.src}
          alt=""
          draggable={false}
          decoding="async"
          referrerPolicy="no-referrer"
          // An icon doesn't fill the whole area.
          onLoad={({ currentTarget: image }) => {
            image.classList.toggle('is-small', image.naturalWidth < image.clientWidth)
          }}
          onError={() => setShown({ text: shown.text })}
        />
      ) : (
        shown && (shown.text ? <span>{shown.text}</span> : <FileText />)
      )}
    </span>
  )
}

// Code that a note shows as a view, a diagram or a widget. Nobody wants to read it on a card.
const drawn = /^(`{3,}|~{3,})[ \t]*(?:folio-view|folio-chart|mermaid|html-embed)\b[^]*?^\1[`~]*[ \t]*$/gim

/** The first words of a note, without a heading that only repeats its name. */
function beginning(text: string, name: string) {
  const words = excerpt(text.replace(drawn, ''))
  if (words === 'Empty note') return ''
  const [first, ...others] = words.split('\n')
  return first === name ? others.join('\n') : words
}

const largest = 32 * 1024 ** 2

async function addressOf(
  picture: ReturnType<typeof firstPicture>,
  { assetURL }: ViewParts['props'],
  signal: AbortSignal,
) {
  if (!picture?.entry) return picture?.address
  const { id, path, size } = picture.entry
  if (!assetURL || size > largest) return
  const url = await assetURL(id)
  signal.throwIfAborted()
  if (!/\.svg$/i.test(path)) return url
  const response = await fetch(url, { signal })
  return response.ok ? svgImage(await response.text(), signal) : undefined
}

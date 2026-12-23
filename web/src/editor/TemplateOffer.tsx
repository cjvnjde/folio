import { useEffect, useMemo, useRef, useState } from 'react'
import { label } from '../navigation/files'
import { fillTemplate, readTemplate, templates } from '../templates'
import { pageTitle } from '../title'
import type { Entry } from '../api'
import type { EditorProps } from './types'
import { renderVersion } from './render'

const few = 12

// Draws the text a template would add, without its properties.
export function previewTemplate(host: HTMLElement, entry: Entry, props: EditorProps) {
  const controller = new AbortController()
  const { doc, read } = props
  readTemplate(entry, doc.path, read).then(
    (text) => {
      if (controller.signal.aborted) return
      const { body } = fillTemplate(text, { title: pageTitle(props.pageTitle()) })
      const stop = renderVersion(host, { ...props, doc: { ...doc, text: body } })
      controller.signal.addEventListener('abort', stop)
    },
    // Choosing it tells what is wrong.
    () => {},
  )
  return () => controller.abort()
}

function Preview({ entry, props }: { entry: Entry; props: EditorProps }) {
  const host = useRef<HTMLDivElement>(null)
  const { dark } = props
  useEffect(() => previewTemplate(host.current!, entry, props), [entry, dark])
  return <div className="folio-template-preview fr-widget" ref={host} aria-hidden="true" inert />
}

// Below the first line of an empty page, until something is written there.
export function TemplateOffer({ props, pick }: { props: EditorProps; pick: (entry: Entry) => void }) {
  const { entries, read } = props
  const list = useMemo(() => templates(entries), [entries])
  const [shown, show] = useState<Entry>()
  const [all, setAll] = useState(false)
  // Previews and the chosen one appear at once.
  useEffect(() => {
    for (const entry of list.slice(0, few)) read(entry.id).catch(() => {})
  }, [list, read])
  if (!list.length) return null
  // Two more take no more room than the button for them.
  const visible = all || list.length <= few + 1 ? list : list.slice(0, few)
  return (
    <div className="folio-templates" onPointerLeave={() => show(undefined)} onBlur={() => show(undefined)}>
      <p>Or start from a template</p>
      <div>
        {visible.map((entry) => (
          <button
            key={entry.id}
            type="button"
            onPointerEnter={(event) => event.pointerType !== 'touch' && show(entry)}
            onFocus={(event) => event.currentTarget.matches(':focus-visible') && show(entry)}
            onClick={() => pick(entry)}
          >
            {label(entry)}
          </button>
        ))}
        {visible.length < list.length && (
          <button type="button" onClick={() => setAll(true)}>
            {list.length - visible.length} more…
          </button>
        )}
      </div>
      {shown && <Preview key={shown.id} entry={shown} props={props} />}
    </div>
  )
}

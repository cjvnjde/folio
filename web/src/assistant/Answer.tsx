import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { Source } from '../api'
import { connectFiles, renderAnswer } from './messageMarkdown'
import { useSourceCard } from './SourceCard'
import { connectSources } from './sources'
import type { AssistantProps, Subject } from './types'

/** The note or chat that a message belongs to, and the app around it. */
export interface Setting {
  doc: Subject
  options: AssistantProps
}

/** Finished Markdown of the assistant. */
export function Answer({ text, sources, doc, options }: Setting & { text: string; sources?: Source[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const { entries, assetURL } = options.vault
  // The handlers can be new with every render. Only new text may rebuild the
  // answer, or its embedded pages would start again.
  const tag = useEffectEvent((name: string) => options.onTag(name))
  const fail = useEffectEvent((message: string) => options.onError(message))
  useLayoutEffect(() => {
    ref.current!.replaceChildren(renderAnswer(text, { onTag: (name) => tag(name), onError: (e) => fail(e) }))
  }, [text])
  useLayoutEffect(
    () => connectFiles(ref.current!, doc.path, entries, assetURL),
    [text, doc.path, entries, assetURL],
  )
  useLayoutEffect(() => connectSources(ref.current!, sources), [text, sources])
  const { card, events } = useSourceCard(ref, sources)
  return (
    <>
      <div className="ai-markdown" ref={ref} dir="auto" {...events} />
      {card}
    </>
  )
}

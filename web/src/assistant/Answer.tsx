import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { Passage, Source } from '../api'
import { DrawnAnswer } from './drawAnswer'
import { connectFiles } from './messageMarkdown'
import { useSourceCard } from './SourceCard'
import { connectSources } from './sources'
import type { AssistantProps, Subject } from './types'

/** The note or chat that a message belongs to, and the app around it. */
export interface Setting {
  doc: Subject
  options: AssistantProps
  /** What the messages so far point at. An answer can name it. */
  parts?: Passage[]
}

/** Markdown of the assistant, with all that a note can show. While it is `growing`, more comes. */
export function Answer({
  text,
  sources,
  growing,
  doc,
  options,
  parts = [],
}: Setting & { text: string; sources?: Source[]; growing?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const drawn = useRef<DrawnAnswer>(null)
  const { dark, vault } = options
  const { entries, read, assetURL } = vault
  // The handlers can be new with every render, which changes nothing in the answer.
  const follow = useEffectEvent((...to: Parameters<AssistantProps['onLink']>) => options.onLink(...to))
  const tag = useEffectEvent((name: string) => options.onTag(name))
  const fail = useEffectEvent((message: string) => options.onError(message))
  const known = useEffectEvent(() => parts)
  useLayoutEffect(() => {
    const answer = (drawn.current = DrawnAnswer.in(ref.current!))
    return () => (growing ? answer.leave() : answer.stop())
  }, [growing])
  useLayoutEffect(
    () =>
      drawn.current!.follow({
        doc,
        dark,
        entries,
        read,
        assetURL,
        onLink: (...to) => follow(...to),
        onTag: (name) => tag(name),
        onError: (message) => fail(message),
        parts: () => known(),
      }),
    [growing, doc, dark, entries, read, assetURL],
  )
  // Only new text may change what is there, or its embedded pages would start again.
  useLayoutEffect(() => drawn.current!.show(text, growing), [text, growing])
  useLayoutEffect(() => connectFiles(ref.current!, doc.path, entries), [text, doc.path, entries])
  useLayoutEffect(() => connectSources(ref.current!, sources), [text, sources])
  const { card, events } = useSourceCard(ref, sources)
  return (
    <>
      <div className="ai-markdown" ref={ref} dir="auto" {...events} />
      {card}
    </>
  )
}

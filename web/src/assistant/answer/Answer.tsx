import { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react'
import type { Passage, Source } from '../../api'
import { mentions, type ContextFiles } from '../message/context'
import { DrawnAnswer } from './drawAnswer'
import { connectFiles } from '../message/messageMarkdown'
import { sourcePath } from '../state/ownChat'
import { useSourceCard } from './SourceCard'
import { connectSources } from '../message/sources'
import type { AssistantProps, Subject } from '../state/types'

/** The note or chat that a message belongs to, and the app around it. */
export interface Setting {
  doc: Subject
  options: AssistantProps
  /** What the messages so far point at. An answer can name it. */
  parts?: Passage[]
  /** The files and MCP servers that it can name. */
  named?: ContextFiles
}

/** What a text names, to tell whether it still names the same after a change of the files. */
function namesOf(text: string, named: ContextFiles) {
  const { ranges, servers } = mentions(text, named, true)
  return [
    ...ranges.map(({ entry }) => `${entry.id} ${entry.path}`),
    ...servers.map(({ server }) => server.name),
  ].join('\n')
}

/** Markdown of the assistant, with all that a note can show. While it is `growing`, more comes. */
export function Answer({
  text,
  sources,
  growing,
  doc,
  options,
  parts = [],
  named,
}: Setting & { text: string; sources?: Source[]; growing?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const drawn = useRef<DrawnAnswer>(null)
  const { dark, vault } = options
  const { entries, read, assetURL } = vault
  const base = sourcePath(doc)
  const resolved = useMemo(() => (base === doc.path ? doc : { ...doc, path: base }), [doc, base])
  // The handlers can be new with every render, which changes nothing in the answer.
  const follow = useEffectEvent((...to: Parameters<AssistantProps['onLink']>) => options.onLink(...to))
  const tag = useEffectEvent((name: string) => options.onTag(name))
  const fail = useEffectEvent((message: string) => options.onError(message))
  const known = useEffectEvent(() => parts)
  const index = useEffectEvent(() => named)
  const names = useMemo(() => named && namesOf(text, named), [text, named])
  useLayoutEffect(() => {
    const answer = (drawn.current = DrawnAnswer.in(ref.current!))
    return () => (growing ? answer.leave() : answer.stop())
  }, [growing])
  useLayoutEffect(
    () =>
      drawn.current!.follow({
        doc: resolved,
        dark,
        entries,
        read,
        assetURL,
        onLink: (...to) => follow(...to),
        onTag: (name) => tag(name),
        onError: (message) => fail(message),
        parts: () => known(),
        named: () => index(),
      }),
    [growing, resolved, dark, entries, read, assetURL],
  )
  // Only another text or other names in it may change what is there, so that text in it stays
  // selected while files change.
  useLayoutEffect(() => drawn.current!.show(text, growing), [text, growing, names])
  useLayoutEffect(() => connectFiles(ref.current!, base, entries), [text, growing, names, base, entries])
  useLayoutEffect(() => connectSources(ref.current!, sources), [text, growing, names, sources])
  const { card, events } = useSourceCard(ref, sources)
  return (
    <>
      <div className="ai-markdown" ref={ref} dir="auto" {...events} />
      {card}
    </>
  )
}

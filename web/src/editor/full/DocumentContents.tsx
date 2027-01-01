import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import { List } from 'lucide-react'
import type { DocumentView } from '../../api'
import { MenuChoice, MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { Slide } from './documentParts'
import type { DocumentPictures } from './documentPictures'
import { keysOfParts, nameOf } from './documentPlace'

// The headings of a Word file, the slides or the chapters, to go to one of them.

interface Contents {
  view: DocumentView
  /** The part that shows, from 0. */
  at: number
  turnTo: (part: number) => void
}

/** They are in a menu where they have no room beside the text, which gets the focus back. */
export function ContentsMenu({
  view: { format, parts },
  at,
  turnTo,
  text,
}: Contents & { text: RefObject<HTMLElement | null> }) {
  const listed = parts.flatMap((part, at) => (format === 'docx' && !part.level ? [] : [{ part, at }]))
  if (listed.length < 2) return null
  return (
    <MenuRoot>
      <Menu.Trigger title="Contents" aria-label="Contents">
        <List />
      </Menu.Trigger>
      <MenuPopup label="Contents" className="doc-contents" align="end" finalFocus={text}>
        <Menu.RadioGroup value={at} onValueChange={(at: number) => turnTo(at)}>
          {listed.map(({ part, at }) => (
            <MenuChoice key={at} value={at} style={{ paddingInlineStart: 9 + ((part.level ?? 1) - 1) * 14 }}>
              <span>{nameOf(format, part, at)}</span>
            </MenuChoice>
          ))}
        </Menu.RadioGroup>
      </MenuPopup>
    </MenuRoot>
  )
}

/** A column of them beside the text. Slides have a small picture each. */
export function ContentsSide({ view, at, turnTo, pictures }: Contents & { pictures: DocumentPictures }) {
  const { format, parts } = view
  const keys = keysOfParts(view)
  const side = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    side.current!.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <nav className="doc-side" ref={side} aria-label="Contents">
      {parts.map((part, index) =>
        format === 'pptx' ? (
          <button
            key={keys[index]}
            type="button"
            className={'doc-thumb' + (part.hidden ? ' is-hidden' : '')}
            aria-current={index === at}
            aria-label={`Slide ${index + 1}${part.name ? `: ${part.name}` : ''}`}
            onClick={() => turnTo(index)}
          >
            <span inert>
              <Slide part={part} small pictures={pictures} />
            </span>
          </button>
        ) : (
          <button key={keys[index]} type="button" aria-current={index === at} onClick={() => turnTo(index)}>
            <small>{index + 1}</small>
            <span>{nameOf(format, part, index)}</span>
          </button>
        ),
      )}
    </nav>
  )
}

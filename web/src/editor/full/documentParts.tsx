import { useLayoutEffect, useMemo, useRef } from 'react'
import type { DocumentPart, DocumentPicture } from '../../api'
import { picture } from '../media/picture'
import { place } from '../render/markup'
import { reading } from '../render/renderPart'
import type { DocumentPictures } from './documentPictures'

// What an Office file or an e-book has, drawn like a note.

interface Drawing {
  pictures: DocumentPictures
  /** It is only a small picture of the part, so nothing in it can be pressed. */
  small?: boolean
}

const nothing = () => {}

function drawPicture(
  host: HTMLElement,
  { name, alt = '', width, height }: DocumentPicture,
  { pictures, small }: Drawing,
  signal: AbortSignal,
) {
  const options = { alt, width, size: [width, height] as [number, number], key: '' }
  const draw = (url: string | Promise<string>) => {
    if (!small) return picture(host, url, options, signal)
    const image = new Image(width, height)
    image.alt = ''
    host.replaceChildren(image)
    if (typeof url === 'string') image.src = url
    else url.then((url) => signal.aborted || (image.src = url), nothing)
  }
  pictures.show(host, name, draw, signal)
}

const nowhere = () => Promise.reject(new Error('This file has no other files.'))

/** Draws the HTML of a part. Nothing in it leads into the vault. */
function draw(host: HTMLElement, html: string, drawing: Drawing, signal: AbortSignal) {
  const props = {
    doc: { id: '', path: '', text: '' },
    dark: false,
    entries: [],
    onLink: nothing,
    onTag: nothing,
    read: nowhere,
    assetURL: nowhere,
  }
  try {
    const context = { ...reading(props, signal), code: undefined, whole: true }
    for (const { element, node } of place(host, html, context, false)) {
      const [width, height] = ['width', 'height'].map((side) => Number(node.getAttribute(side)) || 1)
      const name = node.getAttribute('src') ?? ''
      drawPicture(element, { name, alt: node.getAttribute('alt') ?? '', width, height }, drawing, signal)
    }
  } catch {
    // Its elements are too deep in others. The words are there all the same.
    const template = document.createElement('template')
    template.innerHTML = html
    host.textContent = template.content.textContent
  }
}

export function PartText({
  html = '',
  className,
  pictures,
  small,
}: { html?: string; className?: string } & Drawing) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const ended = new AbortController()
    draw(host.current!, html, { pictures, small }, ended.signal)
    return () => ended.abort()
  }, [html, pictures, small])
  return <div className={className} ref={host} />
}

function SlidePicture({
  picture: { name, alt, width, height },
  pictures,
  small,
}: { picture: DocumentPicture } & Drawing) {
  const host = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const ended = new AbortController()
    drawPicture(host.current!, { name, alt, width, height }, { pictures, small }, ended.signal)
    return () => ended.abort()
  }, [name, alt, width, height, pictures, small])
  // Not larger than on the slide, of which most are 1280 pixels wide.
  return <span className="fr-embed" ref={host} style={{ maxWidth: `${(width / 1280) * 100}cqw` }} />
}

/** How much text a slide has, in lines. */
function linesIn(html: string) {
  const blocks = html.match(/<(?:p|li|tr|h\d)\b/g)?.length ?? 0
  return blocks + html.replace(/<[^>]*>/g, '').length / 60
}

/** A slide in the look of Folio: its title, its text and its pictures. */
export function Slide({ part, ...drawing }: { part: DocumentPart } & Drawing) {
  const { name, html = '', pictures = [] } = part
  const lines = useMemo(() => linesIn(html), [html])
  const names = ['doc-slide']
  if (lines > 13) names.push('is-full')
  else if (lines > 8) names.push('is-dense')
  const [first] = pictures
  if (first && !html) names.push('is-picture')
  else if (first && pictures.length === 1 && first.width > first.height * 1.6) names.push('is-wide')
  return (
    <div className={names.join(' ')}>
      <div className="doc-slide-text">
        {name && <h2>{name}</h2>}
        {html && <PartText html={html} {...drawing} />}
      </div>
      {first && (
        <div className={'doc-slide-pictures' + (drawing.small ? '' : ' fr-widget')}>
          {pictures.map((picture, index) => (
            <SlidePicture key={index} picture={picture} {...drawing} />
          ))}
        </div>
      )}
    </div>
  )
}

/** A slide with the notes of the speaker below it. */
export function SlideSheet({
  part,
  number,
  pictures,
}: {
  part: DocumentPart
  /** From 1. */
  number: number
  pictures: DocumentPictures
}) {
  const { hidden, notes } = part
  return (
    <section
      className="doc-sheet"
      data-part-at={number - 1}
      aria-label={`Slide ${number}${hidden ? ', hidden' : ''}`}
    >
      <Slide part={part} pictures={pictures} />
      {hidden && (
        <p className="doc-more" data-beside>
          Hidden when the slides are shown
        </p>
      )}
      {notes && <PartText className="doc-notes fr-widget" html={notes} pictures={pictures} />}
    </section>
  )
}

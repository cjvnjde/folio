import type { EditorView } from '@codemirror/view'

/** An empty layer over a note, for what only looks like a part of its text. */
export function ghostOf({ contentDOM, scrollDOM }: EditorView) {
  const ghost = contentDOM.cloneNode() as HTMLElement
  for (const { name } of [...ghost.attributes])
    if (name !== 'class' && name !== 'style') ghost.removeAttribute(name)
  ghost.classList.add('folio-ghost')
  ghost.inert = true
  ghost.ariaHidden = 'true'
  const { left, width } = contentDOM.getBoundingClientRect()
  ghost.style.width = width + 'px'
  ghost.style.left = left - scrollDOM.getBoundingClientRect().left + scrollDOM.scrollLeft + 'px'
  return ghost
}

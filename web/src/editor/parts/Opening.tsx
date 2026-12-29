import type { EditorView } from '@codemirror/view'
import { FullTools } from './FullTools'
import { Cover, type FullView } from './fullView'
import { render, unmount } from './reactWidget'

/** In place of a file: what is wrong with it, or that it is on its way, once that takes a while. */
export const Opening = ({ problem }: { problem?: string }) => (
  <div className={problem ? 'loading' : 'loading is-late'} role="status">
    {problem || 'Opening…'}
  </div>
)

/** Says that the file is opening until something else is drawn there, or what is wrong with it. */
export function drawOpening(page: FullView, problem?: string) {
  render(
    page.element,
    <>
      <Opening problem={problem} />
      <FullTools label="File tools" page={page} />
    </>,
  )
}

function begin(page: FullView, look: string) {
  const { element, signal } = page
  element.classList.add(look)
  signal.addEventListener('abort', () => unmount(element))
  drawOpening(page)
  if (page.takesFocus) page.focus()
}

/** Covers the note at once, before the file is there. */
export function coverNote(note: EditorView, id: string, label: string, look: string) {
  const page = new Cover(note, id, label)
  begin(page, look)
  return page
}

/** Gives a file the page that `host` is on, before the file is there. */
export function openPage(page: FullView, host: HTMLElement, look: string) {
  // As far below the header as over a note.
  const header = parseFloat(getComputedStyle(host).getPropertyValue('--bar-space')) || 0
  page.element.style.setProperty('--bar', header + 10 + 'px')
  page.open((element) => host.append(element))
  begin(page, look)
}

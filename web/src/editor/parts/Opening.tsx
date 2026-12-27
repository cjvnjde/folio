import type { EditorView } from '@codemirror/view'
import { FullTools } from './FullTools'
import { FullView } from './fullView'
import { render, unmount } from './reactWidget'

/** In place of a file: what is wrong with it, or that it is on its way, once that takes a while. */
export const Opening = ({ problem }: { problem?: string }) => (
  <div className={problem ? 'loading' : 'loading is-late'} role="status">
    {problem || 'Opening…'}
  </div>
)

/** Covers the note at once, and says that the file is opening until something else is drawn there. */
export function coverNote(note: EditorView, id: string, label: string, look: string) {
  const page = new FullView(note, id, label)
  const { element } = page
  element.classList.add(look)
  page.signal.addEventListener('abort', () => unmount(element))
  render(
    element,
    <>
      <Opening />
      <div className="is-late">
        <FullTools label="File tools" leave={() => void page.leave()} />
      </div>
    </>,
  )
  page.focus()
  return page
}

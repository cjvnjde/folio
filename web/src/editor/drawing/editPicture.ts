import { ViewPlugin, type EditorView } from '@codemirror/view'
import { errorMessage } from '../../lib/errors'
import { LoadError } from '../../lib/lazyPart'
import { editablePicture, imageTarget } from '../media/imageReference'
import { openView, workspace } from '../text/presentation'
import { setView } from '../text/reveal'
import type { Span } from '../text/textChanges'
import type { PictureEditor } from './pictureEditor'

// A picture of the note opens for drawing and cropping in its place, or over the page (see
// pictureEditor.ts). This opens it, and tells it what happens to the note.

/** The pictures that are being edited, or saved after that. */
class OpenPictures {
  readonly editors = new Set<PictureEditor>()
  opening = false

  update(update: Parameters<PictureEditor['follow']>[0]) {
    for (const editor of this.editors) editor.follow(update)
  }
  // The note closes, but what was drawn still goes into it.
  destroy() {
    for (const editor of this.editors) editor.leaveNote()
  }
}
export const openPictures = ViewPlugin.define(() => new OpenPictures())

// Fabric.js is only needed by those who edit pictures.
async function load() {
  try {
    const [{ PictureEditor }, { openPicture }] = await Promise.all([
      import('./pictureEditor'),
      import('./drawing'),
    ])
    return { PictureEditor, openPicture }
  } catch (error) {
    throw new LoadError(error)
  }
}

/** Opens a picture of the note for editing. The span is all of its Markdown. */
export async function editPicture(view: EditorView, { from, to }: Span) {
  const pictures = view.plugin(openPictures)
  const { doc, entries, assetURL, onError } = view.state.facet(workspace)!.props()
  const quote = view.state.sliceDoc(from, to)
  const target = imageTarget(quote, doc.path, entries, editablePicture)
  if (!target) return onError('Only PNG, JPEG and WebP pictures stored in the vault can be edited.')
  if (!pictures || pictures.opening) return
  pictures.opening = true
  const closed = new AbortController()
  try {
    const { PictureEditor, openPicture } = await load()
    const picture = await openPicture(target.entry, entries, assetURL, closed.signal)
    const editor = new PictureEditor(view, picture, { from, to, quote }, (editor) =>
      pictures.editors.delete(editor),
    )
    await editor.ready
    // Something else can have happened to the note meanwhile.
    if (view.plugin(openPictures) !== pictures || view.state.sliceDoc(from, to) !== quote)
      return editor.destroy()
    pictures.editors.add(editor)
    view.dispatch({ selection: { anchor: to }, effects: setView.of({ from, to }) })
    if (view.state.facet(openView)?.from === from) editor.open()
    else editor.destroy()
  } catch (error) {
    onError(errorMessage(error))
  } finally {
    pictures.opening = false
  }
}

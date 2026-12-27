import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { errorMessage } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import { editablePicture, imageTarget } from '../media/imageReference'
import { follow } from '../parts/resize'
import { openView, workspace } from '../text/presentation'
import { setView } from '../text/reveal'
import type { Span } from '../text/textChanges'
import type { PictureEditor } from './pictureEditor'

// A picture of the note opens for drawing and cropping in its place, or over the page (see
// pictureEditor.ts). This opens it, and tells it what happens to the note.

/** The pictures that are being edited, or saved after that. */
class OpenPictures {
  readonly editors = new Set<PictureEditor>()
  /** The picture whose editor is on its way: where it is, and whether the note was left. */
  coming?: { span?: Span; left: AbortController }

  update(update: ViewUpdate) {
    const { coming } = this
    if (coming?.span) coming.span = follow(coming.span, update.changes)
    for (const editor of this.editors) editor.follow(update)
  }
  // The note closes, but what was drawn still goes into it.
  destroy() {
    this.coming?.left.abort()
    for (const editor of this.editors) editor.leaveNote()
  }
}
export const openPictures = ViewPlugin.define(() => new OpenPictures())

// Fabric.js is only needed by those who edit pictures.
async function load() {
  const [{ PictureEditor }, { openPicture }] = await loadPart(
    Promise.all([import('./pictureEditor'), import('./drawing')]),
  )
  return { PictureEditor, openPicture }
}

/** The picture of the vault that some Markdown of the note shows, if Folio can edit it. */
function editableAt({ state }: EditorView, { from, to }: Span) {
  const { doc, entries } = state.facet(workspace)!.props()
  return imageTarget(state.sliceDoc(from, to), doc.path, entries, editablePicture)?.entry
}

/** Opens a picture of the note for editing. The span is all of its Markdown. */
export async function editPicture(view: EditorView, span: Span) {
  const pictures = view.plugin(openPictures)
  const { entries, assetURL, onError } = view.state.facet(workspace)!.props()
  const entry = editableAt(view, span)
  if (!entry) return onError('Only PNG, JPEG and WebP pictures stored in the vault can be edited.')
  if (!pictures || pictures.coming) return
  const coming: OpenPictures['coming'] = { span, left: new AbortController() }
  pictures.coming = coming
  const { signal } = coming.left
  try {
    const { PictureEditor, openPicture } = await load()
    const picture = await openPicture(entry, entries, assetURL, signal)
    const editor = new PictureEditor(view, picture, entry, (editor) => pictures.editors.delete(editor))
    await editor.ready
    // The note can have been left or changed meanwhile.
    const { span } = coming
    if (signal.aborted || !span || editableAt(view, span)?.id !== entry.id) return editor.destroy()
    pictures.editors.add(editor)
    view.dispatch({ selection: { anchor: span.to }, effects: setView.of(span) })
    if (view.state.facet(openView)?.from === span.from) editor.open(span)
    else editor.destroy()
  } catch (error) {
    if (!signal.aborted) onError(errorMessage(error))
  } finally {
    pictures.coming = undefined
  }
}

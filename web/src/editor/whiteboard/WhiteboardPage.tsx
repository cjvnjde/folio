import { EditorView } from '@codemirror/view'
import { CaptureUpdateAction, Excalidraw, hashElementsVersion } from '@excalidraw/excalidraw'
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { render, unmount } from '../parts/reactWidget'
import type { Scene } from './whiteboardScene'
import { startingStyle } from './whiteboardStyle'
import { WhiteboardTools } from './WhiteboardTools'
import type { View } from './whiteboardView'
import '@excalidraw/excalidraw/index.css'
import '../diagrams/diagram.css'
import './whiteboard.css'

/** A canvas that is open over the page. */
interface Board {
  scene: Scene
  /** What is in view when it opens. */
  view: View
  /** Gives the way to show what another device drew, or what can be undone here. */
  ready: (show: (scene: Scene, undoable?: boolean) => void) => void
  change: (drawn: Pick<Scene, 'elements' | 'files'>) => void
  move: (view: View) => void
  /**
   * Saves the canvas and shows it in the note. It fails when it can't be saved. `gone` says
   * that nothing shows the canvas any more, so nobody can change it until it can be saved.
   */
  close: (gone?: boolean) => Promise<void>
}

const root = document.documentElement
const isDark = () => root.dataset.theme === 'dark'
function onTheme(changed: () => void) {
  const observer = new MutationObserver(changed)
  observer.observe(root, { attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

function WhiteboardPage({
  board,
  element,
  leave,
}: {
  board: Board
  element: HTMLElement
  leave: () => void
}) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const dark = useSyncExternalStore(onTheme, isDark)
  // The canvas only starts with these. After that, Excalidraw has them.
  const [initial] = useState(() => {
    const { scene, view } = board
    const { elements, files } = scene
    return {
      elements,
      files,
      appState: {
        ...startingStyle(),
        // It would be a lasso on phones.
        preferredSelectionTool: { type: 'selection' as const, initialized: true },
        // The page below has the color and the dots.
        viewBackgroundColor: 'transparent',
        zoom: { value: view.zoom as AppState['zoom']['value'] },
        scrollX: element.clientWidth / 2 / view.zoom - view.x,
        scrollY: element.clientHeight / 2 / view.zoom - view.y,
      },
    }
  })
  // Excalidraw also reports changes of the view. The elements come first as they were in the
  // file, and all others are changes.
  const known = useRef<number>(undefined)
  useEffect(() => {
    if (!api) return
    board.ready(({ elements, files }, undoable) => {
      api.addFiles(Object.values(files))
      const { IMMEDIATELY, NEVER } = CaptureUpdateAction
      api.updateScene({ elements, captureUpdate: undoable ? IMMEDIATELY : NEVER })
      if (!undoable) known.current = hashElementsVersion(api.getSceneElementsIncludingDeleted())
    })
  }, [api, board])
  function follow(scrollX: number, scrollY: number, { value: zoom }: AppState['zoom']) {
    element.style.setProperty('--zoom', String(zoom))
    element.style.setProperty('--x', scrollX * zoom + 'px')
    element.style.setProperty('--y', scrollY * zoom + 'px')
    board.move({
      x: element.clientWidth / 2 / zoom - scrollX,
      y: element.clientHeight / 2 / zoom - scrollY,
      zoom,
    })
  }
  return (
    <>
      <Excalidraw
        onExcalidrawAPI={setApi}
        initialData={initial}
        theme={dark ? 'dark' : 'light'}
        ui={false}
        autoFocus
        onChange={(elements, appState, files) => {
          const version = hashElementsVersion(elements)
          if (known.current !== undefined && version !== known.current) board.change({ elements, files })
          known.current = version
          follow(appState.scrollX, appState.scrollY, appState.zoom)
        }}
        onScrollChange={follow}
      />
      {api && <WhiteboardTools api={api} page={element} leave={leave} />}
    </>
  )
}

/** Opens a canvas over the page of the note. */
export function openWhiteboard(view: EditorView, board: Board) {
  const element = document.createElement('div')
  element.className = 'whiteboard-page'
  element.role = 'group'
  element.ariaLabel = 'Canvas'
  const bars = view.state.facet(EditorView.scrollMargins).map((margins) => margins(view)?.top ?? 0)
  element.style.setProperty('--bar', Math.max(0, ...bars) + 'px')
  // Excalidraw takes anything within a CodeMirror editor for a text field, and has no
  // shortcuts there.
  view.dom.after(element)
  // Nothing can be written into the note while nobody sees it.
  view.dom.inert = true
  // The menu of the note isn't for the canvas.
  element.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })

  let open = true
  function end() {
    gone.disconnect()
    unmount(element)
    element.remove()
  }
  // Another note takes the place of this one.
  const gone = new ResizeObserver(() => {
    if (view.dom.isConnected) return
    if (open) void board.close(true).catch(() => {})
    open = false
    end()
  })
  gone.observe(view.dom)

  async function leave() {
    if (!open) return
    open = false
    element.inert = true
    try {
      await board.close()
    } catch {
      // The canvas stays, because the changes are nowhere else.
      element.inert = false
      open = true
      return
    }
    view.dom.inert = false
    element.classList.add('is-leaving')
    await Promise.allSettled(element.getAnimations().map(({ finished }) => finished))
    end()
    view.focus()
  }
  render(element, <WhiteboardPage board={board} element={element} leave={() => void leave()} />)
}

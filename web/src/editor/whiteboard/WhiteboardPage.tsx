import { CaptureUpdateAction, Excalidraw, hashElementsVersion } from '@excalidraw/excalidraw'
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FilePlace, FullView } from '../parts/fullView'
import { render } from '../parts/reactWidget'
import type { Scene } from './whiteboardScene'
import { startingStyle } from './whiteboardStyle'
import { WhiteboardTools } from './WhiteboardTools'
import { showShapes, WhiteboardParts } from './WhiteboardParts'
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

// As many shapes as a message says are picked.
const mostNamed = 40

const root = document.documentElement
const isDark = () => root.dataset.theme === 'dark'
function onTheme(changed: () => void) {
  const observer = new MutationObserver(changed)
  observer.observe(root, { attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

function WhiteboardPage({ board, page, place }: { board: Board; page: FullView; place?: FilePlace }) {
  const { element } = page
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
  useEffect(() => {
    if (api && place?.place) return showShapes(api, place.place)
  }, [api, place])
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
          // The assistant knows shapes by these names.
          page.look({ selected: Object.keys(appState.selectedElementIds).slice(0, mostNamed).join(', ') })
          follow(appState.scrollX, appState.scrollY, appState.zoom)
        }}
        onScrollChange={follow}
      />
      {api && <WhiteboardParts api={api} file={page.file.id} />}
      {api && <WhiteboardTools api={api} view={page} />}
    </>
  )
}

/** Draws a canvas in the view that covers its note. */
export function openWhiteboard(page: FullView, board: Board) {
  const { element } = page
  page.close = board.close
  page.focus = () => element.querySelector<HTMLElement>('.excalidraw')?.focus()
  // The browser's menu isn't for the canvas.
  element.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  page.show = (place) => render(element, <WhiteboardPage board={board} page={page} place={place} />)
  page.show({})
}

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

/** A canvas that is open at full size. */
export interface Board {
  scene: Scene
  /** What is in view when it opens. */
  view: View
  /** The same for another size of the page, as long as nobody has moved around in it. */
  refit?: () => View
  /** Whether it takes the focus, and with it the keys. */
  autoFocus: boolean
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

const isTiny = (change: number) => Math.abs(change) < 0.001
/** Where Excalidraw has to scroll for a view. */
const scrolled = ({ clientWidth, clientHeight }: HTMLElement, { x, y, zoom }: View) => ({
  zoom: { value: zoom as AppState['zoom']['value'] },
  scrollX: clientWidth / 2 / zoom - x,
  scrollY: clientHeight / 2 / zoom - y,
})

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
    const { elements, files } = board.scene
    return {
      elements,
      files,
      appState: {
        ...startingStyle(),
        // It would be a lasso on phones.
        preferredSelectionTool: { type: 'selection' as const, initialized: true },
        // The page below has the color and the dots.
        viewBackgroundColor: 'transparent',
        ...scrolled(element, board.view),
      },
    }
  })
  // Where Folio put the view, until someone moves it.
  const fitted = useRef<Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>>(board.refit && initial.appState)
  useEffect(() => {
    const { refit } = board
    if (!api || !refit) return
    const observer = new ResizeObserver(() => {
      if (!fitted.current) return
      fitted.current = scrolled(element, refit())
      api.updateScene({ appState: fitted.current, captureUpdate: CaptureUpdateAction.NEVER })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [api, board, element])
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
    const from = fitted.current
    if (from && [from.scrollX - scrollX, from.scrollY - scrollY, from.zoom.value - zoom].every(isTiny)) return
    fitted.current = undefined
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
        autoFocus={board.autoFocus}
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

/** Draws a canvas in its view, over a note or on its own page. */
export function openWhiteboard(page: FullView, board: Board) {
  const { element } = page
  page.close = board.close
  page.focus = () => element.querySelector<HTMLElement>('.excalidraw')?.focus()
  // The browser's menu isn't for the canvas.
  element.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  const draw = (place: FilePlace) =>
    render(element, <WhiteboardPage board={board} page={page} place={place} />)
  draw({})
  page.shows(draw)
}

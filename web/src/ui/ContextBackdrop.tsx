import { useRef, type RefObject } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'

/** Absorbs the trailing click of a press that already dismissed the menu. */
function absorbClick() {
  let timer = 0
  const stop = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    done()
  }
  const release = () => {
    timer = window.setTimeout(done, 0)
  }
  const done = () => {
    clearTimeout(timer)
    window.removeEventListener('click', stop, true)
    window.removeEventListener('pointerup', release, true)
    window.removeEventListener('pointercancel', done, true)
    window.removeEventListener('pointerdown', done, true)
  }
  window.addEventListener('click', stop, true)
  window.addEventListener('pointerup', release, true)
  window.addEventListener('pointercancel', done, true)
  window.addEventListener('pointerdown', done, true)
}

/**
 * Covers the page behind a context menu at the menu's own layer, so a tap or click outside
 * closes the menu instead of reaching what is underneath. On touch screens it closes directly
 * on touch end, since Safari skips mouse events on empty layers and preventing the default
 * keeps any late click from reaching the page or an underlying drawer.
 */
export function ContextBackdrop({
  layer,
  actions,
}: {
  layer: string
  actions: RefObject<ContextMenu.Root.Actions | null>
}) {
  const touch = useRef(false)
  return (
    <ContextMenu.Backdrop
      className={`context-backdrop ${layer}`}
      onPointerDown={(event) => {
        if (event.pointerType !== 'touch' && event.button === 0) absorbClick()
      }}
      onTouchStart={(event) => {
        touch.current = event.touches.length === 1
      }}
      onTouchEnd={(event) => {
        if (!touch.current || event.touches.length) return
        touch.current = false
        if (event.cancelable) event.preventDefault()
        else absorbClick()
        actions.current?.close()
      }}
      onTouchCancel={() => {
        touch.current = false
      }}
    />
  )
}

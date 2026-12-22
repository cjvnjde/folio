import { useEffect, useRef } from 'react'

const android = /Android/.test(navigator.userAgent)

/** Inside a menu or a popover: the back button of Android closes it like Escape,
    instead of leaving the page. Sheets and dialogs already do this themselves. */
export function BackCloses() {
  const mark = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!android || !('CloseWatcher' in window)) return
    const watcher = new CloseWatcher()
    watcher.onclose = () =>
      mark.current?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    return () => watcher.destroy()
  }, [])
  return <span ref={mark} hidden />
}

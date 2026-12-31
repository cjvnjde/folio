import { useEffect, useRef } from 'react'
import { useStableCallback } from './useStableCallback'

const android = /Android/.test(navigator.userAgent)

/** Inside a menu or a popover: the back button of Android closes it like Escape,
    instead of leaving the page. Sheets and dialogs already do this themselves.
    A list that never has the focus gets no keys, so it says how it closes. */
export function BackCloses({ close }: { close?: () => void }) {
  const mark = useRef<HTMLSpanElement>(null)
  const byKey = () =>
    mark.current?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
  const leave = useStableCallback(() => {
    if (close) close()
    else byKey()
  })
  useEffect(() => {
    if (!android || !('CloseWatcher' in window)) return
    const watcher = new CloseWatcher()
    watcher.onclose = leave
    return () => watcher.destroy()
  }, [leave])
  return <span ref={mark} hidden />
}

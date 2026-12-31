interface FileDrop {
  /** Gets the files, before `leave`. */
  receive: (files: File[], event: DragEvent) => void
  /**
   * Shows itself where files would go that are held over it, and tells whether it does.
   * Otherwise a frame around the surface shows that it takes them.
   */
  over?: (event: DragEvent) => boolean
  /** Runs once the files are gone, dropped or not. */
  leave?: () => void
  disabled?: boolean
}

// A drag from the OS has no in-page dragend. Track dragover on the live
// surface instead of counting transient children under the pointer.
export function fileDrop(root: HTMLElement, { receive, over, leave, disabled = false }: FileDrop) {
  let timer: number | undefined
  let held = false
  function clear() {
    window.clearTimeout(timer)
    root.classList.remove('is-dropping')
    if (held) leave?.()
    held = false
  }
  function accept(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return
    // Something inside takes them itself.
    const inner = event.target instanceof Element && event.target.closest('.image-slot, [data-drops]')
    if (inner && inner !== root) return clear()
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'drop') {
      if (!disabled && event.dataTransfer.files.length) receive(Array.from(event.dataTransfer.files), event)
      clear()
      return
    }
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
    if (disabled) return
    held = true
    root.classList.toggle('is-dropping', !over?.(event))
    window.clearTimeout(timer)
    timer = window.setTimeout(clear, 800)
  }
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  root.addEventListener('dragenter', accept, options)
  root.addEventListener('dragover', accept, options)
  root.addEventListener('drop', accept, options)
  root.addEventListener(
    'dragleave',
    (event) => {
      if (!(event.relatedTarget instanceof Node) || !root.contains(event.relatedTarget)) clear()
    },
    options,
  )
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !held) return
      event.preventDefault()
      event.stopPropagation()
      clear()
    },
    options,
  )
  window.addEventListener('blur', clear, { signal: controller.signal })
  window.addEventListener('dragend', clear, options)
  // One on the surface itself is received first.
  window.addEventListener(
    'drop',
    ({ target }) => {
      if (!(target instanceof Node) || !root.contains(target)) clear()
    },
    options,
  )
  document.addEventListener('visibilitychange', clear, options)
  return () => {
    controller.abort()
    clear()
  }
}

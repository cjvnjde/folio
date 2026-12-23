// A drag from the OS has no in-page dragend. Track dragover on the live
// surface instead of counting transient children under the pointer.
export function fileDrop(
  root: HTMLElement,
  receive: (files: File[], event: DragEvent) => void,
  disabled = false,
) {
  let timer: number | undefined
  function clear() {
    window.clearTimeout(timer)
    root.classList.remove('is-dropping')
  }
  function accept(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return
    if (event.target instanceof Element && event.target.closest('.image-slot')) return clear()
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'drop') {
      clear()
      if (!disabled && event.dataTransfer.files.length) receive(Array.from(event.dataTransfer.files), event)
      return
    }
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
    if (disabled) return
    root.classList.add('is-dropping')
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
      if (event.key !== 'Escape' || !root.classList.contains('is-dropping')) return
      event.preventDefault()
      event.stopPropagation()
      clear()
    },
    options,
  )
  window.addEventListener('blur', clear, { signal: controller.signal })
  window.addEventListener('dragend', clear, options)
  window.addEventListener('drop', clear, options)
  document.addEventListener('visibilitychange', clear, options)
  return () => {
    controller.abort()
    clear()
  }
}

// Every modal dialog closes when a click both starts and ends on its
// backdrop, like the image preview. A drag that only ends there, such as a
// stroke drawn past the edge of a picture or a text selection, keeps it open.
export function closeOnBackdrop(dialog: HTMLElement, close: () => void) {
  let start: EventTarget | null = null
  const down = (event: PointerEvent) => {
    start = event.target
  }
  const click = (event: MouseEvent) => {
    if (event.target === dialog && start === dialog) close()
    start = null
  }
  dialog.addEventListener('pointerdown', down)
  dialog.addEventListener('click', click)
  return () => {
    dialog.removeEventListener('pointerdown', down)
    dialog.removeEventListener('click', click)
  }
}

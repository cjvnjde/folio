import { Toast } from '@base-ui/react/toast'
import { X } from 'lucide-react'
import { useTopDialog } from './dialogs'

const manager = Toast.createToastManager()
// One message at a time: a new one takes the place of the last.
const id = 'notice'
let count = 0

function show(title: string, timeout: number, button?: { name: string; action: () => void }) {
  count++
  manager.add({
    id,
    title,
    priority: button ? 'low' : 'high',
    timeout,
    actionProps: button && {
      children: button.name,
      onClick: () => {
        manager.close(id)
        button.action()
      },
    },
  })
}

/** Closes a message, unless another one is there by now. */
const closing = (shown: number) => () => {
  if (shown === count) manager.close(id)
}

/** Shows a message, with a button that takes back what it is about. Returns how to close it. */
export function notify(title: string, undo?: () => void) {
  show(title, undo ? 8000 : 5000, undo && { name: 'Undo', action: undo })
  return closing(count)
}

/** Shows a message with a button for the next step. It stays until someone uses or closes it. */
export function offer(title: string, name: string, action: () => void) {
  show(title, 0, { name, action })
}

/** Shows a message until some work is done, unless that is quick. */
export async function notifyWhile<T>(title: string, work: Promise<T>) {
  let shown = 0
  const slow = setTimeout(() => {
    shown = ++count
    manager.add({ id, title, priority: 'low', timeout: 0, actionProps: undefined })
  }, 700)
  try {
    return await work
  } finally {
    clearTimeout(slow)
    closing(shown)()
  }
}

function List() {
  return Toast.useToastManager().toasts.map((toast) => (
    <Toast.Root key={toast.id} toast={toast} className="toast" swipeDirection="down">
      <Toast.Title render={<span />} />
      <Toast.Action className="toast-action" />
      <Toast.Close className="icon" aria-label="Dismiss" title="Dismiss">
        <X size={14} />
      </Toast.Close>
    </Toast.Root>
  ))
}

const open = (viewport: HTMLElement | null) => viewport?.showPopover()

/**
 * The messages, above everything else. As a popover they cover an open dialog too, and
 * inside of it their buttons work.
 */
export function Toasts() {
  return (
    <Toast.Provider toastManager={manager}>
      <Toast.Portal container={useTopDialog()}>
        <Toast.Viewport ref={open} className="toasts" popover="manual">
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  )
}

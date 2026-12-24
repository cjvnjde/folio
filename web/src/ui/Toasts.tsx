import { Toast } from '@base-ui/react/toast'
import { X } from 'lucide-react'
import { useTopDialog } from './dialogs'

const manager = Toast.createToastManager()
// One message at a time: a new one takes the place of the last.
const id = 'notice'

export function notify(title: string, undo?: () => void) {
  manager.add({
    id,
    title,
    priority: undo ? 'low' : 'high',
    timeout: undo ? 8000 : 5000,
    actionProps: undo && {
      children: 'Undo',
      onClick: () => {
        manager.close(id)
        undo()
      },
    },
  })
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

const show = (viewport: HTMLElement | null) => viewport?.showPopover()

/**
 * The messages, above everything else. As a popover they cover an open dialog too, and
 * inside of it their buttons work.
 */
export function Toasts() {
  return (
    <Toast.Provider toastManager={manager}>
      <Toast.Portal container={useTopDialog()}>
        <Toast.Viewport ref={show} className="toasts" popover="manual">
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  )
}

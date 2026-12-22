import { Toast } from '@base-ui/react/toast'
import { X } from 'lucide-react'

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

export function Toasts() {
  return (
    <Toast.Provider toastManager={manager}>
      <Toast.Portal>
        <Toast.Viewport className="toasts">
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  )
}

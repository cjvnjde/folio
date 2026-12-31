import type { ReactNode } from 'react'
import { Confirm } from './Confirm'

/** Asks before something is deleted that nobody can bring back. */
export function ConfirmDelete({
  title,
  children,
  remove,
  close,
}: {
  title: string
  /** What is lost with it, and what is not. */
  children: ReactNode
  remove: () => Promise<void>
  close: () => void
}) {
  return (
    <Confirm title={title} action="Delete" destructive confirm={remove} close={close}>
      {children}
    </Confirm>
  )
}

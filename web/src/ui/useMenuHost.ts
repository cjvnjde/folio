import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * Where the list of a field opens. A modal dialog covers the rest of the page, and
 * the properties and the link of a note close when the focus leaves them, so their
 * lists open inside them.
 */
export function useMenuHost(field: RefObject<HTMLElement | null>) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(
    () => setHost(field.current!.closest<HTMLElement>('dialog, .folio-properties, .folio-link-tools')),
    [field],
  )
  return host ?? undefined
}

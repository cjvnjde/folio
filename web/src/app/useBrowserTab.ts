import { useEffect } from 'react'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'

/**
 * Shows in the tab of the browser what is open: its name, and the picture that a note has
 * as its icon in place of the one of Folio. An emoji is a part of the name.
 */
export function useBrowserTab(name: string, picture: Entry | undefined, assetURL: Vault['assetURL']) {
  useEffect(() => {
    document.title = name
  }, [name])

  const { id, hash } = picture ?? {}
  useEffect(() => {
    const folio = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!id || !folio) return
    // Browsers notice a new element, but not always a new address of the same one.
    const own = document.createElement('link')
    own.rel = 'icon'
    own.type = 'image/png'
    let current = true
    assetURL(id).then(
      (url) => {
        if (!current) return
        own.href = url
        folio.replaceWith(own)
      },
      () => {}, // It is not on this device. The icon of Folio stays.
    )
    return () => {
      current = false
      own.replaceWith(folio)
    }
  }, [id, hash, assetURL])
}

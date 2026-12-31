import { useLayoutEffect, useRef } from 'react'
import type { Entry } from '../../api'
import type { Vault } from '../../sync/types'
import { largestPicture } from '../../vault/fileTypes'

export function hasThumbnail(file: Entry) {
  return (
    file.kind === 'asset' && file.size <= largestPicture && /\.(png|webp|jpe?g|avif|gif)$/i.test(file.path)
  )
}

/** A small preview of a picture in the vault. */
export function Thumbnail({ file, vault: { assetURL } }: { file: Entry; vault: Vault }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const image = ref.current!
    let active = true
    void assetURL(file.id).then(
      (url) => {
        if (active) image.src = url
      },
      () => {
        if (active) image.removeAttribute('src')
      },
    )
    return () => {
      active = false
    }
  }, [file.id, file.hash, assetURL])
  return <img className="ai-thumbnail" loading="lazy" ref={ref} alt={file.path.split('/').at(-1)} />
}

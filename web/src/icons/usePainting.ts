import { useEffect, useRef, useState } from 'react'
import { requestImage } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { ownIconFolder } from '../vault/paths'
import { iconName } from './ownIcons'
import { cutOut, iconFile, iconPrompt, openPicture } from './pageIcons'

/** An icon that the image model paints, or why it could not. */
export type Painting = { description: string; error?: string }

export interface Painter {
  painting?: Painting
  /** Paints an icon, which then is one of the owner's. Not there without an image model. */
  paint?: (description: string) => Promise<void>
}

/**
 * Has the image model paint icons for a note. That goes on when the picker closes, and also when
 * the note gets its first icon or loses it, which puts the picker somewhere else on the page.
 */
export function usePainting(
  vault: Pick<Vault, 'upload'>,
  model: string | undefined,
  onError: (message: string) => void,
): Painter {
  const [painting, setPainting] = useState<Painting>()
  const left = useRef(false)
  useEffect(() => {
    left.current = false
    return () => {
      left.current = true
    }
  }, [])
  async function paint(description: string) {
    setPainting({ description })
    try {
      const picture = await requestImage({ prompt: iconPrompt(description), model: model! })
      const icon = new File([await cutOut(picture)], 'icon.png', { type: 'image/png' })
      const file = await iconFile(await openPicture(icon, Infinity), iconName(description))
      await vault.upload(file, ownIconFolder)
      setPainting(undefined)
    } catch (error) {
      const message = errorMessage(error)
      // Nobody can look it up in the picker of this note any more.
      if (left.current) onError(`There is no icon of “${description}”. ${message}`)
      else setPainting({ description, error: message })
    }
  }
  return { painting, paint: model ? paint : undefined }
}

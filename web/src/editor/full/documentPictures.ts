import { useLayoutEffect, useState } from 'react'
import { getDocumentPicture } from '../../api'

const nothing = () => {}

/** The pictures in a document. Each one is loaded once, when its place comes near the screen. */
export class DocumentPictures {
  private readonly over = new AbortController()
  private readonly urls = new Map<string, Promise<string>>()
  private readonly waiting = new Map<Element, () => void>()
  private readonly watcher = new IntersectionObserver(
    (places) => {
      for (const { target, isIntersecting } of places) if (isIntersecting) this.waiting.get(target)?.()
    },
    { rootMargin: '800px' },
  )

  constructor(private readonly id: string) {}

  private url(name: string) {
    let url = this.urls.get(name)
    if (!url) {
      const { signal } = this.over
      url = getDocumentPicture(this.id, name, signal).then((blob) => {
        signal.throwIfAborted()
        return URL.createObjectURL(blob)
      })
      this.urls.set(name, url)
      // It may load the next time.
      url.catch(() => this.urls.delete(name))
    }
    return url
  }

  /** The address of a picture, once its place is near the screen. */
  near(place: Element, name: string) {
    return new Promise<string>((load) => {
      this.waiting.set(place, () => {
        this.waiting.delete(place)
        this.watcher.unobserve(place)
        load(this.url(name))
      })
      this.watcher.observe(place)
    })
  }

  close() {
    this.over.abort()
    this.watcher.disconnect()
    this.waiting.clear()
    for (const url of this.urls.values()) url.then((url) => URL.revokeObjectURL(url), nothing)
    this.urls.clear()
  }
}

/** The pictures of a document as long as it is open. Without them, nothing of it can be drawn yet. */
export function useDocumentPictures(id: string) {
  const [pictures, setPictures] = useState<DocumentPictures>()
  // What it draws is there at once, so nothing flashes.
  useLayoutEffect(() => {
    const pictures = new DocumentPictures(id)
    setPictures(pictures)
    return () => pictures.close()
  }, [id])
  return pictures
}

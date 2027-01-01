import { useLayoutEffect, useState } from 'react'
import { getDocumentPicture, type DocumentView } from '../../api'
import { sha256 } from '../../lib/sha256'
import { primePicture } from '../media/picture'

/** Draws a picture from its address, or from the promise of one. */
type Draw = (url: string | Promise<string>) => void

interface Place {
  name: string
  draw: Draw
  /** Gives it the address that it waits for. */
  arrived?: (url: string | Promise<string>) => void
  isNear?: boolean
}

const nothing = () => {}
const isSame = async (a: Blob, b: Blob) => {
  if (a.size !== b.size) return false
  const [one, other] = await Promise.all([a, b].map(async (blob) => sha256(await blob.arrayBuffer())))
  return one === other
}

/**
 * The pictures in a document. Each one is loaded once its place comes near the screen. New content
 * can have another picture of the same name, so they are loaded again then, and the last one shows
 * until that is there.
 */
export class DocumentPictures {
  private readonly places = new Map<Element, Place>()
  private readonly loaded = new Map<string, { blob: Blob; url: string }>()
  /** The names of those that were asked for since the document has this content. */
  private readonly asked = new Set<string>()
  private content = new AbortController()
  private readonly watcher = new IntersectionObserver(
    (places) => {
      for (const { target, isIntersecting } of places) if (isIntersecting) this.near(target)
    },
    { rootMargin: '800px' },
  )

  constructor(private readonly id: string) {}

  /** Draws a picture at its place until the signal ends, and again when there is another one. */
  show(element: Element, name: string, draw: Draw, signal: AbortSignal) {
    const place: Place = { name, draw }
    this.places.set(element, place)
    signal.addEventListener('abort', () => {
      this.places.delete(element)
      this.watcher.unobserve(element)
    })
    draw(this.loaded.get(name)?.url ?? new Promise((arrived) => (place.arrived = arrived)))
    this.watcher.observe(element)
  }

  /** Says that the document has other content now, which is on the page already. */
  changed() {
    this.content.abort()
    this.content = new AbortController()
    this.asked.clear()
    const names = new Set([...this.places.values()].map(({ name }) => name))
    for (const name of this.loaded.keys()) if (!names.has(name)) this.release(name)
    for (const element of this.places.keys()) {
      // It only tells again about what it didn't watch.
      this.watcher.unobserve(element)
      this.watcher.observe(element)
    }
  }

  private near(element: Element) {
    const place = this.places.get(element)
    this.watcher.unobserve(element)
    if (!place) return
    place.isNear = true
    if (this.asked.has(place.name)) return
    this.asked.add(place.name)
    void this.load(place.name, this.content.signal)
  }

  private async load(name: string, signal: AbortSignal) {
    const places = () => [...this.places.values()].filter((place) => place.name === name)
    const last = this.loaded.get(name)
    try {
      const blob = await getDocumentPicture(this.id, name, signal)
      if (last && (await isSame(last.blob, blob))) return
      signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      if (last) await primePicture(url).catch(nothing)
      if (signal.aborted) return URL.revokeObjectURL(url)
      for (const place of places()) {
        if (place.arrived) place.arrived(url)
        else place.draw(url)
        place.arrived = undefined
      }
      this.release(name)
      this.loaded.set(name, { blob, url })
    } catch (error) {
      if (signal.aborted) return
      // It may load the next time.
      this.asked.delete(name)
      for (const place of places()) {
        if (!place.isNear) continue
        place.arrived?.(Promise.reject(error))
        place.arrived = undefined
      }
    }
  }

  private release(name: string) {
    const picture = this.loaded.get(name)
    if (picture) URL.revokeObjectURL(picture.url)
    this.loaded.delete(name)
  }

  close() {
    this.content.abort()
    this.watcher.disconnect()
    this.places.clear()
    for (const name of this.loaded.keys()) this.release(name)
  }
}

/** The pictures of a document as long as it is open. Without them, nothing of it can be drawn yet. */
export function useDocumentPictures(id: string, view: DocumentView) {
  const [pictures, setPictures] = useState<DocumentPictures>()
  // What it draws is there at once, so nothing flashes.
  useLayoutEffect(() => {
    const pictures = new DocumentPictures(id)
    setPictures(pictures)
    return () => pictures.close()
  }, [id])
  // After all that is in it was drawn again.
  useLayoutEffect(() => pictures?.changed(), [pictures, view])
  return pictures
}

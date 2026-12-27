import { readStoredJSON, store } from '../../lib/storage'

// The colors of the marks on a picture. Eight are always there, and the assistant knows them by
// name. Any other one is written as #rrggbb.

export const colors = [
  ['#e5383b', 'Red'],
  ['#f77f00', 'Orange'],
  ['#ffd60a', 'Yellow'],
  ['#2a9d4b', 'Green'],
  ['#2f7fe0', 'Blue'],
  ['#9b5de5', 'Purple'],
  ['#111111', 'Black'],
  ['#ffffff', 'White'],
]
/** Whether it is none of these eight. */
export const isOwn = (color: string) => colors.every(([value]) => value !== color)

/** A color as #rrggbb, also from three digits or without the #. Nothing when it isn't one. */
export function toHex(text: string) {
  const digits = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(text.trim())?.[1].toLowerCase()
  return digits && '#' + (digits.length === 3 ? digits.replace(/./g, '$&$&') : digits)
}

const key = 'folio.pictureColors'
// As many as a phone has room for beside the color code.
const most = 6

/** The own colors that were used last on this device, after those in front of them. */
export function lastColors(front: string[] = []) {
  const kept = readStoredJSON(key)
  const used = Array.isArray(kept) ? kept.flatMap((color) => toHex(String(color)) ?? []) : []
  return [...new Set([...front, ...used])].filter(isOwn).slice(0, most)
}

/** Keeps a new color. The others only move when it is, so they are easy to find again. */
export function keepColor(color: string) {
  if (!lastColors().includes(color)) store(key, JSON.stringify(lastColors([color])))
}

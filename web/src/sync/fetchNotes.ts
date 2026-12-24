import { getDocuments, type Document } from '../api'
import { eachLimited } from '../lib/eachLimited'

const atOnce = 100

/**
 * Fetches notes, many with each request, and passes on each answer as it comes. Notes
 * that are gone by now are left out.
 */
export async function fetchNotes(
  ids: string[],
  signal: AbortSignal,
  received: (docs: Document[]) => Promise<void> | void,
) {
  const parts: string[][] = []
  for (let i = 0; i < ids.length; i += atOnce) parts.push(ids.slice(i, i + atOnce))
  await eachLimited(parts, async (part) => {
    while (part.length) {
      const docs = await getDocuments(part, signal)
      if (!docs.length) return
      await received(docs)
      part = part.slice(part.indexOf(docs.at(-1)!.id) + 1)
    }
  })
}

import type { Entry } from '../api'
import { markdownSupport } from '../markdown/grammar'
import { htmlImages } from '../markdown/htmlImages'
import { imagePath, linkedFile } from '../vault/fileTypes'
import { resolve } from '../vault/links'

/** A picture in the vault, or one on the web. */
export type Picture = { entry: Entry; address?: undefined } | { address: string; entry?: undefined }

/** The first picture that a note shows. Those that are missing don't count, and neither do videos. */
export function firstPicture(text: string, path: string, entries: Entry[]) {
  if (!/!\[|<img\b/i.test(text)) return
  let found: Picture | undefined
  function take(target: string, wiki: boolean) {
    if (/^https?:\/\//i.test(target)) {
      if (imagePath.test(target.split(/[?#]/, 1)[0])) found = { address: target }
      return
    }
    if (!imagePath.test(linkedFile(target))) return
    const [entry, another] = resolve(target, wiki, path, entries)
    if (entry?.kind === 'asset' && !another) found = { entry }
  }
  markdownSupport.language.parser.parse(text).iterate({
    enter({ name, from, to, node }) {
      if (found) return false
      if (name === 'WikiEmbed')
        take(
          text
            .slice(from + 3, to - 2)
            .split('|')[0]
            .trim(),
          true,
        )
      else if (name === 'Image') {
        const url = node.getChild('URL')
        const target = url && text.slice(url.from, url.to).replace(/^<|>$/g, '')
        if (target) take(target.replace(/\\([!-/:-@[-`{-~])/g, '$1'), false)
      } else if (name === 'HTMLTag' || name === 'HTMLBlock')
        for (const { src } of htmlImages(text.slice(from, to))) if (!found) take(src, false)
    },
  })
  return found
}

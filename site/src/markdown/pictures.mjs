// A picture that has a dark twin, `table.webp` and `table.dark.webp`, follows the theme of the page.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const pictures = ({ fileURL }) => ({
  name: 'pictures',
  image(node, ctx) {
    if (!fileURL || node.data?.hProperties || !/^(?!.*\.dark\.webp$)[^:]+\.webp$/.test(node.url)) return
    const dark = node.url.replace(/\.webp$/, '.dark.webp')
    if (!existsSync(fileURLToPath(new URL(dark, fileURL)))) return
    const shown = (url, theme) => ({
      type: 'image',
      url,
      alt: node.alt,
      data: { hProperties: { class: `only-${theme}` } },
    })
    ctx.replaceNode(node, [shown(node.url, 'light'), shown(dark, 'dark')])
  },
})

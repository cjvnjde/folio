// Turns the links between Markdown files, which also work on GitHub, into addresses of the site.
import { existsSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(import.meta.dirname, '../../..')
const docs = resolve(repo, 'docs')

export const links =
  ({ base, repository }) =>
  ({ fileURL }) => ({
    name: 'links',
    link(node, ctx) {
      if (!fileURL || !node.url || /^([a-z][a-z\d+.-]*:|[/#])/i.test(node.url)) return
      const [path, hash] = node.url.split('#')
      const file = resolve(dirname(fileURLToPath(fileURL)), decodeURI(path))
      if (!existsSync(file))
        throw new Error(`${fileURLToPath(fileURL)} links to ${node.url}, which is not there.`)
      const inside = relative(docs, file).split(sep).join('/')
      // Everything else of the repository is on GitHub.
      const url =
        inside.startsWith('..') || !inside.endsWith('.md')
          ? `${repository}/blob/main/${relative(repo, file).split(sep).join('/')}`
          : [base, 'docs', ...inside.slice(0, -3).split('/'), ''].filter((part) => part !== 'index').join('/')
      ctx.setProperty(node, 'url', url + (hash ? '#' + hash : ''))
    },
  })

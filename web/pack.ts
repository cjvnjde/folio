import { readdirSync } from 'node:fs'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import type { Plugin } from 'vite'

const text = /\.(?:aff|css|dic|html|js|json|mjs|svg|ttf|txt|wasm|webmanifest)$/
// Smaller files fit into one network packet anyway.
const worthPacking = 1400

/**
 * Packs the finished build with Brotli and gzip, once and as small as it gets, so that the
 * server only has to send it. The plain files go: the program would have to carry them,
 * and the server unpacks one for the rare client that needs it (internal/server/files.go).
 */
export function pack(): Plugin {
  let folder = ''
  async function packFile(file: string) {
    if ((await stat(file)).size < worthPacking) return
    const content = await readFile(file)
    const [small, common] = await Promise.all([
      promisify(brotliCompress)(content, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: content.length } }),
      promisify(gzip)(content, { level: 9 }),
    ])
    await Promise.all([writeFile(file + '.br', small), writeFile(file + '.gz', common)])
    await rm(file)
  }
  return {
    name: 'folio-pack',
    apply: 'build',
    enforce: 'post',
    configResolved({ root, build }) {
      folder = resolve(root, build.outDir)
    },
    closeBundle: {
      // After the service worker, which lists the plain files and is packed as well.
      order: 'post',
      sequential: true,
      async handler(failed) {
        if (failed) return
        const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
        await Promise.all(files.filter((file) => text.test(file)).map((file) => packFile(join(folder, file))))
      },
    },
  }
}

import { docsSchema } from '@astrojs/starlight/schema'
import { glob } from 'astro/loaders'
import { defineCollection } from 'astro:content'

// docs/write/tables.md becomes the page /docs/write/tables/.
const address = (file: string) =>
  ['docs', ...file.replace(/\.md$/, '').split('/')].filter((part) => part !== 'index').join('/')

export const collections = {
  docs: defineCollection({
    loader: glob({ base: '../docs', pattern: '**/*.md', generateId: ({ entry }) => address(entry) }),
    schema: docsSchema(),
  }),
}

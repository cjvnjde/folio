import { satteri } from '@astrojs/markdown-satteri'
import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'
import linksValidator from 'starlight-links-validator'
import { callouts } from './src/markdown/callouts.mjs'
import { links } from './src/markdown/links.mjs'
import { pictures } from './src/markdown/pictures.mjs'
import { sidebar } from './src/sidebar.mjs'

export const repository = 'https://github.com/cjvnjde/folio'
const site = 'https://cjvnjde.github.io'
const base = '/folio'

// The pages come from ../docs, plain Markdown that also reads well on GitHub.
export default defineConfig({
  site,
  base,
  trailingSlash: 'always',
  // The dev server may read the pages, their pictures and the demo video.
  vite: { server: { fs: { allow: ['.', '../docs'] } } },
  markdown: { processor: satteri({ mdastPlugins: [callouts, links({ base, repository }), pictures] }) },
  integrations: [
    starlight({
      title: 'Folio',
      description:
        'Folio is a private notebook that you host yourself. Every note is a plain Markdown file, and it works offline on all your devices.',
      logo: { src: './src/assets/folio.svg', alt: '' },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/theme.css'],
      components: {
        Header: './src/components/Header.astro',
        Hero: './src/components/Hero.astro',
      },
      sidebar,
      editLink: { baseUrl: `${repository}/edit/main/site/` },
      lastUpdated: true,
      markdown: { processedDirs: ['../docs'] },
      expressiveCode: {
        themes: ['github-dark-default', 'github-light-default'],
        defaultProps: { frame: 'none' },
        styleOverrides: {
          borderRadius: '14px',
          borderColor: 'var(--line)',
          codeFontFamily: 'var(--sl-font-system-mono)',
          codeFontSize: '13px',
          codeBackground: 'var(--panel)',
          frames: { shadowColor: 'transparent' },
        },
      },
      head: [
        { tag: 'meta', attrs: { property: 'og:image', content: `${site}${base}/preview.png` } },
        { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
        { tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
        {
          tag: 'meta',
          attrs: { property: 'og:image:alt', content: 'A note with a picture of a lake in Folio' },
        },
      ],
      // The address of a Folio on the own computer is a local link on purpose.
      plugins: [linksValidator({ errorOnLocalLinks: false })],
    }),
  ],
})

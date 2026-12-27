import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'oxlint'

// The folders of src, in the order of contributing/architecture.md, which says what belongs where.
// A folder may import from the ones above it, except for those beside its name, and from nothing
// below. A new folder needs a line here.
const folders: [folder: string, apart?: string[]][] = [
  ['lib'],
  ['api'],
  ['ui', ['api']],
  ['markdown', ['ui']],
  ['vault', ['ui']],
  ['session', ['markdown']],
  ['sync', ['ui']],
  ['icons', ['markdown']],
  ['voice'],
  ['spelling'],
  ['editor'],
  ['pdf'],
  ['tasks'],
  ['chats'],
  ['memory'],
  ['history'],
  ['navigation', ['history']],
  ['assistant', ['history', 'navigation']],
  ['settings', ['history', 'navigation']],
  ['app'],
  ['demo'],
]
const guide = 'See contributing/architecture.md.'

interface Banned {
  group?: string[]
  regex?: string
  allowTypeImports?: boolean
  message: string
}
const imports = (files: string, ...patterns: Banned[]) => ({
  files: [files],
  rules: { 'eslint/no-restricted-imports': ['error', { patterns }] as ['error', { patterns: Banned[] }] },
})

const outside = (folder: string): Banned => {
  const place = folders.findIndex(([name]) => name === folder)
  const banned = [...(folders[place][1] ?? []), ...folders.slice(place + 1).map(([name]) => name)]
  return {
    // The last one is the index of api, which is imported by its folder.
    group: [...banned.map((name) => `**/${name}/**`), ...(banned.includes('api') ? ['**/api'] : [])],
    message: `${folder}/ may not depend on this folder. ${guide}`,
  }
}

// The levels inside of the editor: text, then parts, then a folder for each topic, and at the top
// the files beside these folders, which put an open note together. Types may come from anywhere.
const topics = readdirSync(join(import.meta.dirname, 'src/editor'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !['text', 'parts'].includes(entry.name))
  .map(({ name }) => name)
const inside = (level: string, ...folders: string[]): Banned => ({
  regex: String.raw`^\.\./([^./]+$|(${folders.join('|') || 'none'})/)`,
  allowTypeImports: true,
  message: `${level} may not depend on this part of the editor. ${guide}`,
})
const editor = [
  imports('src/editor/*/**', outside('editor'), inside('A folder of the editor')),
  imports('src/editor/text/**', outside('editor'), inside('editor/text/', 'parts', ...topics)),
  imports('src/editor/parts/**', outside('editor'), inside('editor/parts/', ...topics)),
  // Tests may open a whole note.
  imports('src/editor/**/{*.test,test*}.*', outside('editor')),
]

export default defineConfig({
  plugins: ['typescript', 'unicorn', 'oxc', 'import', 'react', 'promise', 'vitest'],
  options: { typeAware: true },
  categories: { correctness: 'error' },
  ignorePatterns: ['dist', 'public', 'src/api/wire'],
  rules: {
    'eslint/eqeqeq': ['error', 'smart'],
    'eslint/no-control-regex': 'off',
    // "[" needs no escape in a character class, but it reads better with one.
    'eslint/no-useless-escape': 'off',
    'eslint/no-restricted-properties': [
      'error',
      {
        property: 'isComposing',
        message: 'Use forInputMethod() from ui/inputMethod.ts, which also knows Safari.',
      },
    ],
    'eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
    'eslint/preserve-caught-error': 'error',
    'import/no-cycle': ['error', { ignoreTypes: true }],
    'react/exhaustive-deps': 'error',
    'react/rules-of-hooks': 'error',
    'react/only-export-components': 'off',
    // These prepare code for the React Compiler, which the app does not use.
    'react/immutability': 'off',
    'react/preserve-manual-memoization': 'off',
    'react/refs': 'off',
    'react/set-state-in-effect': 'off',
    'typescript/no-explicit-any': 'error',
    'typescript/no-floating-promises': 'error',
    'typescript/no-misused-promises': 'off',
    'typescript/no-non-null-assertion': 'off',
    'typescript/no-unnecessary-type-arguments': 'error',
    'typescript/no-unnecessary-type-assertion': 'error',
    'typescript/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
    // Its fix breaks loops that change a live NodeList or NamedNodeMap.
    'unicorn/no-useless-spread': 'off',
    'promise/no-callback-in-promise': 'off',
    // Vite adds the default export of "?url" imports.
    'import/default': 'off',
    'vitest/no-conditional-expect': 'off',
    'vitest/valid-expect': ['error', { maxArgs: 2 }],
    'vitest/require-mock-type-parameters': 'off',
    'vitest/require-to-throw-message': 'off',
  },
  // The last folder may import from all others.
  overrides: [
    ...folders.slice(0, -1).map(([folder]) => imports(`src/${folder}/**`, outside(folder))),
    ...editor,
  ],
})

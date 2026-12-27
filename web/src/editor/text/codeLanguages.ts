import { languages } from '@codemirror/language-data'

// The languages that a block of code can have.

export interface LanguageOption {
  label: string
  value: string
  alias: readonly string[]
}
// The languages people reach for most come first, then all others by name.
const common = [
  'javascript',
  'typescript',
  'python',
  'html',
  'css',
  'json',
  'shell',
  'sql',
  'yaml',
  'markdown',
  'mermaid',
]
function place({ value }: LanguageOption) {
  const at = common.indexOf(value)
  return at < 0 ? common.length : at
}
const plain = { label: 'Plain text', value: '', alias: ['text', 'txt', 'plaintext'] }
export const languageOptions: LanguageOption[] = [
  plain,
  ...languages
    .flatMap(({ name, alias }) => {
      // A Markdown info string names the language with its first word only.
      const value = /\s/.test(name) ? alias.find((a) => !/\s/.test(a)) : name.toLowerCase()
      return value ? [{ label: name, value, alias }] : []
    })
    .concat(
      { label: 'Mermaid', value: 'mermaid', alias: ['mermaid'] },
      { label: 'Chart', value: 'folio-chart', alias: ['folio-chart'] },
      { label: 'Dynamic view', value: 'folio-view', alias: ['folio-view'] },
    )
    .sort((a, b) => place(a) - place(b) || a.label.localeCompare(b.label)),
]

/** The language that a name or one of its short forms stands for, such as "py". */
export function languageNamed(name: string) {
  const id = name.toLowerCase()
  return languageOptions.find(({ value, alias }) => value === id || alias.includes(id))
}

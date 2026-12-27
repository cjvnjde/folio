import { LanguageDescription, type LanguageSupport } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { classHighlighter, highlightCode } from '@lezer/highlight'

// Files that CodeMirror doesn't know by their names, and ones it does that are much like them.
const like: Record<string, string> = {
  jsonc: 'a.json',
  jsonl: 'a.json',
  mdx: 'a.md',
  svelte: 'a.html',
  pyi: 'a.py',
  zsh: 'a.sh',
  fish: 'a.sh',
  conf: 'a.ini',
  hrl: 'a.erl',
  containerfile: 'Dockerfile',
}

/** The language of a file, for its colors. Plain text has none. */
export async function languageOf(name: string) {
  const lower = name.toLowerCase()
  const known = [name, lower, like[lower.slice(lower.lastIndexOf('.') + 1)] ?? '']
    .map((one) => LanguageDescription.matchFilename(languages, one))
    .find(Boolean)
  // Without the colors, the text is still there.
  return known?.load().catch(() => undefined)
}

/** The language that a block of code in a note names. */
export const languageNamed = (name: string) =>
  LanguageDescription.matchLanguageName(languages, name)
    ?.load()
    .catch(() => undefined)

/** Code with its colors. */
export function colored(source: string, language?: LanguageSupport) {
  const code = document.createElement('code')
  if (!language) code.textContent = source
  else
    highlightCode(
      source,
      language.language.parser.parse(source),
      classHighlighter,
      (text, classes) => {
        if (!classes) return code.append(text)
        const part = document.createElement('span')
        part.className = classes
        part.textContent = text
        code.append(part)
      },
      () => code.append('\n'),
    )
  const block = document.createElement('pre')
  block.className = 'fr-code'
  block.classList.toggle('is-plain', !language)
  block.append(code)
  return block
}

/** A block of code of a note. The first word after its fence is the language. */
export async function coloredBlock(source: string, info: string) {
  const [language] = info.trim().split(/\s+/)
  return colored(source, language ? await languageNamed(language) : undefined)
}

/** As much of a file as a note shows, also on paper. */
export const mostLines = 1000
const mostText = 100_000

/**
 * The text of a file with its colors, as it is part of a note. That needs only the beginning
 * of a long one, and `rest` says where to find all of it.
 */
export async function codeText(name: string, text: string, rest = 'Open the original to see all of it.') {
  const shown = text.split('\n', mostLines).join('\n').slice(0, mostText)
  const source = shown.replace(/\r\n?/g, '\n')
  const language = await languageOf(name)
  const block = colored(source, language)
  if (shown.length === text.length) return [block]
  const more = document.createElement('span')
  more.className = 'fr-more'
  more.textContent = `This is the beginning of the file. ${rest}`
  return [block, more]
}

import type { DictionaryFiles } from '../api'
import { openWorker } from './openWorker'
import { someWords } from './someWords'

const setting = (rules: string, name: string) => new RegExp(`^\\s*${name}\\s+(\\S+)`, 'm').exec(rules)?.[1]

function decode(bytes: ArrayBuffer, encoding: string) {
  try {
    return new TextDecoder(encoding.replace(/^microsoft-/i, '').replace(/^TIS620.*/i, 'TIS-620')).decode(
      bytes,
    )
  } catch {
    throw new Error(`Folio can’t read files in the encoding ${encoding}.`)
  }
}

/** Reads the two files of a dictionary. The older ones say in the rules how both are encoded. */
export function decodeDictionary(aff: ArrayBuffer, dic: ArrayBuffer): DictionaryFiles {
  // Some editors put a mark before UTF-8, which is no part of the first rule.
  const encoding = setting(decode(aff, 'latin1').replace(/^ï»¿/, ''), 'SET') ?? 'ISO8859-1'
  const rules = decode(aff, encoding)
  const words = decode(dic, encoding)
  if (/^utf-?8$/i.test(encoding)) return { rules, words }
  // From here on both are UTF-8. A rule goes by the name of a letter, which can now have two bytes.
  const flags = setting(rules, 'FLAG') ? '' : 'FLAG UTF-8\n'
  return { rules: `SET UTF-8\n${flags}${rules.replace(/^\s*SET\s.*$/m, '')}`, words }
}

const names = new Intl.DisplayNames('en', { type: 'language', languageDisplay: 'standard', fallback: 'none' })

/** The language of a dictionary, by a file such as de_DE_frami.dic or by its rules. Empty without an idea. */
export function dictionaryName(file: string, rules: string) {
  const base = file.replace(/\.[^.]*$/, '')
  for (const text of [base, setting(rules, 'LANG') ?? '']) {
    const code = /^[a-z]{2,3}(?:[_-](?:[A-Z]{2}|[A-Z][a-z]{3}|\d{3}))?(?![A-Za-z])/.exec(text)?.[0]
    // German, and not German (Germany).
    const name = code && names.of(new Intl.Locale(code.replace('_', '-')).minimize().toString())
    if (name) return name
  }
  return base === 'index' ? '' : base
}

// How long a dictionary may take to load, in milliseconds. The largest ones need a few seconds.
const patience = 30_000

/** Whether Hunspell gets along with a dictionary: then it has at least some of its own words. */
function works(files: DictionaryFiles) {
  return new Promise<boolean>((resolve) => {
    const end = (works: boolean) => {
      clearTimeout(timer)
      worker.close()
      resolve(works)
    }
    const timer = setTimeout(end, patience, false)
    const worker = openWorker(
      (answer) => end('wrong' in answer && answer.wrong.length < answer.words.length),
      () => end(false),
    )
    worker.ask({ dictionaries: [files] })
    worker.ask({ words: someWords(files.words, 100) })
  })
}

/** Reads what the owner chose. Fails with a message for them if that is no dictionary. */
export async function readDictionary(chosen: File[]) {
  const [aff, dic] = ['.aff', '.dic'].map((end) =>
    chosen.filter(({ name }) => name.toLowerCase().endsWith(end)),
  )
  if (aff.length !== 1 || dic.length !== 1)
    throw new Error('Choose the two files of one dictionary together: the .aff and the .dic file.')
  const files = decodeDictionary(await aff[0].arrayBuffer(), await dic[0].arrayBuffer())
  // The files for hyphenation have the same ending, but don't start with the number of words.
  if (!/^\s*\d/.test(files.words) || !(await works(files)))
    throw new Error('Folio can’t check the spelling with these files.')
  return { name: dictionaryName(dic[0].name, files.rules), files }
}

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { Spelling } from '../editor/types'
import type { Session } from '../session/session'
import { isLanguage, languagesToCheck } from '../spelling/dictionaries'
import { OwnDictionaries } from '../spelling/ownDictionaries'
import { OwnWords } from '../spelling/ownWords'
import { SpellChecker } from '../spelling/spellChecker'
import type { Preferences } from './preferences'

/**
 * Who checks the spelling of notes. With a mouse it is Folio. A phone does it well by itself,
 * and corrects words above its keyboard. The browser also has the languages that Folio lacks.
 * The settings show the dictionaries that the owner uploaded.
 */
export function useSpelling(
  session: Session,
  { spelling: on, spellingLanguages: chosen }: Preferences,
  touch: boolean,
  inSettings: boolean,
): { spelling: Spelling; dictionaries: OwnDictionaries } {
  const [own] = useState(() => new OwnWords(session))
  const [dictionaries] = useState(() => new OwnDictionaries(session))
  const list = useSyncExternalStore(dictionaries.watch, () => dictionaries.list)
  const [checker, setChecker] = useState<SpellChecker>()
  const checks = on && !touch
  // Most owners need no other dictionaries, and then nobody has to ask for them.
  const uploaded = checks && !!chosen && !chosen.every(isLanguage)
  const asks = uploaded || (checks && inSettings)
  useEffect(() => (asks ? dictionaries.start() : undefined), [asks, dictionaries])

  const waiting = uploaded && !list
  const languages = checks && !waiting ? languagesToCheck(chosen, list).join() : ''
  useEffect(() => {
    if (!languages) return
    const stop = own.start()
    const checker = new SpellChecker(languages.split(','), own, dictionaries)
    setChecker(checker)
    return () => {
      setChecker(undefined)
      checker.close()
      stop()
    }
  }, [languages, own, dictionaries])
  // The other fields of the app, which the browser checks, follow the page.
  useLayoutEffect(() => {
    document.documentElement.spellcheck = on
  }, [on])
  const spelling = !on || waiting ? 'off' : languages ? (checker ?? 'off') : 'browser'
  return { spelling, dictionaries }
}

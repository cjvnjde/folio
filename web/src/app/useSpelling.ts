import { useEffect, useLayoutEffect, useState } from 'react'
import type { Spelling } from '../editor/types'
import type { Session } from '../session/session'
import { usualLanguages, type Language } from '../spelling/dictionaries'
import { OwnWords } from '../spelling/ownWords'
import { SpellChecker } from '../spelling/spellChecker'
import type { Preferences } from './preferences'

/**
 * Who checks the spelling of notes. With a mouse it is Folio. A phone does it well by itself,
 * and corrects words above its keyboard. The browser also has the languages that Folio lacks.
 */
export function useSpelling(
  session: Session,
  { spelling, spellingLanguages }: Preferences,
  touch: boolean,
): Spelling {
  const [own] = useState(() => new OwnWords(session))
  const [checker, setChecker] = useState<SpellChecker>()
  const languages = spelling && !touch ? (spellingLanguages ?? usualLanguages()).join() : ''
  useEffect(() => {
    if (!languages) return
    const stop = own.start()
    const checker = new SpellChecker(languages.split(',') as Language[], own)
    setChecker(checker)
    return () => {
      setChecker(undefined)
      checker.close()
      stop()
    }
  }, [languages, own])
  // The other fields of the app, which the browser checks, follow the page.
  useLayoutEffect(() => {
    document.documentElement.spellcheck = spelling
  }, [spelling])
  if (!spelling) return 'off'
  return languages ? (checker ?? 'off') : 'browser'
}

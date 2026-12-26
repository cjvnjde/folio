import { useCallback, useEffect, useState } from 'react'
import { changePersonal, getPersonal, type Personal, type PersonalChange } from '../api'
import { errorMessage } from '../lib/errors'

/** What the assistant has of the owner: the instructions, and what it remembers. */
export function usePersonal(used: boolean) {
  const [personal, setPersonal] = useState<Personal>()
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setError('')
    try {
      setPersonal(await getPersonal())
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }, [])
  useEffect(() => {
    if (used) void load()
  }, [used, load])
  const change = useCallback(async (part: PersonalChange) => {
    const { instructions } = part
    // Their field can open again before they are saved. It must not start with older ones.
    if (instructions !== undefined) setPersonal((now) => now && { ...now, instructions })
    const saved = await changePersonal(part)
    // The lines can have changed while this was on its way.
    setPersonal((now) => now && { ...saved, memories: now.memories })
  }, [])
  const setMemories = useCallback(
    (next: (lines: Personal['memories']) => Personal['memories']) =>
      setPersonal((now) => now && { ...now, memories: next(now.memories) }),
    [],
  )
  return { personal, error, load, change, setMemories }
}

export type PersonalState = ReturnType<typeof usePersonal>

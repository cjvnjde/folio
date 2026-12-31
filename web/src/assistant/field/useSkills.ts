import { useEffect, useMemo, useState } from 'react'
import type { Vault } from '../../sync/types'
import { skillEntries, skillMeta, type SkillEntry, type SkillMeta } from '../../vault/skills'

/** A skill as the "/" menu shows it. */
export interface ListedSkill {
  skill: SkillEntry
  meta: SkillMeta
}

const emptyMeta: SkillMeta = { description: '', folders: [], manual: false, servers: [] }

/** The skills of the vault, while the "/" list shows them. */
export function useSkills({ entries, read }: Vault, listed: boolean): ListedSkill[] {
  const found = useMemo(() => (listed ? skillEntries(entries) : []), [entries, listed])
  const [metas, setMetas] = useState<Record<string, SkillMeta>>({})
  useEffect(() => {
    let current = true
    for (const { entry } of found) {
      read(entry.id).then(
        ({ text }) => {
          if (!current) return
          const meta = skillMeta(text)
          setMetas((known) => ({ ...known, [entry.id]: meta }))
        },
        () => {},
      )
    }
    return () => {
      current = false
    }
  }, [found, read])
  return useMemo(
    () => found.map((skill) => ({ skill, meta: metas[skill.entry.id] ?? emptyMeta })),
    [found, metas],
  )
}

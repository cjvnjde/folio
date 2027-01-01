import { useEffect, useMemo, useState } from 'react'
import type { Vault } from '../../sync/types'
import { skillEntries, skillMeta, type SkillEntry, type SkillMeta } from '../../vault/skills'

/** A skill as a list shows it, with what its note says about it once that is read. */
export interface ListedSkill {
  skill: SkillEntry
  meta?: SkillMeta
}

/** The skills of the vault, while a list shows them. */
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
  return useMemo(() => found.map((skill) => ({ skill, meta: metas[skill.entry.id] })), [found, metas])
}

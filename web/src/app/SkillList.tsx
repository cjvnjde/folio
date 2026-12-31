import { useEffect, useMemo, useState } from 'react'
import { Plus, Sparkles } from 'lucide-react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { notify } from '../ui/Toasts'
import { availableName } from '../vault/paths'
import { skillEntries, skillFolder, skillMeta, type SkillEntry, type SkillMeta } from '../vault/skills'
import '../tasks/tasks.css'

/** Every skill in the hidden Skills folder, with its scope and trigger mode. */
export function SkillList({
  vault,
  open,
  onCreated,
  close,
}: {
  vault: Vault
  open: (id: string) => void
  onCreated: (entry: Entry) => void
  close: () => void
}) {
  const { entries, read } = vault
  const skills = useMemo(() => skillEntries(entries), [entries])
  const [meta, setMeta] = useState<Record<string, SkillMeta>>({})
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    let active = true
    for (const { entry } of skills) {
      read(entry.id).then(
        ({ text }) => {
          if (!active) return
          const parsed = skillMeta(text)
          setMeta((known) => ({ ...known, [entry.id]: parsed }))
        },
        () => {},
      )
    }
    return () => {
      active = false
    }
  }, [skills, read])

  async function create() {
    setCreating(true)
    try {
      const path = availableName(vault.entries, skillFolder(vault.entries), 'Untitled.md')
      const entry = await vault.create(path, 'note', '---\ndescription: ""\n---\n\n')
      close()
      onCreated(entry)
    } catch (error) {
      notify(errorMessage(error))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Modal title="Skills" close={close} size="list">
      <div className="task-list">
        {!skills.length && (
          <p role="status">
            No skills yet. Skills live in the hidden Skills folder — add a description so the assistant loads
            one automatically, or invoke any skill with / in chat.
          </p>
        )}
        {skills.map((skill) => (
          <Row key={skill.entry.id} skill={skill} meta={meta[skill.entry.id]} open={open} />
        ))}
      </div>
      <footer>
        <button className="primary" disabled={creating} onClick={() => void create()}>
          <Plus size={15} /> New skill
        </button>
      </footer>
    </Modal>
  )
}

function Row({ skill, meta, open }: { skill: SkillEntry; meta?: SkillMeta; open: (id: string) => void }) {
  const details: string[] = []
  if (meta) {
    if (meta.folders.length && !meta.folders.includes('/')) details.push(meta.folders.join(', '))
    else details.push('All folders')
    if (meta.manual) details.push('Manual only')
    else if (!meta.description) details.push('Invoke with /')
  }
  if (skill.files.length) details.push(`${skill.files.length} ${skill.files.length === 1 ? 'file' : 'files'}`)
  const group = skill.name.includes('/') ? skill.name.slice(0, skill.name.lastIndexOf('/')) : ''
  return (
    <div className="task-row">
      <Sparkles size={17} />
      <div className="task-about">
        <p>
          <button className="task-name" onClick={() => open(skill.entry.id)}>
            {skill.title}
          </button>
          {group && <span className="task-status"> · {group}</span>}
        </p>
        {meta?.description && <p className="task-result">{meta.description}</p>}
        {!!details.length && <p className="task-status">{details.join(' · ')}</p>}
      </div>
    </div>
  )
}

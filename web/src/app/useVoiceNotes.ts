import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RecentEditors } from '../editor/recent'
import type { EditorRef } from '../editor/types'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import type { Surroundings } from '../voice/voiceJobs'
import { VoiceNotes } from '../voice/voiceNotes'

interface Around {
  session: Session
  vault: Vault
  editor: EditorRef
  recent: RecentEditors
  /** The owner uses AI on this device. */
  enabled: boolean
}

/** The recordings of this workspace, and the way of their words into the notes. */
export function useVoiceNotes(around: Around) {
  const { session, vault, enabled } = around
  const latest = useRef(around)
  const [voice] = useState(() => new VoiceNotes())
  const [add] = useState((): Surroundings['add'] => async (id, make) => {
    const { vault, editor, recent } = latest.current
    if (vault.doc?.id === id) {
      if (vault.doc.deleted) return false
      if (!editor.current) throw new Error('The note is still opening.')
      const text = editor.current.getText()
      const patch = make({ text, path: vault.doc.path })
      return !!patch && editor.current.apply(text, [patch])
    }
    const entry = vault.entries.find((entry) => entry.id === id)
    if (!entry || entry.deleted) return false
    const base = await vault.read(id)
    const patch = make(base)
    if (!patch) return false
    // The note can be undone to what it was, once it is open again.
    const change = recent.prepare(id, base.text, [patch])
    await vault.editOther(base, change.text)
    change.remember()
    return true
  })
  const transcribes = enabled && session.ai.configured && !!session.ai.voiceModel
  useLayoutEffect(() => {
    latest.current = around
    voice.update({ session, vault, transcribes, add, notify })
  })
  useEffect(() => voice.start(), [voice])
  return voice
}

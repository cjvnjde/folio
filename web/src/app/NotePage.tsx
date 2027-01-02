import { useState, type RefObject } from 'react'
import type { Document } from '../api'
import { paint } from '../assistant/run/paint'
import type { AssistantHandle } from '../assistant/state/types'
import Editor from '../editor/Editor'
import type { RecentEditors } from '../editor/recent'
import type { EditorProps, EditorRef } from '../editor/types'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import { PageSchedule } from '../tasks/TaskStrip'
import type { Tasks } from '../tasks/useTasks'
import type { VoiceNotes } from '../voice/voiceNotes'
import { notify } from '../ui/Toasts'
import { automationNotes } from '../vault/noteFolders'
import { useNoteSpelling } from '../sync/noteSpelling'
import { label, pageTitle, splitTitle } from '../vault/titles'
import { nextWordsFor } from './nextWords'
import PageTitle from './PageTitle'
import type { Preferences } from './preferences'
import { useAttachments } from './useAttachments'

/** The open note: its title and its text. */
export function NotePage({
  doc,
  fresh,
  vault,
  tasks,
  session,
  prefs,
  dark,
  recent,
  editor,
  title,
  assistant,
  voice,
  spelling,
  reveal,
  ...events
}: {
  doc: Document
  // It was just created here.
  fresh: boolean
  vault: Vault
  tasks: Tasks
  session: Session
  prefs: Preferences
  dark: boolean
  recent: RecentEditors
  editor: EditorRef
  title: RefObject<HTMLInputElement | null>
  assistant: RefObject<AssistantHandle | null>
  voice: VoiceNotes
  reveal?: (path: string) => void
} & Pick<EditorProps, 'spelling' | 'onSave' | 'onSelection' | 'onLink' | 'onTag' | 'onScroll'>) {
  const { upload, attach } = useAttachments(doc, vault, session.assets)
  const { ai } = session
  const [checked] = useNoteSpelling(doc.id)
  const task = tasks.list.find(({ id }) => id === doc.id)
  const [scheduling, setScheduling] = useState(false)
  const canSchedule = prefs.ai.enabled && ai.configured && automationNotes.has(doc.path)
  return (
    <Editor
      {...events}
      spelling={checked ? spelling : 'off'}
      recent={recent}
      ref={editor}
      doc={doc}
      source={prefs.source}
      revealMarkup={prefs.revealMarkup}
      invisibles={prefs.invisibles}
      comments={prefs.ai.enabled}
      dark={dark}
      vimMode={session.vimMode}
      entries={vault.entries}
      title={
        <>
          <PageTitle
            entry={doc}
            inputRef={title}
            fresh={fresh}
            focusEditor={(newLine) => {
              // A new page from a template starts with its first blank.
              if (fresh && editor.current?.focusBlank()) return
              if (newLine) editor.current?.openFirstLine()
              else editor.current?.focus()
            }}
            onTitled={(title) => editor.current?.fillTitle(title)}
            addProperties={() => editor.current?.addProperties()}
            schedule={canSchedule && !task ? () => setScheduling(true) : undefined}
            reveal={reveal}
            ai={
              prefs.ai.enabled && ai.configured
                ? { suggest: !!ai.model, imageModel: ai.imageModel || undefined }
                : undefined
            }
            skinTone={prefs.skinTone}
            vault={vault}
            uploadLimit={session.uploadLimit}
            onError={notify}
          />
          {(task || canSchedule) && (
            <PageSchedule
              id={doc.id}
              name={pageTitle(splitTitle(label(doc)).title)}
              task={task}
              tasks={tasks}
              vault={vault}
              editor={editor}
              servers={(ai.servers ?? []).map(({ name }) => name)}
              editing={scheduling}
              setEditing={setScheduling}
            />
          )}
        </>
      }
      pageTitle={() => title.current?.value ?? ''}
      onChange={(text, assisted) => vault.edit(doc.id, text, assisted)}
      tags={vault.tags}
      onMediaComment={(range, create) => assistant.current?.commentMedia(range, create)}
      saveThread={vault.thread}
      onThread={(id) => assistant.current?.showThread(id)}
      read={vault.read}
      editNote={vault.editNote}
      createNote={vault.create}
      assetURL={vault.assetURL}
      openAsset={vault.openAsset}
      editAsset={vault.editAsset}
      onFilePassage={(passage) => assistant.current?.compose(passage)}
      onFiles={attach}
      onUpload={upload}
      onPaint={(...picture) => paint({ vault, editor }, ...picture)}
      voice={voice}
      imageModel={prefs.ai.enabled ? ai.imageModel : undefined}
      suggestEmoji={prefs.ai.enabled && ai.configured && !!ai.model}
      skinTone={prefs.skinTone}
      servers={prefs.ai.enabled && ai.configured ? ai.servers : undefined}
      nextWords={
        prefs.ai.enabled && ai.configured && ai.wordsModel
          ? nextWordsFor(ai.wordsModel, () => title.current?.value ?? '')
          : undefined
      }
      onError={notify}
    />
  )
}

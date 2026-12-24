import type { RefObject } from 'react'
import type { Document } from '../api'
import type { AssistantHandle } from '../assistant/types'
import Editor from '../editor/Editor'
import type { RecentEditors } from '../editor/recent'
import type { EditorProps, EditorRef } from '../editor/types'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import type { VoiceNotes } from '../voice/voiceNotes'
import { notify } from '../ui/Toasts'
import PageTitle from './PageTitle'
import type { Preferences } from './preferences'
import { useAttachments } from './useAttachments'

/** The open note: its title and its text. */
export function NotePage({
  doc,
  fresh,
  vault,
  session,
  prefs,
  dark,
  recent,
  editor,
  title,
  assistant,
  voice,
  ...events
}: {
  doc: Document
  // It was just created here.
  fresh: boolean
  vault: Vault
  session: Session
  prefs: Preferences
  dark: boolean
  recent: RecentEditors
  editor: EditorRef
  title: RefObject<HTMLInputElement | null>
  assistant: RefObject<AssistantHandle | null>
  voice: VoiceNotes
} & Pick<EditorProps, 'onSave' | 'onSelection' | 'onLink' | 'onTag' | 'onScroll'>) {
  const { upload, attach } = useAttachments(doc, vault, session.assets)
  const { ai } = session
  return (
    <Editor
      {...events}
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
          ai={
            prefs.ai.enabled && ai.configured
              ? { suggest: !!ai.model, imageModel: ai.imageModel || undefined }
              : undefined
          }
          vault={vault}
          uploadLimit={session.uploadLimit}
          onError={notify}
        />
      }
      pageTitle={() => title.current?.value ?? ''}
      onChange={(text) => vault.edit(doc.id, text)}
      tags={vault.tags}
      onMediaComment={(range, create) => assistant.current?.commentMedia(range, create)}
      saveThread={vault.thread}
      onThread={(id) => assistant.current?.showThread(id)}
      read={vault.read}
      editNote={vault.editNote}
      createNote={vault.create}
      assetURL={vault.assetURL}
      openAsset={vault.openAsset}
      onFiles={attach}
      onUpload={upload}
      voice={voice}
      imageModel={prefs.ai.enabled ? ai.imageModel : undefined}
      onError={notify}
    />
  )
}

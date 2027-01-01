import type { ReactNode } from 'react'
import { ChevronRight, CodeXml, MessageSquare, PanelLeft } from 'lucide-react'
import { ChatNotes } from './ChatNotes'
import type { Document, Entry } from '../api'
import { InsertTools } from '../editor/insert/InsertTools'
import { leaveOpenFile, setFullBar, useOpenFile } from '../editor/parts/fullView'
import type { EditorRef } from '../editor/types'
import type { Vault } from '../sync/types'
import { useKeys } from '../ui/commands'
import { headerLabel, label } from '../vault/titles'
import { PageMenu } from './PageMenu'
import type { Panels } from './usePanels'
import type { Screen } from './useScreen'

/**
 * The bar above the page: where it is in the vault, and what the note needs right now. All
 * other things to do with a page are in its menu. A file that covers the note has its name
 * after that of the note, and its own tools in place of those of the note. With a chat beside
 * the page, all that was opened from it is there in a row, once that is more than one.
 */
export function TopBar({
  item,
  doc,
  vault,
  editor,
  panels,
  screen,
  source,
  spelling,
  comments,
  unsent,
  toggleSource,
  reveal,
  editTitle,
  showHistory,
  open,
  chat,
  notes = [],
  openNote,
  leaveNote,
  children,
}: {
  // The file of the page, and its note when it is open.
  item?: Entry
  doc: Document | null
  vault: Vault
  editor: EditorRef
  panels: Panels
  screen: Screen
  // The note shows its Markdown.
  source: boolean
  // Notes are checked, unless they say otherwise.
  spelling: boolean
  // Comments are on.
  comments: boolean
  // How many comments are written and not sent.
  unsent: number
  toggleSource: () => void
  // Shows a file or folder in the tree.
  reveal: (path: string) => void
  editTitle: () => void
  showHistory: () => void
  open: (id: string) => Promise<boolean>
  // A chat has the page. It draws its title in the breadcrumbs and its tools on the right.
  chat?: {
    subject?: Entry
    crumb: (place: HTMLElement | null) => void
    tools: (place: HTMLElement | null) => void
  }
  // What was opened from the chat beside the page.
  notes?: Entry[]
  openNote: (id: string) => void
  // Takes one out of the row.
  leaveNote: (id: string) => void
  // What goes on elsewhere, before the tools.
  children?: ReactNode
}) {
  const { titled } = useKeys()
  const file = item?.deleted ? undefined : item
  const subject = chat?.subject && !chat.subject.deleted ? chat.subject : undefined
  const folders = file
    ? file.path.split('/').slice(0, -1)
    : subject
      ? subject.path.split('/').slice(0, -1)
      : []
  const covering = useOpenFile()?.id
  const over = covering && doc ? vault.entries.find(({ id }) => id === covering) : undefined
  const threads = (comments && doc?.threads) || []
  // As many as the panel lists.
  const waiting = threads.filter(({ status }) => status !== 'resolved').length + (comments ? unsent : 0)
  const showsComments = comments && panels.side === 'Comments'
  const commentsHere = !over && (waiting > 0 || showsComments)
  const ofNote = !!doc && !over
  const title = file && (
    <button
      className="file-title"
      title={over ? 'Back to the note' : doc ? 'Edit title' : 'Reveal in tree'}
      onClick={() => (over ? leaveOpenFile() : doc ? editTitle() : reveal(file.path))}
    >
      {headerLabel(file)}
    </button>
  )
  const menu = file && (
    <PageMenu
      file={file}
      doc={doc}
      vault={vault}
      editor={editor}
      panels={panels}
      source={source}
      toggleSource={toggleSource}
      spelling={spelling}
      // The button for them is gone, but they can be read and opened again.
      comments={!commentsHere && (threads.length > 0 || waiting > 0)}
      touch={screen.touch}
      showHistory={showHistory}
      open={open}
    />
  )
  const inRow = !over && notes.length > 1 && notes.some(({ id }) => id === file?.id)
  return (
    <header className="topbar">
      {/* The tree of a small screen covers it, so nothing there has to move. */}
      {(screen.small || !panels.tree) && (
        <button
          className="icon"
          title={titled('Open sidebar', 'sidebar')}
          aria-label="Open sidebar"
          aria-expanded={panels.tree}
          onClick={() => {
            panels.showTree(!panels.tree)
            // This button goes when the tree is beside the page.
            if (!screen.small && !screen.touch) editor.current?.focus()
          }}
        >
          <PanelLeft />
        </button>
      )}
      {inRow ? (
        <ChatNotes notes={notes} active={file!.id} open={openNote} leave={leaveNote}>
          {title}
          {menu}
        </ChatNotes>
      ) : (
        <div className={chat || over ? 'crumbs has-more' : 'crumbs'}>
          {folders.map((name, i) => (
            <span key={i} className="folder-crumb">
              <button onClick={() => reveal(folders.slice(0, i + 1).join('/'))}>{name}</button>
              <ChevronRight size={13} />
            </span>
          ))}
          {chat ? (
            <>
              {subject?.kind === 'note' && (
                <span>
                  <button
                    className="file-title"
                    title="Back to the note"
                    onClick={() => void open(subject.id)}
                  >
                    {headerLabel(subject)}
                  </button>
                  <ChevronRight size={13} />
                </span>
              )}
              <div className="chat-crumb" ref={chat.crumb} />
            </>
          ) : over ? (
            <>
              <span>
                {title}
                {menu}
                <ChevronRight size={13} />
              </span>
              <div className="file-over" title={label(over)}>
                {headerLabel(over)}
              </div>
            </>
          ) : (
            <>
              {title}
              {menu}
            </>
          )}
        </div>
      )}
      {children}
      {chat && <div className="chat-tools" ref={chat.tools} />}
      {/* "/" is an ordinary character in the Markdown. */}
      {ofNote && source && <InsertTools editor={editor} />}
      {ofNote && (source || commentsHere) && (
        <div className="page-tools" role="group" aria-label="Note tools">
          {source && (
            <button
              className="icon"
              aria-pressed
              aria-label="Switch to Live Preview"
              title={titled('Switch to Live Preview', 'source')}
              onClick={toggleSource}
            >
              <CodeXml />
            </button>
          )}
          {commentsHere && (
            <button
              className="icon"
              aria-pressed={showsComments}
              aria-label={waiting ? `Comments (${waiting})` : 'Comments'}
              title="Comments"
              onClick={() => panels.showSide(showsComments ? null : 'Comments')}
            >
              <MessageSquare />
              {waiting > 0 && <span>{waiting}</span>}
            </button>
          )}
        </div>
      )}
      <div className="full-bar" ref={setFullBar} />
    </header>
  )
}

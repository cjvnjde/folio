import type { ReactNode } from 'react'
import { ChevronRight, CodeXml, MessageSquare, PanelLeft } from 'lucide-react'
import type { Document, Entry } from '../api'
import { InsertTools } from '../editor/insert/InsertTools'
import { leaveOpenFile, setFullBar, useOpenFile } from '../editor/parts/fullView'
import type { EditorRef } from '../editor/types'
import type { Vault } from '../sync/types'
import { useKeys } from '../ui/commands'
import { canvasPath } from '../vault/fileTypes'
import { label } from '../vault/titles'
import { PageMenu } from './PageMenu'
import type { Panels } from './usePanels'
import type { Screen } from './useScreen'

/**
 * The bar above the page: where it is in the vault, and what the note needs right now. All
 * other things to do with a page are in its menu. A file that covers the note has its name
 * after that of the note, and its own tools in place of those of the note.
 */
export function TopBar({
  item,
  doc,
  vault,
  editor,
  panels,
  screen,
  source,
  comments,
  unsent,
  toggleSource,
  reveal,
  editTitle,
  showHistory,
  open,
  chat,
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
  // A chat has the page. It draws its name and its buttons here.
  chat?: (place: HTMLElement | null) => void
  // What goes on elsewhere, before the tools.
  children?: ReactNode
}) {
  const { titled } = useKeys()
  const file = item?.deleted ? undefined : item
  const folders = file ? file.path.split('/').slice(0, -1) : []
  const covering = useOpenFile()?.id
  const over = covering && doc ? vault.entries.find(({ id }) => id === covering) : undefined
  const threads = (comments && doc?.threads) || []
  // As many as the panel lists.
  const waiting = threads.filter(({ status }) => status !== 'resolved').length + (comments ? unsent : 0)
  const showsComments = comments && panels.side === 'Comments'
  const commentsHere = !over && (waiting > 0 || showsComments)
  const ofNote = !!doc && !over
  const name = file && (
    <>
      <button
        className="file-title"
        title={over ? 'Back to the note' : doc ? 'Edit title' : 'Reveal in tree'}
        onClick={() => (over ? leaveOpenFile() : doc ? editTitle() : reveal(file.path))}
      >
        {label(file)}
      </button>
      <PageMenu
        doc={doc}
        vault={vault}
        editor={editor}
        panels={panels}
        source={source}
        toggleSource={toggleSource}
        // The button for them is gone, but they can be read and opened again.
        comments={!commentsHere && (threads.length > 0 || waiting > 0)}
        touch={screen.touch}
        showHistory={showHistory}
        open={open}
      />
    </>
  )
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
      {chat && <div className="chat-bar" ref={chat} />}
      <div className="crumbs">
        {folders.map((name, i) => (
          <span key={i}>
            <button onClick={() => reveal(folders.slice(0, i + 1).join('/'))}>{name}</button>
            <ChevronRight size={13} />
          </span>
        ))}
        {over ? (
          <>
            <span>
              {name}
              <ChevronRight size={13} />
            </span>
            <div className="file-over" title={label(over)}>
              {label(over).replace(canvasPath, '')}
            </div>
          </>
        ) : (
          name
        )}
      </div>
      {children}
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

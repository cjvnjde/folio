import type { ReactNode } from 'react'
import { ChevronRight, CodeXml, History, Link2, MessageSquare, PanelLeft, WrapText } from 'lucide-react'
import type { Document, Entry } from '../api'
import { InsertTools } from '../editor/InsertTools'
import type { EditorRef } from '../editor/types'
import type { Vault } from '../sync/types'
import { keys } from '../ui/shortcuts'
import { label } from '../vault/titles'
import { PageMenu } from './PageMenu'
import { panelTitle } from './panels'
import type { Panels } from './usePanels'
import type { Screen } from './useScreen'

const reviewTools = [
  { kind: 'Backlinks', Icon: Link2 },
  { kind: 'History', Icon: History },
  { kind: 'Comments', Icon: MessageSquare },
] as const
export type ReviewTool = (typeof reviewTools)[number]

/** The bar above the page: where it is in the vault, and what to do with it. */
export function TopBar({
  item,
  doc,
  vault,
  editor,
  panels,
  screen,
  source,
  comments,
  toggleSource,
  reveal,
  editTitle,
  showHistory,
  open,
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
  toggleSource: () => void
  // Shows a file or folder in the tree.
  reveal: (path: string) => void
  editTitle: () => void
  showHistory: () => void
  open: (id: string) => Promise<boolean>
  // What goes on elsewhere, before the tools.
  children?: ReactNode
}) {
  const file = item?.deleted ? undefined : item
  const folders = file ? file.path.split('/').slice(0, -1) : []
  const tools = reviewTools.filter(({ kind }) => kind !== 'Comments' || comments)
  // A phone's top bar has no room for all of them.
  const inMenu = screen.phone ? tools.filter(({ kind }) => kind !== 'Comments') : []
  return (
    <header className="topbar">
      {/* The tree of a small screen covers it, so nothing there has to move. */}
      {(screen.small || !panels.tree) && (
        <button
          className="icon"
          title="Toggle sidebar"
          aria-expanded={panels.tree}
          onClick={() => panels.showTree(!panels.tree)}
        >
          <PanelLeft />
        </button>
      )}
      <div className="crumbs">
        {folders.map((name, i) => (
          <span key={i}>
            <button onClick={() => reveal(folders.slice(0, i + 1).join('/'))}>{name}</button>
            <ChevronRight size={13} />
          </span>
        ))}
        {file && (
          <>
            <button
              className="file-title"
              title={doc ? 'Edit page title' : 'Reveal in tree'}
              onClick={() => (doc ? editTitle() : reveal(file.path))}
            >
              {label(file)}
            </button>
            <PageMenu
              doc={doc}
              vault={vault}
              editor={editor}
              panels={panels}
              tools={inMenu}
              touch={screen.touch}
              showHistory={showHistory}
              open={open}
            />
          </>
        )}
      </div>
      {children}
      {doc && (
        <>
          <InsertTools editor={editor} />
          <div className="page-tools" role="group" aria-label="Page tools">
            <button
              className="icon"
              aria-pressed={source}
              aria-label={source ? 'Switch to Live Preview' : 'Switch to Source'}
              title={`Switch to ${source ? 'Live Preview' : 'Source'} (${keys('Mod-e')})`}
              onClick={toggleSource}
            >
              {source ? <CodeXml /> : <WrapText />}
            </button>
            {tools
              .filter((tool) => !inMenu.includes(tool))
              .map(({ kind, Icon }) => (
                <button
                  key={kind}
                  className="icon"
                  aria-pressed={panels.side === kind}
                  aria-label={panelTitle(kind)}
                  title={panelTitle(kind)}
                  onClick={() => panels.showSide(panels.side === kind ? null : kind)}
                >
                  <Icon />
                </button>
              ))}
          </div>
        </>
      )}
    </header>
  )
}

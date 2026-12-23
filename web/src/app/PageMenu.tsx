import { Menu } from '@base-ui/react/menu'
import {
  ChevronDown,
  ClipboardCopy,
  Download,
  FolderArchive,
  History,
  LayoutTemplate,
  ListTree,
  Search,
} from 'lucide-react'
import { zipPath, type Document } from '../api'
import type { EditorRef } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { saveFile } from '../lib/saveFile'
import type { Vault } from '../sync/types'
import { copyText } from '../ui/clipboard'
import { MenuPopup } from '../ui/MenuPopup'
import { notify } from '../ui/Toasts'
import { availableName, basename } from '../vault/paths'
import { saveNote } from '../vault/saveNote'
import { isTemplate, relocate, templateFolder } from '../vault/templates'
import { panelTitle } from './panels'
import type { ReviewTool } from './TopBar'
import type { Panels } from './usePanels'

/** The menu beside the name of the page. */
export function PageMenu({
  doc,
  vault,
  editor,
  panels,
  tools,
  touch,
  showHistory,
  open,
}: {
  // Null for an attachment.
  doc: Document | null
  vault: Vault
  editor: EditorRef
  panels: Panels
  // Panels without a button in the top bar.
  tools: ReviewTool[]
  touch: boolean
  showHistory: () => void
  open: (id: string) => Promise<boolean>
}) {
  const text = (doc: Document) => editor.current?.getText() ?? doc.text

  async function saveZip({ id, path }: Document) {
    try {
      // The server makes the archive, so it needs the latest changes first.
      await vault.sync()
      saveFile(basename(path).replace(/\.md$/i, '.zip'), zipPath(id))
    } catch (error) {
      notify(errorMessage(error))
    }
  }

  async function saveTemplate(doc: Document) {
    const path = availableName(vault.entries, templateFolder(vault.entries), basename(doc.path))
    try {
      const entry = await vault.create(path, 'note', relocate(text(doc), doc.path, path))
      await open(entry.id)
      notify('Saved as a template. Write {{Where to?}} for a blank to fill in.')
    } catch (error) {
      notify(errorMessage(error))
    }
  }

  return (
    <Menu.Root>
      <Menu.Trigger className="icon" aria-label="Page actions" title="Page actions">
        <ChevronDown />
      </Menu.Trigger>
      <MenuPopup label="Page actions" align="start">
        {doc ? (
          <>
            <Menu.Item onClick={() => panels.showOutline(!panels.outline)}>
              <ListTree /> {panels.outline ? 'Hide contents' : 'Show contents'}
            </Menu.Item>
            {tools.map(({ kind, Icon }) => (
              <Menu.Item key={kind} onClick={() => panels.showSide(kind)}>
                <Icon /> {panelTitle(kind)}
              </Menu.Item>
            ))}
            {/* Elsewhere it has a shortcut and is in the editor's menu. */}
            {touch && (
              <Menu.Item onClick={() => editor.current?.find()}>
                <Search /> Find in note
              </Menu.Item>
            )}
            <Menu.Separator />
            <Menu.Item onClick={() => void copyText(text(doc), notify)}>
              <ClipboardCopy /> Copy as Markdown
            </Menu.Item>
            <Menu.Item onClick={() => saveNote(doc.path, text(doc))}>
              <Download /> Download Markdown
            </Menu.Item>
            <Menu.Item disabled={!vault.online || vault.expired} onClick={() => void saveZip(doc)}>
              <FolderArchive /> Download ZIP
            </Menu.Item>
            {!isTemplate(doc.path) && (
              <Menu.Item onClick={() => void saveTemplate(doc)}>
                <LayoutTemplate /> Save as template
              </Menu.Item>
            )}
          </>
        ) : (
          // An attachment has no history button in the page tools.
          <Menu.Item onClick={showHistory}>
            <History /> Version history
          </Menu.Item>
        )}
      </MenuPopup>
    </Menu.Root>
  )
}

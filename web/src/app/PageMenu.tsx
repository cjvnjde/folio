import { Menu } from '@base-ui/react/menu'
import {
  Check,
  ClipboardCopy,
  CodeXml,
  Download,
  FileDown,
  Folder,
  FolderArchive,
  History,
  LayoutTemplate,
  Link2,
  ListTree,
  MessageSquare,
  MoreHorizontal,
  Search,
  SpellCheck,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { zipPath, type Document, type Entry } from '../api'
import { fullKind } from '../editor/full/openFile'
import { saveAsset } from '../editor/media/asset'
import type { EditorRef } from '../editor/types'
import { demo } from '../lib/demo'
import { errorMessage } from '../lib/errors'
import { saveFile } from '../lib/saveFile'
import { moveToTrash } from '../navigation/files'
import type { Vault } from '../sync/types'
import { copyText } from '../ui/clipboard'
import { MenuPopup, MenuRoot } from '../ui/MenuPopup'
import { useKeys } from '../ui/commands'
import { notify } from '../ui/Toasts'

import { availableName, basename, dirname } from '../vault/paths'
import { useNoteSpelling } from '../sync/noteSpelling'
import { saveNote } from '../vault/saveNote'
import { isTemplate, relocate, templateFolder } from '../vault/templates'

import { exportPdf } from './exportPdf'
import { panelTitle, type RightPanel } from './panels'
import type { Panels } from './usePanels'

/** Something around the note that is either on or off. */
function Toggle({
  Icon,
  label,
  shortcut,
  on,
  set,
}: {
  Icon: LucideIcon
  label: string
  shortcut?: string
  on: boolean
  set: (on: boolean) => void
}) {
  return (
    <Menu.CheckboxItem checked={on} onCheckedChange={set} closeOnClick>
      <Icon /> {label}
      {shortcut && <kbd>{shortcut}</kbd>}
      <Menu.CheckboxItemIndicator>
        <Check />
      </Menu.CheckboxItemIndicator>
    </Menu.CheckboxItem>
  )
}

/** Whether the spelling of this note is checked, kept in app state rather than Markdown. */
function SpellingToggle({ id }: { id: string }) {
  const [on, set] = useNoteSpelling(id)
  return <Toggle Icon={SpellCheck} label="Check spelling" on={on} set={set} />
}

/** The menu beside the name of the page. */
export function PageMenu({
  file,
  doc,
  vault,
  editor,
  panels,
  source,
  toggleSource,
  spelling,
  comments,
  touch,
  showHistory,
  open,
  reveal,
}: {
  file: Entry
  // Null for an attachment.
  doc: Document | null
  vault: Vault
  editor: EditorRef
  panels: Panels
  // The note shows its Markdown.
  source: boolean
  toggleSource: () => void
  // Notes are checked, unless they say otherwise.
  spelling: boolean
  // It has comments, and the top bar has no button for them.
  comments: boolean
  touch: boolean
  showHistory: () => void
  open: (id: string) => Promise<boolean>
  reveal?: (path: string) => void
}) {
  const { shown } = useKeys()
  const name = doc ? 'Note actions' : 'File actions'
  const folder = dirname(file.path)
  const text = (doc: Document) => editor.current?.getText() ?? doc.text
  const side = (kind: RightPanel, Icon: LucideIcon) => (
    <Toggle
      Icon={Icon}
      label={panelTitle(kind)}
      on={panels.side === kind}
      set={(on) => panels.showSide(on ? kind : null)}
    />
  )

  async function saveZip({ id, path }: Document) {
    try {
      // The server makes the archive, so it needs the latest changes first.
      await vault.sync()
      saveFile(basename(path).replace(/\.md$/i, '.zip'), zipPath(id))
    } catch (error) {
      notify(errorMessage(error))
    }
  }

  async function download() {
    try {
      // With what was changed a moment ago.
      await vault.flush()
      saveAsset(basename(file.path), await vault.assetURL(file.id))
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
    <MenuRoot>
      <Menu.Trigger className="icon" aria-label={name} title={name}>
        <MoreHorizontal />
      </Menu.Trigger>
      <MenuPopup label={name} align="end">
        {reveal && (
          <>
            <Menu.Item
              className="menu-location"
              title="Reveal in sidebar"
              onClick={() => reveal(folder || file.path)}
            >
              <Folder />
              <span>{folder || 'Vault root'}</span>
            </Menu.Item>
            <Menu.Separator />
          </>
        )}
        {doc ? (
          <>
            <Toggle Icon={ListTree} label="Contents" on={panels.outline} set={panels.showOutline} />
            {side('Backlinks', Link2)}
            {side('History', History)}
            {comments && side('Comments', MessageSquare)}
            <Toggle
              Icon={CodeXml}
              label="Source"
              shortcut={touch ? undefined : shown('source')}
              on={source}
              set={toggleSource}
            />
            {spelling && <SpellingToggle id={doc.id} />}
            {/* Elsewhere it has a shortcut and is in the editor's menu. */}
            {touch && (
              <Menu.Item onClick={() => editor.current?.find()}>
                <Search /> Find in note
              </Menu.Item>
            )}
            <Menu.Separator />
            <Menu.Item onClick={() => void copyText(text(doc), notify, 'Note copied')}>
              <ClipboardCopy /> Copy as Markdown
            </Menu.Item>
            <Menu.Item onClick={() => saveNote(doc.path, text(doc))}>
              <Download /> Download Markdown
            </Menu.Item>
            <Menu.Item onClick={() => void exportPdf({ ...doc, text: text(doc) }, vault, touch)}>
              <FileDown /> Export as PDF
            </Menu.Item>
            {/* The server makes it. */}
            {!demo && (
              <Menu.Item disabled={!vault.online || vault.expired} onClick={() => void saveZip(doc)}>
                <FolderArchive /> Download ZIP
              </Menu.Item>
            )}
            {!isTemplate(doc.path) && (
              <Menu.Item onClick={() => void saveTemplate(doc)}>
                <LayoutTemplate /> Save as template
              </Menu.Item>
            )}
          </>
        ) : (
          <>
            <Menu.Item onClick={showHistory}>
              <History /> Version history
            </Menu.Item>
            {/* The page of a picture or a sound has a button for it. */}
            {fullKind(file) && (
              <Menu.Item onClick={() => void download()}>
                <Download /> Download
              </Menu.Item>
            )}
          </>
        )}
        <Menu.Separator />
        <Menu.Item className="danger" onClick={() => void moveToTrash(vault, [file], notify)}>
          <Trash2 /> Move to trash
        </Menu.Item>
      </MenuPopup>
    </MenuRoot>
  )
}

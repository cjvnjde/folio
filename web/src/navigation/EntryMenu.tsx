import { ContextMenu } from '@base-ui/react/context-menu'
import { ClipboardCopy, Copy, Download, FilePlus2, FolderPlus, Link, Pencil, Trash2 } from 'lucide-react'
import type { Entry } from '../api'
import type { FileActions } from './useFileActions'

/** The items of the menu over the tree, for one entry or for all that are picked. */
export function EntryMenu({ entries, actions }: { entries: Entry[]; actions: FileActions }) {
  if (entries.length > 1)
    return (
      <>
        <ContextMenu.Item onClick={() => actions.copyPaths(entries)}>
          <ClipboardCopy size={16} /> Copy paths
        </ContextMenu.Item>
        <ContextMenu.Separator />
        <ContextMenu.Item className="danger" onClick={() => actions.trash(entries)}>
          <Trash2 size={16} /> Move {entries.length} items to trash
        </ContextMenu.Item>
      </>
    )
  const [entry] = entries
  return (
    <>
      {entry.kind === 'folder' && (
        <>
          <ContextMenu.Item onClick={() => actions.create('note', entry.path)}>
            <FilePlus2 size={16} /> New note
          </ContextMenu.Item>
          <ContextMenu.Item onClick={() => actions.create('folder', entry.path)}>
            <FolderPlus size={16} /> New folder
          </ContextMenu.Item>
          <ContextMenu.Separator />
        </>
      )}
      {/* Drag an item to move it. */}
      <ContextMenu.Item onClick={() => actions.rename(entry)}>
        <Pencil size={16} /> Rename<kbd>F2</kbd>
      </ContextMenu.Item>
      <ContextMenu.Item onClick={() => actions.duplicate(entry)}>
        <Copy size={16} /> Duplicate
      </ContextMenu.Item>
      <ContextMenu.Item onClick={() => actions.copyPaths([entry])}>
        <ClipboardCopy size={16} /> Copy path
      </ContextMenu.Item>
      {entry.kind === 'note' && (
        <>
          <ContextMenu.Item onClick={() => actions.copyLink(entry)}>
            <Link size={16} /> Copy link
          </ContextMenu.Item>
          <ContextMenu.Item onClick={() => actions.download(entry)}>
            <Download size={16} /> Download Markdown
          </ContextMenu.Item>
        </>
      )}
      <ContextMenu.Separator />
      <ContextMenu.Item className="danger" onClick={() => actions.trash([entry])}>
        <Trash2 size={16} /> Move to trash
      </ContextMenu.Item>
    </>
  )
}

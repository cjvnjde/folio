import { ContextMenu } from '@base-ui/react/context-menu'
import {
  ArrowUpRight,
  ClipboardCopy,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FileX,
  Focus,
  FolderDot,
  FolderPlus,
  Link,
  MessageSquarePlus,
  NotebookText,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react'
import type { Entry } from '../api'
import { projectPath } from '../vault/projects'
import { label } from '../vault/titles'
import type { Tree } from './tree'
import type { FileActions } from './useFileActions'

/** The items of the menu over a list of files, for one entry or for all that are picked. */
export function EntryMenu({
  entries,
  projects,
  hidden,
  pinned,
  focusedId,
  purpose,
  actions,
}: {
  entries: Entry[]
  pinned: ReadonlySet<string>
  /** The folder currently focused as the tree root, if any. */
  focusedId?: string
  /** What the entry is for, on a touchscreen: a finger can't rest on its row to see it. */
  purpose?: string
  actions: FileActions
} & Pick<Tree, 'projects' | 'hidden'>) {
  const unpin = entries.every(({ id }) => pinned.has(id))
  const pin = (
    <ContextMenu.Item onClick={() => actions.pin(entries, !unpin)}>
      {unpin ? <PinOff size={16} /> : <Pin size={16} />}
      {unpin ? 'Unpin' : 'Pin'}
      {entries.length > 1 && ` ${entries.length} items`}
    </ContextMenu.Item>
  )
  if (entries.length > 1) {
    const by = [...new Set(entries.map(({ id }) => hidden.get(id)?.by))]
    const unhide = !by.includes(undefined)
    return (
      <>
        <ContextMenu.Item onClick={() => actions.copyPaths(entries)}>
          <ClipboardCopy size={16} /> Copy paths
        </ContextMenu.Item>
        <ContextMenu.Separator />
        {pin}
        <ContextMenu.Item onClick={() => actions.hide(entries, !unhide)}>
          {unhide ? <Eye size={16} /> : <EyeOff size={16} />}
          {!unhide
            ? `Hide ${entries.length} items`
            : `Unhide ${by.length > 1 ? `${by.length} items` : `“${label(by[0]!)}”`}`}
        </ContextMenu.Item>
        <ContextMenu.Item className="danger" onClick={() => actions.trash(entries)}>
          <Trash2 size={16} /> Move {entries.length} items to trash
        </ContextMenu.Item>
      </>
    )
  }
  const [entry] = entries
  const by = hidden.get(entry.id)?.by
  const project = projects.get(entry.path)
  const newProject = entry.kind === 'folder' && !project && projectPath(entry.path)
  return (
    <>
      {purpose && (
        <p className="fn-purpose-line" dir="auto">
          {purpose}
        </p>
      )}
      {entry.kind === 'folder' && (
        <>
          {actions.newChat && (
            <ContextMenu.Item onClick={() => actions.newChat!(entry)}>
              <MessageSquarePlus size={16} /> New chat
            </ContextMenu.Item>
          )}
          <ContextMenu.Item onClick={() => actions.create('note', entry.path)}>
            <FilePlus2 size={16} /> New note
          </ContextMenu.Item>
          <ContextMenu.Item onClick={() => actions.create('folder', entry.path)}>
            <FolderPlus size={16} /> New folder
          </ContextMenu.Item>
          {focusedId !== entry.id && (
            <ContextMenu.Item onClick={() => actions.focus(entry)}>
              <Focus size={16} /> Focus folder
            </ContextMenu.Item>
          )}
          {project && (
            <ContextMenu.Item onClick={() => actions.open(project)}>
              <NotebookText size={16} /> Open project note
            </ContextMenu.Item>
          )}
          {newProject && (
            <ContextMenu.Item onClick={() => actions.makeProject(newProject)}>
              <FolderDot size={16} /> Make a project
            </ContextMenu.Item>
          )}
          <ContextMenu.Separator />
        </>
      )}
      {entry.kind !== 'folder' && actions.openTab && (
        <>
          <ContextMenu.Item onClick={() => actions.openTab!(entry)}>
            <ArrowUpRight size={16} /> Open in new tab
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
      {pin}
      <ContextMenu.Item onClick={() => actions.hide([entry], !by)}>
        {by ? <Eye size={16} /> : <EyeOff size={16} />}
        {/* A file in a hidden folder shows again together with that folder. */}
        {!by ? 'Hide' : by.id === entry.id ? 'Unhide' : `Unhide “${label(by)}”`}
      </ContextMenu.Item>
      {/* The note mostly has no row with a menu of its own. */}
      {project && (
        <ContextMenu.Item className="danger" onClick={() => actions.trash([project])}>
          <FileX size={16} /> Remove project note
        </ContextMenu.Item>
      )}
      <ContextMenu.Item className="danger" onClick={() => actions.trash([entry])}>
        <Trash2 size={16} /> Move to trash
      </ContextMenu.Item>
    </>
  )
}

import { ContextMenu } from '@base-ui/react/context-menu'
import {
  ClipboardCopy,
  Copy,
  Download,
  FilePlus2,
  FileX,
  FolderDot,
  FolderPlus,
  Link,
  NotebookText,
  Pencil,
  Trash2,
} from 'lucide-react'
import type { Entry } from '../api'
import { projectPath } from '../vault/projects'
import type { Tree } from './tree'
import type { FileActions } from './useFileActions'

/** The items of the menu over the tree, for one entry or for all that are picked. */
export function EntryMenu({
  entries,
  projects,
  actions,
}: { entries: Entry[]; actions: FileActions } & Pick<Tree, 'projects'>) {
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
  const project = projects.get(entry.path)
  const newProject = entry.kind === 'folder' && !project && projectPath(entry.path)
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
      {/* The note has no row with a menu of its own. */}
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

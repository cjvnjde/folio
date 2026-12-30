import { useMemo } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Folder, FolderDot, NotebookText } from 'lucide-react'
import type { Entry } from '../api'
import { pageImage, type PictureSource } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import { Popup } from '../ui/Popup'
import { dirname } from '../vault/paths'
import { projectPath, projectsAround } from '../vault/projects'
import { label, splitTitle } from '../vault/titles'
import type { AssistantProps } from './types'

/** The icon of a folder: its project note's picture or emoji, or a folder glyph. */
export function folderIcon(folder: Entry, entries: Entry[], vault: PictureSource, size = 16) {
  const paths = new Map(entries.filter((entry) => !entry.deleted).map((entry) => [entry.path, entry]))
  const projects = projectsAround(entries, folder.path)
  const ownProject = projects.find((entry) => dirname(entry.path) === folder.path)
  const emoji = ownProject ? splitTitle(label(ownProject)).icon : ''
  return ownProject ? (
    pageImage(paths, ownProject, vault) || emoji || <FolderDot size={size} />
  ) : (
    <Folder size={size} />
  )
}

/**
 * The folder segment of a folder chat's breadcrumb header. Opens a quiet menu with the
 * folder's active Project.md chain and a shortcut to reveal the folder in the tree.
 */
export function FolderContextMenu({
  folder,
  options,
  menu,
}: {
  folder: Entry
  options: AssistantProps
  menu: { side: 'top' | 'bottom'; refocus: () => void; onOpenChange: (open: boolean) => void }
}) {
  const { vault, openBeside, revealFolder, onError } = options
  const projects = useMemo(() => projectsAround(vault.entries, folder.path), [vault.entries, folder.path])
  const ownProject = projects.find((entry) => dirname(entry.path) === folder.path)
  const newProject = !ownProject ? projectPath(folder.path) : undefined
  const title = label(folder)
  const glyph = useMemo(() => folderIcon(folder, vault.entries, vault, 15), [folder, vault])

  async function makeProject() {
    if (!newProject) return
    try {
      const created = await vault.create(newProject, 'note', '')
      openBeside(created.id)
    } catch (error) {
      onError(errorMessage(error))
    }
  }

  return (
    <div className="ai-folder-crumb-home">
      <Popup
        {...menu}
        label={`Folder ${title}`}
        title={folder.path}
        align="start"
        trigger={
          <>
            <span className="ai-folder-glyph" aria-hidden="true">
              {glyph}
            </span>
            <span>{title}</span>
          </>
        }
      >
        <div className="ai-folder-heading">{folder.path}/</div>
        {projects.map((project) => (
          <Menu.Item key={project.id} onClick={() => openBeside(project.id)}>
            <NotebookText size={16} /> <span>{project.path}</span>
          </Menu.Item>
        ))}
        {newProject && (
          <Menu.Item onClick={() => void makeProject()}>
            <FolderDot size={16} /> Make a project
          </Menu.Item>
        )}
        {revealFolder && (
          <>
            <Menu.Separator />
            <Menu.Item onClick={() => revealFolder(folder.path)}>
              <Folder size={16} /> Reveal in tree
            </Menu.Item>
          </>
        )}
      </Popup>
    </div>
  )
}

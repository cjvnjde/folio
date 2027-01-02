import { Menu } from '@base-ui/react/menu'
import { ArrowLeft, ChevronRight, Folder, House, NotebookText, X } from 'lucide-react'
import type { Entry } from '../api'
import { IconImage, type PictureSource } from '../icons/pageIcons'
import { MenuPopup, MenuRoot } from '../ui/MenuPopup'
import { label } from '../vault/titles'
import { presentation } from './tree'

/**
 * Sticky scope header shown above the file tree when focused into a folder:
 * compact ancestor trail (with an overflow menu for skipped middle folders),
 * back-one-level button, focused folder title, project note link, and exit.
 */
export function ScopeHeader({
  vaultName,
  ancestors,
  project,
  image,
  vault,
  activeProject,
  dropTarget,
  onFocus,
  onOpenProject,
}: {
  vaultName: string
  /** Ancestor chain from outermost folder down to the focused folder, inclusive. */
  ancestors: Entry[]
  project?: Entry
  image?: Entry
  vault: PictureSource
  activeProject: boolean
  /** Path currently targeted by a tree drag, if any ('' for vault root). */
  dropTarget?: string
  onFocus: (folderId: string) => void
  onOpenProject: (id: string) => void
}) {
  const current = ancestors.at(-1)
  if (!current) return null
  const parents = ancestors.slice(0, -1)
  const middle = parents.length > 1 ? parents.slice(0, -1) : []
  const immediateParent = parents.at(-1)
  const { title, icon, Glyph } = presentation(current, true, project)
  const upLabel = immediateParent ? `Up to ${label(immediateParent)}` : `Back to ${vaultName}`

  return (
    <div className="fn-scope-bar" role="region" aria-label="Focused folder">
      <nav className="fn-scope-trail" aria-label="Folder path">
        <button
          type="button"
          className="fn-crumb-btn"
          data-drop-folder=""
          data-target={dropTarget === '' || undefined}
          title={`Back to ${vaultName}`}
          onClick={() => onFocus('')}
        >
          <House size={12} aria-hidden="true" />
          <span>{vaultName}</span>
        </button>
        {middle.length > 0 && (
          <>
            <ChevronRight size={11} className="fn-crumb-sep" aria-hidden="true" />
            <MenuRoot>
              <Menu.Trigger className="fn-crumb-ellipsis" aria-label="Parent folders" title="Parent folders">
                …
              </Menu.Trigger>
              <MenuPopup label="Parent folders" align="start">
                {middle.map((folder) => (
                  <Menu.Item key={folder.id} onClick={() => onFocus(folder.id)}>
                    <Folder size={15} />
                    <span className="fn-crumb-menu-label">{label(folder)}</span>
                  </Menu.Item>
                ))}
              </MenuPopup>
            </MenuRoot>
          </>
        )}
        {immediateParent && (
          <>
            <ChevronRight size={11} className="fn-crumb-sep" aria-hidden="true" />
            <button
              type="button"
              className="fn-crumb-btn"
              data-drop-folder={immediateParent.path}
              data-target={dropTarget === immediateParent.path || undefined}
              title={label(immediateParent)}
              onClick={() => onFocus(immediateParent.id)}
            >
              <span>{label(immediateParent)}</span>
            </button>
          </>
        )}
      </nav>
      <div className="fn-scope-current">
        <button
          type="button"
          className="icon fn-scope-back"
          data-drop-folder={immediateParent?.path ?? ''}
          data-target={
            immediateParent
              ? dropTarget === immediateParent.path || undefined
              : dropTarget === '' || undefined
          }
          aria-label={upLabel}
          title={`${upLabel} (Alt+←)`}
          onClick={() => onFocus(immediateParent?.id ?? '')}
        >
          <ArrowLeft size={14} />
        </button>
        <div className="fn-scope-name" title={current.path}>
          <span className="fn-glyph" aria-hidden="true">
            {image ? <IconImage key={image.id} asset={image} vault={vault} /> : icon || <Glyph size={15} />}
          </span>
          <span className="fn-scope-title-text">{title}</span>
        </div>
        {(project || immediateParent) && (
          <div className="fn-scope-actions">
            {project && (
              <button
                type="button"
                className="icon"
                aria-label={`Project note of ${title}`}
                aria-pressed={activeProject || undefined}
                title="Project note"
                onClick={() => onOpenProject(project.id)}
              >
                <NotebookText size={14} />
              </button>
            )}
            {immediateParent && (
              <button
                type="button"
                className="icon"
                aria-label="Show all files"
                title="Show all files"
                onClick={() => onFocus('')}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

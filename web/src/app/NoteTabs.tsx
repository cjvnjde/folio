import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { Drawer } from '@base-ui/react/drawer'
import { Tooltip } from '@base-ui/react/tooltip'
import { ArrowRightToLine, CircleX, File, FileText, Folder, X } from 'lucide-react'
import type { Entry } from '../api'
import { IconImage, iconPicture, type PictureSource } from '../icons/pageIcons'
import { BackCloses } from '../ui/BackCloses'
import { ContextBackdrop } from '../ui/ContextBackdrop'
import { hideTitle, whileResting } from '../ui/rest'
import { useSideways } from '../ui/useSideways'
import { basename, dirname } from '../vault/paths'
import { headerLabel, splitTitle } from '../vault/titles'

export interface NoteTabsProps {
  tabs: Entry[]
  active: string
  entries: Entry[]
  vault: PictureSource
  small: boolean
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onCloseOthers: (id: string) => void
  onCloseRight: (id: string) => void
  onReveal: (path: string) => void
  onEditTitle?: () => void
}

function TabIcon({ entry, entries, vault }: { entry: Entry; entries: Entry[]; vault: PictureSource }) {
  const image = iconPicture(entries, entry)
  if (image) {
    return (
      <span className="note-tab-glyph is-image" aria-hidden="true">
        <IconImage asset={image} vault={vault} />
      </span>
    )
  }
  const { icon } = splitTitle(headerLabel(entry))
  if (icon) {
    return (
      <span className="note-tab-emoji" aria-hidden="true">
        {icon}
      </span>
    )
  }
  return (
    <span className="note-tab-glyph" aria-hidden="true">
      {entry.kind === 'note' ? <FileText size={13.5} /> : <File size={13.5} />}
    </span>
  )
}

function tabTitle(entry: Entry) {
  const full = headerLabel(entry)
  const { icon, title } = splitTitle(full)
  return icon ? title : full
}

function folderOf(entry: Entry) {
  return dirname(entry.path)
}

function MobileTabs({
  tabs,
  active,
  activeEntry,
  entries,
  vault,
  onSelect,
  onClose,
  onEditTitle,
}: NoteTabsProps & { activeEntry: Entry }) {
  const [sheetOpen, setSheetOpen] = useState(false)
  const fullName = headerLabel(activeEntry)
  return (
    <div className="note-tabs is-mobile">
      <button
        type="button"
        className="note-tab-mobile file-title"
        aria-label={fullName}
        onClick={() => (tabs.length > 1 ? setSheetOpen(true) : onEditTitle?.())}
      >
        <TabIcon entry={activeEntry} entries={entries} vault={vault} />
        <span className="note-tab-label">{tabTitle(activeEntry)}</span>
      </button>
      {tabs.length > 1 && (
        <>
          <button
            type="button"
            className="note-tabs-count"
            aria-label={`Open tabs (${tabs.length})`}
            title="Open tabs"
            onClick={() => setSheetOpen(true)}
          >
            {tabs.length}
          </button>
          <Drawer.Root open={sheetOpen} swipeDirection="down" onOpenChange={setSheetOpen}>
            <Drawer.Portal>
              <Drawer.Backdrop className="veil note-tabs-veil" />
              <Drawer.Viewport className="note-tabs-sheet-viewport">
                <Drawer.Popup className="note-tabs-sheet" aria-label="Open tabs">
                  <div className="note-tabs-sheet-grip" aria-hidden="true" />
                  <header className="note-tabs-sheet-head">
                    <span>Open tabs ({tabs.length})</span>
                  </header>
                  <div className="note-tabs-sheet-list">
                    {tabs.map((entry) => {
                      const isActive = entry.id === active
                      const folder = folderOf(entry)
                      const name = headerLabel(entry)
                      return (
                        <div
                          key={entry.id}
                          className="note-tabs-sheet-row"
                          aria-current={isActive ? 'page' : undefined}
                        >
                          <button
                            type="button"
                            className="note-tabs-sheet-pick"
                            onClick={() => {
                              setSheetOpen(false)
                              onSelect(entry.id)
                            }}
                          >
                            <TabIcon entry={entry} entries={entries} vault={vault} />
                            <span className="note-tabs-sheet-info">
                              <span className="note-tabs-sheet-title">{tabTitle(entry)}</span>
                              <small className="note-tabs-sheet-path">{folder || 'Vault root'}</small>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="icon note-tabs-sheet-close"
                            aria-label={`Close ${name}`}
                            onClick={() => {
                              if (tabs.length <= 2) setSheetOpen(false)
                              onClose(entry.id)
                            }}
                          >
                            <X size={15} />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                  <BackCloses />
                </Drawer.Popup>
              </Drawer.Viewport>
            </Drawer.Portal>
          </Drawer.Root>
        </>
      )}
    </div>
  )
}

function DesktopTabs({
  tabs,
  active,
  entries,
  vault,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseRight,
  onReveal,
  onEditTitle,
}: NoteTabsProps) {
  const row = useSideways<HTMLDivElement>(tabs.length, active)
  const menuActions = useRef<ContextMenu.Root.Actions>(null)
  const [menuTabId, setMenuTabId] = useState('')
  const [tip, setTip] = useState<{ el: HTMLElement; title: string; path: string }>()
  const [tipOpen, setTipOpen] = useState(false)

  // Names that appear more than once across open tabs show a subtle parent folder hint.
  const colliding = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of tabs) {
      const name = headerLabel(entry)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    const dupes = new Set<string>()
    for (const [name, count] of counts) {
      if (count > 1) dupes.add(name)
    }
    return dupes
  }, [tabs])

  const onRest = useEffectEvent((target: Element, shown: AbortSignal) => {
    const el = target.closest<HTMLElement>('.note-tab')
    if (!el || target.closest('.note-tab-close')) return
    const id = el.dataset.tab
    const entry = tabs.find((t) => t.id === id)
    if (!entry) return
    hideTitle(el, shown)
    const btn = el.querySelector<HTMLElement>('.note-tab-btn')
    if (btn) hideTitle(btn, shown)
    setTip({ el, title: headerLabel(entry), path: folderOf(entry) || 'Vault root' })
    setTipOpen(true)
    shown.addEventListener('abort', () => setTipOpen(false), { once: true })
  })

  useEffect(() => {
    if (!row.current) return
    const ends = new AbortController()
    whileResting(row.current, ({ target }, shown) => onRest(target, shown), ends.signal)
    return () => ends.abort()
  }, [row])

  const menuTab = tabs.find(({ id }) => id === menuTabId)
  const menuIndex = menuTab ? tabs.findIndex(({ id }) => id === menuTab.id) : -1
  const menuFolder = menuTab ? folderOf(menuTab) : ''
  const canClose = tabs.length > 1

  return (
    <nav className="note-tabs" aria-label="Open tabs">
      <ContextMenu.Root
        actionsRef={menuActions}
        onOpenChange={(opens, details) => {
          if (!opens) {
            setMenuTabId('')
            return
          }
          const target = details.event.target
          const el = target instanceof Element ? target.closest<HTMLElement>('.note-tab') : null
          const id = el?.dataset.tab
          if (!id) {
            details.cancel()
            return
          }
          setTipOpen(false)
          setMenuTabId(id)
        }}
      >
        <ContextMenu.Trigger className="sideways note-tabs-list" ref={row}>
          {tabs.map((entry) => {
            const isActive = entry.id === active
            const fullName = headerLabel(entry)
            const folder = folderOf(entry)
            const disambig = colliding.has(fullName) && folder ? basename(folder) : ''
            return (
              <div
                key={entry.id}
                className="note-tab"
                data-tab={entry.id}
                aria-current={isActive ? 'page' : undefined}
                onAuxClick={(event) => {
                  if (event.button === 1 && canClose) {
                    event.preventDefault()
                    onClose(entry.id)
                  }
                }}
              >
                <button
                  type="button"
                  className={isActive ? 'file-title note-tab-btn' : 'note-tab-btn'}
                  title={folder ? `${fullName} — ${folder}` : fullName}
                  onClick={() => {
                    if (!isActive) onSelect(entry.id)
                  }}
                  onDoubleClick={() => {
                    if (isActive) onEditTitle?.()
                  }}
                >
                  <TabIcon entry={entry} entries={entries} vault={vault} />
                  <span className="note-tab-label">{tabTitle(entry)}</span>
                  {disambig && <span className="note-tab-folder">{disambig}</span>}
                </button>
                {canClose && (
                  <button
                    type="button"
                    className="icon note-tab-close"
                    aria-label={`Close ${fullName}`}
                    title="Close"
                    onClick={() => onClose(entry.id)}
                  >
                    <X />
                  </button>
                )}
              </div>
            )
          })}
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextBackdrop layer="z-100" actions={menuActions} />
          <ContextMenu.Positioner className="z-100" sideOffset={4}>
            <ContextMenu.Popup className="menu" aria-label="Tab actions" finalFocus={false}>
              {menuTab && (
                <>
                  <ContextMenu.Item
                    className="menu-location"
                    title="Reveal in sidebar"
                    onClick={() => onReveal(menuFolder || menuTab.path)}
                  >
                    <Folder size={15} />
                    <span>{menuFolder || 'Vault root'}</span>
                  </ContextMenu.Item>
                  <ContextMenu.Separator />
                  <ContextMenu.Item disabled={!canClose} onClick={() => onClose(menuTab.id)}>
                    <X size={15} /> Close tab
                  </ContextMenu.Item>
                  <ContextMenu.Item disabled={!canClose} onClick={() => onCloseOthers(menuTab.id)}>
                    <CircleX size={15} /> Close other tabs
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    disabled={menuIndex < 0 || menuIndex >= tabs.length - 1}
                    onClick={() => onCloseRight(menuTab.id)}
                  >
                    <ArrowRightToLine size={15} /> Close tabs to the right
                  </ContextMenu.Item>
                </>
              )}
              <BackCloses />
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      <Tooltip.Root open={tipOpen} disableHoverablePopup>
        <Tooltip.Portal>
          <Tooltip.Positioner
            className="note-tab-tip-place"
            anchor={tip?.el}
            side="bottom"
            align="start"
            sideOffset={6}
            collisionPadding={8}
          >
            <Tooltip.Popup className="note-tab-tip" role="tooltip">
              <strong>{tip?.title}</strong>
              <small>{tip?.path}</small>
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    </nav>
  )
}

/**
 * Universal floating tabs for open notes and files. Desktop renders borderless floating tab cards
 * with quiet dividers, hover/active close buttons, collision disambiguation, resting path tooltips,
 * and a right-click tab menu. Phones keep a single floating title card and a tappable tab counter
 * that opens a bottom sheet.
 */
export function NoteTabs(props: NoteTabsProps) {
  const activeEntry = props.tabs.find(({ id }) => id === props.active) ?? props.tabs[0]
  if (!activeEntry) return null
  return props.small ? <MobileTabs {...props} activeEntry={activeEntry} /> : <DesktopTabs {...props} />
}

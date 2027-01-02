import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Drawer } from '@base-ui/react/drawer'
import { deleteChat, type ChatInfo, type Entry, type UIAction } from '../api'
import Assistant from '../assistant/Assistant'
import { lookAtCanvas } from '../assistant/run/canvas'
import { keepLinkInPlace } from '../assistant/state/openLinks'
import type { AssistantHandle } from '../assistant/state/types'
import type { Quoted } from '../markdown/passages'
import { forgetNotes } from '../chats/useChatNotes'
import { useOwnChat, type ChatPlace } from '../chats/useOwnChat'
import { fullKind } from '../editor/full/openFile'
import { findInOpenFile, leaveOpenFile, openFileNow, quoteOpenFile } from '../editor/parts/fullView'
import { RecentEditors } from '../editor/recent'
import type { EditorHandle } from '../editor/types'
import { Versions } from '../history/Versions'
import { iconPicture } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import Navigation from '../navigation/Navigation'
import type { NavigationHandle } from '../navigation/types'
import { useRecent } from '../navigation/useRecent'
import { newChatKey, type Session } from '../session/session'
import { useGitStatus } from '../settings/useGitStatus'
import { useHidden } from '../sync/hidden'
import { usePins } from '../sync/pins'
import { useVault } from '../sync/useVault'
import { useTasks } from '../tasks/useTasks'
import { standalone } from '../vault/projects'
import { automationNotes } from '../vault/noteFolders'
import { skillEntries } from '../vault/skills'
import { withoutFormat } from '../vault/titles'
import { VoicePill } from '../voice/VoicePill'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { leavesEscape } from '../ui/leavesEscape'
import { Sheet, useSheetDrag } from '../ui/Sheet'
import { notify, Toasts } from '../ui/Toasts'
import { Attachment } from './Attachment'
import { Backlinks } from './Backlinks'
import { runUIActions } from './appActions'
import { Dialogs, type Dialog } from './Dialogs'
import { ChatUnavailable, EmptyPage } from './EmptyPage'
import { exportPdf } from './exportPdf'
import { NotePage } from './NotePage'
import { MergeNotice, SyncAlert, SyncNews } from './Notices'
import { Outline } from './Outline'
import { clickedPage } from './pageLink'
import { panelClass, panelTitle, type PagePanel } from './panels'
import { useDeployedRelease } from './serviceWorker'
import { Sidebar } from './Sidebar'
import { ScheduledButton, SettingsButton, SkillsButton } from './SidebarButtons'
import { aiNeedsAttention } from '../settings/connections'
import { SidePanel } from './SidePanel'
import { swipeOpen } from './swipeOpen'
import { TopBar } from './TopBar'
import { useBrowserTab } from './useBrowserTab'
import { useChatPlacement } from './useChatPlacement'
import { usePageNavigation } from './usePageNavigation'
import { usePreferences } from './usePreferences'
import type { Jump } from './useReadingPosition'
import { useScreen } from './useScreen'
import { useSelection } from './useSelection'
import { useShortcuts } from './useShortcuts'
import { useSpelling } from './useSpelling'
import { useTabs } from './useTabs'
import { useVoiceNotes } from './useVoiceNotes'

const report = (error: unknown) => notify(errorMessage(error))

/** The workspace of a signed-in owner: the file tree, a page and its panels. */
export default function App({
  session: initial,
  signIn,
  signOut,
}: {
  session: Session
  signIn: () => void
  signOut: () => void
}) {
  const vault = useVault(initial)
  const session = useMemo(() => ({ ...initial, ai: vault.ai }), [initial, vault.ai])
  const tasks = useTasks(vault, session.ai.configured)
  const [prefs, update] = usePreferences(session.ai.configured)
  const screen = useScreen(prefs.theme ?? session.theme)
  const { small, touch, dark } = screen
  const [recent] = useState(() => new RecentEditors())
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const inSettings = dialog?.type === 'settings'
  const deployed = useDeployedRelease(inSettings)
  const git = useGitStatus(inSettings)
  const { spelling, dictionaries } = useSpelling(session, prefs, touch, inSettings)

  const workspace = useRef<HTMLDivElement>(null)
  const nav = useRef<NavigationHandle>(null)
  const editor = useRef<EditorHandle>(null)
  const title = useRef<HTMLInputElement>(null)
  const assistant = useRef<AssistantHandle>(null)
  const voice = useVoiceNotes({ session, vault, editor, recent, enabled: prefs.ai.enabled })
  // Comments that are written and not sent. Only the panel of comments shows them all.
  const [unsent, setUnsent] = useState(0)
  // A version is compared here, on top of the page.
  const [historyHost, setHistoryHost] = useState<HTMLElement | null>(null)

  function jumpTo(target: Jump, to?: number) {
    const name = String(target)
    const [, thread] = /^comment-([\w-]+)$/.exec(name) ?? []
    // The notifications of the assistant lead to a chat.
    const [, chat] = /^chat-([\da-f]{8}-[\da-f-]{27})$/.exec(name) ?? []
    if (thread) assistant.current?.showThread(thread)
    else if (chat && vault.doc) {
      placement.letGo()
      assistant.current?.showConversation(vault.doc.id, chat)
    } else editor.current?.jump(target, to)
  }
  // On a touch screen the focus would bring up a keyboard nobody asked for.
  function refocus() {
    if (!touch) editor.current?.focus()
  }
  const pages = usePageNavigation({
    vault,
    editor,
    jumpTo,
    refocus,
    onOpened(leftChat) {
      placement.onOpened(leftChat)
      setDialog(null)
    },
    onChoose: (target) => setDialog({ type: 'link', target }),
  })
  const { doc, item, active, chat, open } = pages
  const noteTabs = useTabs(vault.entries, !chat && item && !item.deleted ? item.id : undefined)
  const openInNewTab = useCallback(
    (id: string, options?: Parameters<typeof open>[1]) => {
      noteTabs.openAsNewTab()
      return open(id, options)
    },
    [noteTabs, open],
  )
  const hiding = useHidden(vault.entries)
  const skills = useMemo(() => skillEntries(vault.entries).length, [vault.entries])
  const automations = useMemo(() => automationNotes.notes(vault.entries), [vault.entries])
  const pins = usePins(vault.entries)
  const { hides } = hiding
  const { pinned } = pins
  // What is pinned is in view already.
  const notRecent = useCallback((entry: Entry) => pinned.has(entry.id) || hides(entry), [pinned, hides])
  const { recent: recentNotes, latest } = useRecent(vault.entries, active, notRecent)
  const withChats = session.ai.configured && prefs.ai.enabled
  const chats = useOwnChat({
    enabled: withChats,
    newKey: newChatKey(session),
    trusted: session.trusted,
    page: chat,
    openPage: (next, instead) => pages.openChat(next, { instead }),
    focus: () => touch || assistant.current?.compose(null),
  })
  const placement = useChatPlacement({
    pages,
    chats,
    entries: vault.entries,
    prefs,
    update,
    screen,
    assistant,
    refocus,
    onOpenBesideTab(before) {
      if (before) noteTabs.ensure(before)
      noteTabs.openAsNewTab()
    },
  })
  const { panels, shown, own, beside } = placement
  const { side, outline } = panels
  const sheetDrag = useSheetDrag()
  const { selection, rect, onSelection } = useSelection(doc?.id)
  const [workHost, setWorkHost] = useState<HTMLElement | null>(null)
  const askToRemove = (chat: ChatInfo) => setDialog({ type: 'delete-chat', chat })
  async function removeChat(chat: ChatInfo) {
    await deleteChat(chat.id)
    assistant.current?.forget(chat)
    forgetNotes(chat.id)
    placement.onRemoved(chat.id)
  }
  // The one that has the page to itself.
  const file = item && !item.deleted && !doc && fullKind(item) ? item.id : undefined

  function onUIAction(actions: UIAction[], fromChat?: ChatPlace) {
    return runUIActions(
      actions,
      {
        vault,
        doc,
        item,
        editor,
        panels,
        update,
        open,
        openBeside: placement.openBeside,
        reveal,
        showChat: placement.show,
        newChat: () => chats.create(),
        showChatPanel: placement.showPanel,
        showHistory(hasNote) {
          if (hasNote) panels.showSide('History')
          else if (item) setDialog({ type: 'history' })
        },
        placeChat: placement.place,
        openSettings(section) {
          nav.current?.closeDialog()
          setDialog({ type: 'settings', section })
        },
        openTrash() {
          setDialog(null)
          nav.current?.trash()
        },
        openSearch(tag, query) {
          setDialog(null)
          nav.current?.search(tag, query)
        },
        openList(type) {
          nav.current?.closeDialog()
          setDialog({ type })
        },
        closeDialog() {
          setDialog(null)
          nav.current?.closeDialog()
        },
        openFileNow,
        leaveOpenFile,
        findInOpenFile,
        exportNotePdf(target) {
          void exportPdf(target, vault, touch)
        },
      },
      fromChat,
    )
  }

  const toChat = useCallback((part: Quoted) => assistant.current?.compose(part), [])

  const picture = useMemo(() => item && iconPicture(vault.entries, item), [vault.entries, item])
  const named = item && standalone(item)
  const plain = named && withoutFormat(named.title)
  const name = named?.icon && !picture ? `${named.icon} ${plain}` : plain
  useBrowserTab((chat ? chats.title : name) || session.vaultName, chat ? undefined : picture, vault.assetURL)

  // A connected agent has no browser of its own to draw a canvas with.
  const { lookWith } = vault
  useEffect(() => lookWith((current, call) => lookAtCanvas(current, dark, call)), [lookWith, dark])

  const save = () => void vault.sync().catch(report)
  const toggleSource = () => update({ source: !prefs.source })
  const search = () => nav.current?.search()
  const closeDialog = () => setDialog(null)
  const closeSide = () => panels.showSide(null)
  function showTag(name: string) {
    closeDialog()
    nav.current?.search(name)
  }
  const reveal = (path: string) => nav.current?.reveal(path)
  const create = (kind: 'note' | 'folder') => nav.current?.create(kind)
  function editTitle() {
    title.current?.focus()
    title.current?.select()
  }
  // The assistant draws into the side panel and over the note, so its message goes to the
  // panel that is open. A notice tells of it while none is.
  const assistantFailed = () => notify('The assistant can’t be shown. Reload Folio to try again.')
  function inOpenPanel(message: ReactNode) {
    const panel = shown.chatHost ?? shown.commentsHost
    return panel ? createPortal(message, panel) : null
  }
  async function logout() {
    if (voice.busy) {
      notify('Stop the recording before you sign out.')
      return
    }
    if (await voice.unsaved()) {
      notify(
        'A recording on this device is not saved yet. Finish it in its tab, or reload Folio to save it, before you sign out.',
      )
      return
    }
    try {
      await vault.signOut()
      signOut()
    } catch (error) {
      report(error)
    }
  }

  const withAI = !!doc && prefs.ai.enabled
  useShortcuts({
    escape() {
      if (placement.closeTop()) return
      assistant.current?.collapse()
      editor.current?.focus()
    },
    covered: () => !!historyHost?.firstChild,
    search,
    create: () => nav.current?.create('note'),
    rename: !!doc && editTitle,
    find: (!!doc || !!file) && (() => (openFileNow() ? findInOpenFile() : editor.current?.find())),
    save,
    source: !!doc && toggleSource,
    sidebar() {
      panels.showTree(!panels.tree)
      // The drawer of a small screen had the focus.
      if (small && panels.tree) refocus()
    },
    chat:
      (withAI || !!own || !!beside) &&
      (() => quoteOpenFile() || assistant.current?.compose(editor.current?.getSelection() ?? null)),
    comment: prefs.ai.enabled && selection && (() => assistant.current?.comment(selection)),
  })

  // The assistant draws the chat and the comments into their panels itself.
  function panelContent(kind: PagePanel | null) {
    if (!doc) return null
    if (kind === 'Contents')
      return (
        <Outline
          doc={doc}
          editor={editor}
          open={(anchor) => {
            if (small) panels.closeSheet()
            void open(doc.id, { anchor })
          }}
          close={() => panels.showOutline(false)}
        />
      )
    if (kind === 'Backlinks')
      return (
        <Backlinks
          id={doc.id}
          vault={vault}
          open={(id, anchor) => void open(id, { anchor })}
          close={closeSide}
        />
      )
    if (kind === 'History')
      return (
        <Versions
          key={doc.id}
          item={doc}
          vault={vault}
          close={closeSide}
          dark={dark}
          onLink={pages.follow}
          onTag={showTag}
          // The note comes back at once when the panel closes, and not when it has slid away.
          previewHost={side === 'History' ? historyHost : null}
        />
      )
    return null
  }

  function pageContent() {
    if (chat)
      return withChats ? (
        <div className="chat-page" ref={chats.setHost} />
      ) : (
        <ChatUnavailable
          enabled={prefs.ai.enabled}
          openSettings={() => setDialog({ type: 'settings', area: 'AI' })}
        />
      )
    if (item?.kind === 'asset' && !item.deleted)
      return (
        <Attachment
          entry={item}
          vault={vault}
          voice={voice}
          dark={dark}
          vimMode={session.vimMode}
          assets={session.assets}
          onSave={save}
          onLink={pages.follow}
          toChat={beside ? toChat : undefined}
          place={pages.filePlace}
        />
      )
    if (doc?.kind === 'note')
      return (
        <ErrorBoundary key={doc.id}>
          <NotePage
            doc={doc}
            fresh={pages.fresh}
            vault={vault}
            tasks={tasks}
            session={session}
            prefs={prefs}
            spelling={spelling}
            dark={dark}
            recent={recent}
            editor={editor}
            title={title}
            assistant={assistant}
            voice={voice}
            reveal={reveal}
            onSave={save}
            onSelection={onSelection}
            onLink={pages.followOver}
            onTag={showTag}
            onScroll={pages.onScroll}
          />
        </ErrorBoundary>
      )
    if (vault.loading)
      return (
        <div className="loading" role="status">
          Opening vault…
        </div>
      )
    if (active && item?.kind === 'note' && !item.deleted && !pages.failed)
      return (
        <div className="loading" role="status">
          Opening file…
        </div>
      )
    return (
      <EmptyPage
        vaultName={session.vaultName}
        asked={!!active}
        item={item}
        reason={pages.failed}
        entries={vault.entries}
        restore={({ id }) =>
          void vault
            .restore(id)
            .then(() => open(id))
            .catch(report)
        }
        reveal={reveal}
        create={create}
        search={search}
      />
    )
  }

  return (
    <div
      ref={workspace}
      className={'workspace' + (shown.settled ? ' is-settled' : '')}
      {...sheetDrag.workspace}
      onAuxClick={(event) => {
        if (event.button !== 1) return
        const link = clickedPage(event, true)
        if (!link || link.chat) return
        event.preventDefault()
        void openInNewTab(link.page, { anchor: link.anchor, focus: false })
      }}
      onClick={(event) => {
        const link = clickedPage(event)
        if (!link) return
        event.preventDefault()
        if (link.chat) return placement.show(link.chat)
        const { page, anchor, words, from } = link
        if (from === 'chat') {
          if (!small && (own || placement.chatBeside)) keepLinkInPlace(link.element)
          placement.follow(page, anchor, words)
        } else if (from === 'note' || !pages.openOver(page, anchor, words)) void open(page, { anchor })
      }}
    >
      <Drawer.Root
        open={small && panels.tree}
        swipeDirection="left"
        modal={false}
        onOpenChange={(open, details) => leavesEscape(details) || panels.showTree(open)}
      >
        <Sidebar small={small} open={panels.tree} width={prefs.width} onResize={(width) => update({ width })}>
          <Navigation
            ref={nav}
            session={session}
            vault={vault}
            aiEnabled={prefs.ai.enabled}
            recent={recentNotes}
            latest={latest}
            active={active}
            hiding={hiding}
            pins={pins}
            // Sidebar clicks leave the note unfocused; Finder focuses it on desktop.
            onOpen={(id, anchor, focus, words) =>
              void open(id, {
                anchor,
                place: words ? { words, searched: true } : undefined,
                focus: !!focus && !touch,
              })
            }
            onOpenTab={(id, anchor, focus, words) =>
              void openInNewTab(id, {
                anchor,
                place: words ? { words, searched: true } : undefined,
                focus: !!focus && !touch,
              })
            }
            chats={
              withChats
                ? {
                    active: chat?.id || placement.noteChat,
                    news: chats.news,
                    create: () => void chats.create(),
                    createInFolder: (folderId) => void chats.createInFolder(folderId),
                    open: placement.show,
                    remove: askToRemove,
                  }
                : undefined
            }
            skills={
              <SkillsButton
                count={skills}
                available={prefs.ai.enabled}
                open={() => setDialog({ type: 'skills' })}
              />
            }
            scheduled={
              <ScheduledButton
                tasks={tasks.list}
                drafts={automations.filter(({ id }) => !tasks.list.some((task) => task.id === id)).length}
                available={prefs.ai.enabled}
                open={() => setDialog({ type: 'tasks' })}
              />
            }
            footer={
              <SettingsButton
                stuck={git.stuck}
                aiAttention={prefs.ai.enabled && aiNeedsAttention(session.ai)}
                updated={!!deployed}
                open={() => setDialog({ type: 'settings' })}
              />
            }
            onShowTree={() => panels.showTree(true)}
            onCreated={pages.openCreated}
            onDropNote={(entry, x, y) => editor.current?.dropNote(entry, x, y)}
            onClose={() => panels.showTree(false)}
            onError={notify}
          />
        </Sidebar>
        {shown.contents.shown && doc && (
          <SidePanel
            kind="Contents"
            panel={shown.contents}
            width={prefs.outlineWidth}
            onResize={(outlineWidth) => update({ outlineWidth })}
          >
            {panelContent('Contents')}
          </SidePanel>
        )}
        <Drawer.SwipeArea
          render={<main className="page" />}
          disabled={!small || !!side || outline}
          {...swipeOpen}
        >
          <TopBar
            item={item}
            doc={doc}
            vault={vault}
            editor={editor}
            panels={panels}
            screen={screen}
            source={prefs.source}
            spelling={prefs.spelling}
            comments={prefs.ai.enabled}
            unsent={unsent}
            toggleSource={() => {
              toggleSource()
              refocus()
            }}
            reveal={reveal}
            editTitle={editTitle}
            showHistory={() => setDialog({ type: 'history' })}
            open={open}
            chat={
              chat && withChats
                ? { subject: placement.subject, crumb: chats.setCrumb, tools: chats.setTools }
                : undefined
            }
            tabs={noteTabs.tabs}
            openTab={(id) => void open(id, { focus: false })}
            closeTab={(id) => {
              const next = noteTabs.close(id)
              if (beside) placement.forgetChatNote(id)
              if (next) void open(next, { focus: false })
            }}
            closeOtherTabs={(id) => {
              noteTabs.closeOthers(id)
              if (id !== item?.id) void open(id, { focus: false })
            }}
            closeRightTabs={(id) => {
              const fallback = noteTabs.closeRight(id)
              if (fallback) void open(fallback, { focus: false })
            }}
          >
            <VoicePill voice={voice} open={open} />
            <div className="work-bar" ref={setWorkHost} />
          </TopBar>
          <div className="notices">
            <SyncAlert vault={vault} signIn={signIn} open={open} />
            <MergeNotice merge={vault.review} open={open} onReview={() => setDialog({ type: 'history' })} />
          </div>
          <SyncNews vault={vault} />
          <div
            style={prefs.fontSize ? ({ '--ed-size': `${prefs.fontSize}px` } as CSSProperties) : undefined}
            className={`document-area ${prefs.contentWidth}${placement.isBelow ? '' : ' no-ai'}`}
          >
            {pageContent()}
            {/* What a chat stored is drawn here. An error in it leaves the note as it is. */}
            <ErrorBoundary failed={assistantFailed} place={inOpenPanel}>
              <Assistant
                ref={assistant}
                recent={recent}
                session={session}
                dark={dark}
                revealMarkup={prefs.revealMarkup}
                preferences={prefs.ai}
                vault={vault}
                recentNotes={latest}
                tasks={tasks}
                editor={editor}
                selection={selection}
                rect={rect}
                chatHost={shown.chatHost}
                chatOpen={!small && side === 'Chat'}
                own={own}
                beside={beside}
                file={file}
                minimized={prefs.chatMinimized}
                setMinimized={(chatMinimized) => update({ chatMinimized })}
                chatBeside={placement.chatBeside}
                chatHeight={prefs.chatHeight}
                setChatHeight={(chatHeight) => update({ chatHeight })}
                chatCovered={placement.isCovered}
                showChat={() => panels.showSide('Chat')}
                hideChat={closeSide}
                moveChat={placement.move}
                maximizeChat={placement.maximize}
                commentsHost={shown.commentsHost}
                showComments={() => panels.showSide('Comments')}
                hideComments={closeSide}
                onUnsent={setUnsent}
                removeChat={askToRemove}
                onNoteChat={placement.onNoteChat}
                onNews={chats.onNews}
                workHost={workHost}
                goToChat={placement.show}
                revealFolder={reveal}
                onLink={pages.followOver}
                onChatLink={pages.following(placement.follow)}
                openBeside={(id, at) => void placement.openBeside(id, at)}
                onUIAction={onUIAction}
                onTag={showTag}
                onError={notify}
              />
            </ErrorBoundary>
          </div>
          <div className="history-host" ref={setHistoryHost} />
        </Drawer.SwipeArea>
      </Drawer.Root>
      {small && doc && (
        <Sheet
          open={shown.sheet.open}
          label={shown.sheet.kind ? panelTitle(shown.sheet.kind) : ''}
          className={shown.sheet.kind ? panelClass(shown.sheet.kind) : ''}
          host={shown.sheet.setHost}
          container={workspace}
          drag={sheetDrag.sheet}
          close={() => {
            assistant.current?.collapse()
            panels.closeSheet()
          }}
          onClosed={shown.sheet.onClosed}
        >
          {panelContent(shown.sheet.kind)}
        </Sheet>
      )}
      {shown.chat.shown && (doc || beside) && (
        <SidePanel
          kind="Chat"
          panel={shown.chat}
          still={shown.chatStill}
          width={prefs.chatWidth}
          onResize={(chatWidth) => update({ chatWidth })}
        />
      )}
      {shown.review.shown && doc && (
        <SidePanel
          kind={shown.review.shown}
          panel={shown.review}
          width={prefs.reviewWidth}
          onResize={(reviewWidth) => update({ reviewWidth })}
        >
          {panelContent(shown.review.shown)}
        </SidePanel>
      )}
      <Dialogs
        dialog={dialog}
        close={closeDialog}
        settings={{ session, values: prefs, update, dictionaries, git, deployed }}
        vault={vault}
        tasks={tasks}
        item={item}
        dark={dark}
        open={open}
        onCreated={pages.openCreated}
        onLink={pages.follow}
        onTag={showTag}
        removeChat={removeChat}
        onSignOut={logout}
      />
      <Toasts />
    </div>
  )
}

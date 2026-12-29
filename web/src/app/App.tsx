import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Drawer } from '@base-ui/react/drawer'
import { deleteChat, type ChatInfo } from '../api'
import Assistant from '../assistant/Assistant'
import { lookAtCanvas } from '../assistant/canvas'
import type { AssistantHandle } from '../assistant/types'
import { useOwnChat } from '../chats/useOwnChat'
import { showPageInAddress } from '../editor/media/pdf'
import { RecentEditors } from '../editor/recent'
import type { EditorHandle } from '../editor/types'
import { Versions } from '../history/Versions'
import { iconPicture } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import Navigation from '../navigation/Navigation'
import type { NavigationHandle } from '../navigation/types'
import { useRecent } from '../navigation/useRecent'
import type { Session } from '../session/session'
import { useGitStatus } from '../settings/useGitStatus'
import { useHidden } from '../sync/hidden'
import { useAppState } from '../sync/useAppState'
import { useVault } from '../sync/useVault'
import { useTasks } from '../tasks/useTasks'
import { standalone } from '../vault/projects'
import { VoicePill } from '../voice/VoicePill'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { leavesEscape } from '../ui/leavesEscape'
import { Sheet, useSheetDrag } from '../ui/Sheet'
import { notify, Toasts } from '../ui/Toasts'
import { Attachment } from './Attachment'
import { Backlinks } from './Backlinks'
import { Dialogs, type Dialog } from './Dialogs'
import { ChatUnavailable, EmptyPage } from './EmptyPage'
import { NotePage } from './NotePage'
import { MergeNotice, SyncAlert, SyncNews } from './Notices'
import { Outline } from './Outline'
import { clickedPage } from './pageLink'
import { panelClass, panelTitle, type PagePanel } from './panels'
import { useDeployedRelease } from './serviceWorker'
import { Sidebar } from './Sidebar'
import { ScheduledButton, SettingsButton } from './SidebarButtons'
import { SidePanel } from './SidePanel'
import { swipeOpen } from './swipeOpen'
import { TopBar } from './TopBar'
import { useBrowserTab } from './useBrowserTab'
import { usePageNavigation } from './usePageNavigation'
import { usePanels } from './usePanels'
import { usePreferences } from './usePreferences'
import type { Jump } from './useReadingPosition'
import { useScreen } from './useScreen'
import { useSelection } from './useSelection'
import { useShortcuts } from './useShortcuts'
import { useSpelling } from './useSpelling'
import { useShownPanels } from './useShownPanels'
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
    else if (chat && vault.doc) assistant.current?.showConversation(vault.doc.id, chat)
    else if (item?.kind === 'asset') showPageInAddress()
    else editor.current?.jump(target, to)
  }
  // On a touch screen the focus would bring up a keyboard nobody asked for.
  function refocus() {
    if (!touch) editor.current?.focus()
  }
  const {
    doc,
    item,
    active,
    chat,
    openChat,
    failed,
    fresh,
    open,
    openOver,
    openCreated,
    follow,
    followOver,
    onScroll,
  } = usePageNavigation({
    vault,
    editor,
    jumpTo,
    refocus,
    onOpened() {
      panels.makeRoom()
      setDialog(null)
    },
    onChoose: (target) => setDialog({ type: 'link', target }),
  })
  const hiding = useHidden(vault.entries)
  const { recent: recentNotes, latest } = useRecent(vault.entries, active, hiding.hides)
  // The chat of a note is over it, until the owner moves this one to the right.
  const [movedBeside, moveBeside] = useAppState(`beside:${doc?.id ?? ''}`, (kept) => kept === true)
  const chatBeside = small || movedBeside
  const panels = usePanels({ doc, chatBeside, prefs, update, screen, refocus })
  const { side, outline } = panels
  const shown = useShownPanels(panels, { small, hasNote: !!doc })
  const sheetDrag = useSheetDrag()
  const { selection, rect, onSelection } = useSelection(doc?.id)

  const withChats = session.ai.configured && prefs.ai.enabled
  const [noteChat, setNoteChat] = useState('')
  const [workHost, setWorkHost] = useState<HTMLElement | null>(null)
  const askToRemove = (chat: ChatInfo) => setDialog({ type: 'delete-chat', chat })
  const chats = useOwnChat({
    enabled: withChats,
    newKey: `folio.${session.vaultId}.new-chat`,
    page: chat,
    openPage: openChat,
    focus: () => touch || assistant.current?.compose(null),
  })
  const { own } = chats
  function moveChat(beside: boolean) {
    moveBeside(beside)
    // The chat takes the focus along, so closing the panel doesn't give it to the note.
    if (beside) panels.showSide('Chat')
    else update({ side: null })
  }
  async function removeChat(chat: ChatInfo) {
    await deleteChat(chat.id)
    assistant.current?.forget(chat)
  }
  // One of a note opens with it.
  async function showChat({ id, documentId }: Pick<ChatInfo, 'id' | 'documentId'>) {
    if (!documentId) return void chats.open(id)
    if (!(await open(documentId))) return
    closeDialog()
    assistant.current?.showConversation(documentId, id)
  }

  const picture = useMemo(() => item && iconPicture(vault.entries, item), [vault.entries, item])
  const named = item && standalone(item)
  const name = named && (named.icon && !picture ? `${named.icon} ${named.title}` : named.title)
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
    if (voice.busy) return notify('Stop the recording before you sign out.')
    if (await voice.unsaved())
      return notify(
        'A recording on this device is not saved yet. Finish it in its tab, or reload Folio to save it, before you sign out.',
      )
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
      if (panels.closeTop()) return
      assistant.current?.collapse()
      editor.current?.focus()
    },
    covered: () => !!historyHost?.firstChild,
    search,
    create: () => nav.current?.create('note'),
    rename: !!doc && editTitle,
    find: !!doc && (() => editor.current?.find()),
    save,
    source: !!doc && toggleSource,
    sidebar() {
      panels.showTree(!panels.tree)
      // The drawer of a small screen had the focus.
      if (small && panels.tree) refocus()
    },
    chat:
      (withAI || !!own) &&
      (() =>
        editor.current?.quoteFile() || assistant.current?.compose(editor.current?.getSelection() ?? null)),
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
          onLink={follow}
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
          onSave={save}
        />
      )
    if (doc?.kind === 'note')
      return (
        <ErrorBoundary key={doc.id}>
          <NotePage
            doc={doc}
            fresh={fresh}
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
            onSave={save}
            onSelection={onSelection}
            onLink={followOver}
            onTag={showTag}
            onScroll={onScroll}
          />
        </ErrorBoundary>
      )
    if (vault.loading)
      return (
        <div className="loading" role="status">
          Opening vault…
        </div>
      )
    if (active && item?.kind === 'note' && !item.deleted && !failed)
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
        reason={failed}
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

  const noChatBelow = !prefs.ai.enabled || !!chat || prefs.chatMinimized || side === 'Chat'
  return (
    <div
      ref={workspace}
      className={'workspace' + (shown.settled ? ' is-settled' : '')}
      {...sheetDrag.workspace}
      onClick={(event) => {
        const link = clickedPage(event)
        if (!link) return
        event.preventDefault()
        if (link.chat) return void showChat(link.chat)
        const { page, anchor, words } = link
        if (!link.inChat || !openOver(page, anchor, words)) void open(page, { anchor })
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
            recent={recentNotes}
            latest={latest}
            active={active}
            hiding={hiding}
            // A touch keyboard would cover the note.
            onOpen={(id, anchor, to) => void open(id, { anchor, to, focus: !touch })}
            onSignOut={logout}
            chats={
              withChats
                ? {
                    active: chat || noteChat,
                    news: chats.news,
                    create: () => void chats.create(),
                    open: (chat) => void showChat(chat),
                    remove: askToRemove,
                  }
                : undefined
            }
            scheduled={<ScheduledButton tasks={tasks.list} open={() => setDialog({ type: 'tasks' })} />}
            footer={
              <SettingsButton
                stuck={git.stuck}
                updated={!!deployed}
                open={() => setDialog({ type: 'settings' })}
              />
            }
            onShowTree={() => panels.showTree(true)}
            onCreated={openCreated}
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
            chat={chat && withChats ? chats.setBar : undefined}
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
            className={`document-area ${prefs.contentWidth}${noChatBelow ? ' no-ai' : ''}`}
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
                own={own}
                minimized={prefs.chatMinimized}
                setMinimized={(chatMinimized) => update({ chatMinimized })}
                chatBeside={chatBeside}
                chatHeight={prefs.chatHeight}
                setChatHeight={(chatHeight) => update({ chatHeight })}
                chatCovered={(!!side && side !== 'Chat') || (small && (panels.tree || outline))}
                showChat={() => panels.showSide('Chat')}
                hideChat={closeSide}
                moveChat={small ? undefined : moveChat}
                commentsHost={shown.commentsHost}
                showComments={() => panels.showSide('Comments')}
                hideComments={closeSide}
                onUnsent={setUnsent}
                removeChat={askToRemove}
                onNoteChat={setNoteChat}
                onNews={chats.onNews}
                workHost={workHost}
                goToChat={(chat) => void showChat(chat)}
                onLink={followOver}
                onTag={showTag}
                onCreated={openCreated}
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
      {shown.chat.shown && doc && (
        <SidePanel
          kind="Chat"
          panel={shown.chat}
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
        onLink={follow}
        onTag={showTag}
        removeChat={removeChat}
      />
      <Toasts />
    </div>
  )
}

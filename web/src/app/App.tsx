import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Drawer } from '@base-ui/react/drawer'
import { deleteChat, type ChatInfo, type Entry, type UIAction } from '../api'
import Assistant from '../assistant/Assistant'
import { lookAtCanvas } from '../assistant/run/canvas'
import { keepLinkInPlace } from '../assistant/state/openLinks'
import type { AssistantHandle } from '../assistant/state/types'
import type { Quoted } from '../markdown/passages'
import { forgetNotes, joinNotes, useChatNotes } from '../chats/useChatNotes'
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
import { keepState } from '../sync/appState'
import { useAppState } from '../sync/useAppState'
import { useVault } from '../sync/useVault'
import { useTasks } from '../tasks/useTasks'
import { findPage } from '../vault/address'
import { canvasPath } from '../vault/fileTypes'
import { standalone } from '../vault/projects'
import { automationNotes } from '../vault/noteFolders'
import { skillEntries } from '../vault/skills'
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
import { usePageNavigation, type OpenOptions } from './usePageNavigation'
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
/** Whether the chat of a note has its place at the right, on all devices. */
const besideKey = (note = '') => `beside:${note}`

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
      chats.keepBeside(undefined)
      assistant.current?.showConversation(vault.doc.id, chat)
    } else editor.current?.jump(target, to)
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
    filePlace,
    open,
    openOver,
    openCreated,
    follow,
    followOver,
    following,
    onScroll,
  } = usePageNavigation({
    vault,
    editor,
    jumpTo,
    refocus,
    onOpened(leftChat) {
      panels.makeRoom()
      setDialog(null)
      if (leftChat) chats.keepBeside(undefined)
    },
    onChoose: (target) => setDialog({ type: 'link', target }),
  })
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
    openPage: (next, instead) => openChat(next, { instead }),
    focus: () => touch || assistant.current?.compose(null),
  })
  const { own, beside, closing, keepBeside } = chats
  const chatNotes = useChatNotes(
    (own ?? beside)?.id ?? '',
    vault.entries,
    !!beside && !closing,
    item && !item.deleted ? item.id : undefined,
  )
  // The chat of a note is over it, until the owner moves this one to the right.
  const [movedBeside, moveBeside] = useAppState(besideKey(doc?.id), (kept) => kept === true)
  const chatBeside = small || !!beside || movedBeside
  const panels = usePanels({ doc, chatBeside, chatStays: !!beside, prefs, update, screen, refocus })
  const { side, outline } = panels
  const shown = useShownPanels(panels, {
    small,
    hasNote: !!doc || !!beside,
    noteKey: doc?.id ?? (beside ? item?.id || 'beside' : ''),
  })
  // It leaves together with its panel, which would show the chat of the note otherwise.
  const isGone = closing && !shown.chatHost
  const letGo = useEffectEvent(() => keepBeside(undefined))
  useEffect(() => {
    if (isGone) letGo()
  }, [isGone])
  const sheetDrag = useSheetDrag()
  const { selection, rect, onSelection } = useSelection(doc?.id)
  const [noteChat, setNoteChat] = useState('')
  const [workHost, setWorkHost] = useState<HTMLElement | null>(null)
  const askToRemove = (chat: ChatInfo) => setDialog({ type: 'delete-chat', chat })
  function moveChat(beside: boolean) {
    keepBeside(undefined)
    moveBeside(beside)
    // The chat takes the focus along, so closing the panel doesn't give it to the note.
    if (beside) panels.showSide('Chat')
    else if (side === 'Chat') update({ side: null })
  }
  async function removeChat(chat: ChatInfo) {
    await deleteChat(chat.id)
    assistant.current?.forget(chat)
    forgetNotes(chat.id)
    if (beside?.id !== chat.id) return
    beside.close()
    if (side === 'Chat') panels.showSide(null)
  }
  // One of a note opens with it; one of a folder or standalone opens on its own page.
  function showChat({ id, documentId, folder }: ChatPlace) {
    const isFolder =
      !!folder || (!!documentId && vault.entries.find((entry) => entry.id === documentId)?.kind === 'folder')
    if (!documentId || isFolder) return void chats.open({ id, documentId, folder: isFolder || undefined })
    const opened = open(documentId, { focus: false })
    void opened.then((is) => is && keepBeside(undefined))
    assistant.current?.showConversation(documentId, id, opened)
  }
  // The one that the owner sees, wherever that is.
  const shownChat: ChatPlace | undefined =
    own ?? beside ?? (doc && noteChat ? { id: noteChat, documentId: doc.id } : undefined)
  /** Opens a page beside a chat, which stays there from now on. */
  async function openBeside(id: string, place: OpenOptions = {}, chat = shownChat): Promise<boolean> {
    const stays = chat && (own || !beside) && id !== item?.id
    const before = item?.id
    // A small screen has no place beside a file.
    const alone = small && vault.entries.find((entry) => entry.id === id)?.kind === 'asset'
    if (!stays || alone) return open(id, beside ? { ...place, focus: false } : place)
    if (!(await open(id, { ...place, focus: false }))) return false
    if (before) joinNotes(chat.id, before)
    keepBeside({ id: chat.id, documentId: chat.documentId, folder: chat.folder })
    if (small) return true
    panels.showSide('Chat')
    if (place.find === undefined) assistant.current?.write(id)
    return true
  }
  // Those of a note stay over it, and so do files that show over a note.
  function followFromChat(page: string, anchor?: string, words?: string) {
    if (openOver(page, anchor, words)) return
    void openBeside(findPage(page, vault.entries)?.id ?? page, {
      anchor,
      place: words ? { words } : undefined,
    })
  }
  async function leaveNote(id: string) {
    const at = chatNotes.notes.findIndex((entry) => entry.id === id)
    const next = chatNotes.notes[at + 1] ?? chatNotes.notes[at - 1]
    if (id !== item?.id || !next || (await open(next.id, { focus: false }))) chatNotes.leave(id)
  }
  const chatSubject = chat?.documentId
    ? vault.entries.find((entry) => entry.id === chat.documentId && !entry.deleted)
    : undefined
  const ownNote = own && !own.folder && chatSubject?.kind === 'note' ? chatSubject.id : undefined
  const goBeside = own && (chatNotes.last?.id ?? ownNote)
  function openOverNote(noteId: string, chatId: string) {
    keepState(besideKey(noteId), false)
    keepBeside(undefined)
    if (prefs.chatMinimized) update({ chatMinimized: false })
    const opened = open(noteId, { focus: false })
    assistant.current?.showConversation(noteId, chatId, opened)
  }
  function openNoteBeside(noteId: string, chatId: string) {
    keepState(besideKey(noteId), true)
    keepBeside(undefined)
    if (prefs.chatMinimized) update({ chatMinimized: false })
    const opened = open(noteId, { focus: false })
    void opened.then((is) => {
      if (is) panels.showSide('Chat')
    })
    assistant.current?.showConversation(noteId, chatId, opened)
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
        openBeside,
        reveal,
        showChat,
        newChat: () => chats.create(),
        showChatPanel() {
          if (prefs.chatMinimized) update({ chatMinimized: false })
          panels.showSide('Chat')
        },
        showHistory(hasNote) {
          if (hasNote) panels.showSide('History')
          else if (item) setDialog({ type: 'history' })
        },
        placeChat(place, targetChat) {
          if (place === 'minimized') {
            update({ chatMinimized: true })
            if (side === 'Chat') panels.showSide(null)
            assistant.current?.collapse()
            return
          }
          if (prefs.chatMinimized) update({ chatMinimized: false })
          if (place === 'fullscreen') {
            const target = targetChat ?? shownChat
            if (!small && target) void chats.open(target)
            return
          }
          if (place === 'beside') {
            if (own && goBeside && !small) {
              if (goBeside === ownNote) openNoteBeside(ownNote, own.id)
              else void openBeside(goBeside)
            } else if (!small && doc && (!beside || beside.documentId === doc.id)) {
              moveChat(true)
            } else {
              panels.showSide('Chat')
            }
            return
          }
          if (place === 'over') {
            if (own && ownNote && !small) openOverNote(ownNote, own.id)
            else if (!small && doc && (!beside || beside.documentId === doc.id)) moveChat(false)
          }
        },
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
        openTasks() {
          nav.current?.closeDialog()
          setDialog({ type: 'tasks' })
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
  const plain = named?.title.replace(canvasPath, '')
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
      const closes = side === 'Chat' && !small
      if (panels.closeTop()) return closes && beside?.close()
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
          toChat={beside ? toChat : undefined}
          place={filePlace}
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
        if (link.chat) return showChat(link.chat)
        const { page, anchor, words, from } = link
        if (from === 'chat') {
          if (!small) keepLinkInPlace(link.element)
          followFromChat(page, anchor, words)
        } else if (from === 'note' || !openOver(page, anchor, words)) void open(page, { anchor })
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
            chats={
              withChats
                ? {
                    active: chat?.id || noteChat,
                    news: chats.news,
                    create: () => void chats.create(),
                    createInFolder: (folderId) => void chats.createInFolder(folderId),
                    open: showChat,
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
                ? { subject: chatSubject, crumb: chats.setCrumb, tools: chats.setTools }
                : undefined
            }
            notes={beside ? chatNotes.notes : undefined}
            openNote={(id) => void open(id, { focus: false })}
            leaveNote={(id) => void leaveNote(id)}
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
                chatOpen={!small && side === 'Chat'}
                own={
                  own && {
                    ...own,
                    goBeside:
                      goBeside && !small
                        ? () =>
                            goBeside === ownNote ? openNoteBeside(ownNote, own.id) : void openBeside(goBeside)
                        : undefined,
                    goOver: ownNote && !small ? () => openOverNote(ownNote, own.id) : undefined,
                  }
                }
                beside={beside}
                file={file}
                minimized={prefs.chatMinimized}
                setMinimized={(chatMinimized) => update({ chatMinimized })}
                chatBeside={chatBeside}
                chatHeight={prefs.chatHeight}
                setChatHeight={(chatHeight) => update({ chatHeight })}
                chatCovered={(!!side && side !== 'Chat') || (small && (panels.tree || outline))}
                showChat={() => panels.showSide('Chat')}
                hideChat={closeSide}
                // Only a note has its own chat over it.
                moveChat={small || !doc || (beside && beside.documentId !== doc.id) ? undefined : moveChat}
                maximizeChat={small ? undefined : (chat) => void chats.open(chat)}
                commentsHost={shown.commentsHost}
                showComments={() => panels.showSide('Comments')}
                hideComments={closeSide}
                onUnsent={setUnsent}
                removeChat={askToRemove}
                onNoteChat={setNoteChat}
                onNews={chats.onNews}
                workHost={workHost}
                goToChat={showChat}
                revealFolder={reveal}
                onLink={followOver}
                onChatLink={following(followFromChat)}
                openBeside={(id, at) => void openBeside(id, at)}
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
        onCreated={openCreated}
        onLink={follow}
        onTag={showTag}
        removeChat={removeChat}
        onSignOut={logout}
      />
      <Toasts />
    </div>
  )
}

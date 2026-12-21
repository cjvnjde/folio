import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  browser,
  button,
  create,
  editor,
  menu,
  origin,
  password,
  profile,
  read,
  save,
  synced,
  workspace,
} from './fixture.mjs'

workspace()

async function submit(page, operations) {
  const response = await page.request.post(origin + '/api/sync', {
    headers: { Origin: origin, 'X-Folio': '1' },
    data: { operations: operations.map((op) => ({ opId: crypto.randomUUID(), ...op })) },
  })
  assert.equal(response.status(), 200)
}

test('sign-in defers the workspace and a failed bundle load is recoverable', async (t) => {
  const context = await browser.newContext()
  t.after(() => context.close())
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto(origin)
  await page.locator('#password').fill(password)
  // A deployment can replace the workspace script after the sign-in form loads.
  await page.route('**/assets/*.js', (route) => route.abort())
  await button(page, 'Sign in').click()
  await button(page, 'Reload Folio').waitFor()
  await page.unroute('**/assets/*.js')
  await button(page, 'Reload Folio').click()
  await synced(page)
  await page.getByRole('status', { name: 'Files' }).getByText('No files yet').waitFor()
  assert.equal(await page.getByRole('tree', { name: 'Files' }).count(), 0)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
})

test('a shared browser creates, edits, finds and restores a note without persisting a vault', async (t) => {
  const page = await profile(t, { trusted: false })
  const url = await create(page, 'Checklist', '- [ ] Ship package')
  const tree = page.getByRole('tree', { name: 'Files' })
  await tree.getByRole('treeitem', { name: 'Checklist', exact: true }).waitFor()
  await page.locator('input.folio-task').check()
  await save(page)
  assert.equal((await read(page)).text, '- [x] Ship package')
  await editor(page).press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Find in note' }).fill('package')
  await button(page, 'Toggle replace').click()
  await page.getByLabel('Replace with').fill('release')
  await button(page, 'Replace all').click()
  await button(page, 'Close find').click()
  await save(page)
  assert.equal((await read(page)).text, '- [x] Ship release')
  await button(page, 'Page actions').click()
  await menu(page, 'Move to trash').click()
  await button(page, 'Restore from trash').waitFor()
  await synced(page)
  await page.reload()
  await button(page, 'Restore from trash').waitFor()
  await page.locator('footer > .fn-bin').click()
  await button(page, 'Restore Checklist.md').click()
  await button(page, 'Close').click()
  await editor(page).waitFor()
  assert.equal(page.url(), url)
  assert.equal((await read(page)).text, '- [x] Ship release')
  assert.deepEqual(
    await page.evaluate(() =>
      indexedDB.databases().then((dbs) => dbs.filter((db) => db.name.startsWith('folio:'))),
    ),
    [],
  )
  await button(page, 'Sign out').click()
  await page.locator('#password').waitFor()
})

test('a new deep link loads over a stale catalog and undo preserves exact Markdown bytes', async (t) => {
  const page = await profile(t)
  const id = crypto.randomUUID()
  const text = '# Hello  \r\n\r\nA😀\nB\rC\r\n%% private %%'
  await submit(page, [{ entityId: id, kind: 'create', path: 'Mixed.md', text }])
  await page.goto(origin + '/n/' + id)
  const body = editor(page)
  await body.press('ControlOrMeta+e')
  await page.locator('.is-source').waitFor()
  await body.press('ControlOrMeta+e')
  await page.locator('.is-live').waitFor()
  assert.equal((await read(page)).revision, 1)
  await body.press('ControlOrMeta+a')
  await page.keyboard.insertText('Temporary')
  await save(page)
  assert.equal((await read(page)).text, 'Temporary')
  await body.press('ControlOrMeta+z')
  await save(page)
  assert.equal((await read(page)).text, text)
})

test('offline reload, attachment upload and independent edits converge in two profiles', async (t) => {
  const laptop = await profile(t)
  const url = await create(laptop, 'Travel', 'Introduction\n\nConclusion\n\nMap: ')
  const phone = await profile(t, { viewport: { width: 375, height: 710 }, hasTouch: true })
  await phone.goto(url)
  await editor(phone).waitFor()
  await synced(phone)
  await laptop.waitForFunction(() => !!navigator.serviceWorker.controller)
  await laptop.context().setOffline(true)
  await editor(laptop).press('ControlOrMeta+Home')
  await laptop.keyboard.insertText('Updated ')
  await editor(laptop).press('ControlOrMeta+End')
  await laptop.locator('.folio-editor input[type=file][multiple]').setInputFiles({
    name: 'map (1).txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('offline bytes'),
  })
  await laptop.locator('.folio-editor').getByText('map (1)', { exact: false }).first().waitFor()
  await laptop.locator('[aria-description^="Offline ·"]').waitFor()
  await laptop.reload()
  await editor(laptop).getByText('Updated Introduction').waitFor()
  await editor(laptop).getByText('map (1)', { exact: false }).first().waitFor()
  await editor(phone).press('ControlOrMeta+Home')
  await phone.keyboard.press('ArrowDown')
  await phone.keyboard.press('ArrowDown')
  await phone.keyboard.press('End')
  await phone.keyboard.insertText(' on mobile')
  await save(phone)
  await laptop.context().setOffline(false)
  await synced(laptop)
  await editor(phone).getByText('Updated Introduction').waitFor()
  await editor(laptop).getByText('Conclusion on mobile').waitFor()
  const { text } = await read(laptop)
  assert.match(text, /Updated Introduction\n\nConclusion on mobile\n/)
  assert.ok(text.includes('[map (1)](assets/map%20%281%29.txt)'))
  const { entries } = await (await phone.request.get(origin + '/api/tree')).json()
  const asset = entries.find((e) => e.path === 'assets/map (1).txt')
  assert.equal(await (await phone.request.get(origin + '/api/assets/' + asset.id)).text(), 'offline bytes')
})

test('a live chart follows a cell edit, cancellation, and a committed value', async (t) => {
  const page = await profile(t)
  await create(page, 'Hiking')
  await button(page, 'Insert block').click()
  await menu(page, 'Live chart').click()
  const frames = page.locator('iframe.fr-html-preview')
  const chart = frames.nth(1).contentFrame()
  await frames.first().contentFrame().locator('select').selectOption('2')
  await chart.getByText('Ascent (m)', { exact: true }).waitFor()
  const cell = page.locator('.fr-grid').getByText('80', { exact: true })
  const field = page.locator('textarea.fr-cell-editor')
  await cell.click()
  const title = await page.getByLabel('Page title', { exact: true }).boundingBox()
  const tools = await page.locator('.fr-table .fr-block-tools').boundingBox()
  assert.ok(title.y + title.height <= tools.y, JSON.stringify({ title, tools }))
  await field.fill('1234')
  await chart.getByText('1234', { exact: true }).waitFor()
  await field.press('Escape')
  await chart.getByText('80', { exact: true }).waitFor()
  await cell.click()
  await field.fill('93')
  await field.press('Tab')
  await page.keyboard.press('Escape')
  await save(page)
  assert.ok((await read(page)).text.includes('| Lake shore | 4 | 93 |'))
})

test('passage comments can be resolved, found and reopened without changing the note', async (t) => {
  const page = await profile(t)
  const text = 'A passage 😀'
  await create(page, 'Review', text)
  await editor(page).press('ControlOrMeta+a')
  await button(page, 'Comment').click()
  const draft = page.getByRole('textbox', { name: 'Comment', exact: true })
  await draft.fill('Review please')
  await draft.press('Enter')
  await page.getByText('Review please').first().waitFor()
  await save(page)
  const doc = await read(page)
  assert.equal(doc.text, text)
  assert.equal(doc.threads[0].quote, text)
  if (!(await button(page, 'Close comments').isVisible())) await button(page, 'Comments').click()
  await button(page, 'Resolve').click()
  await page.getByText('No open comments').waitFor()
  await synced(page)
  assert.equal((await read(page)).threads[0].status, 'resolved')
  await button(page, 'Search comments').click()
  await page.getByLabel('Search all comments').fill('please')
  await button(page, 'Reopen').click()
  await button(page, 'Resolve').waitFor()
  await synced(page)
  assert.equal((await read(page)).threads[0].status, 'open')
})

test('an explicit relative wiki link creates a sibling and follows its rename', async (t) => {
  const page = await profile(t)
  await button(page.locator('.fn-nav'), 'New folder').click()
  const folder = page.getByLabel('New folder name')
  await folder.fill('Projects')
  await folder.press('Enter')
  await folder.waitFor({ state: 'detached' })
  await page.getByRole('treeitem', { name: 'Projects', exact: true }).hover()
  await button(page, 'New note in Projects').click()
  const title = page.getByLabel('Page title', { exact: true })
  await page
    .locator('.file-title')
    .filter({ hasText: /^Untitled/ })
    .waitFor()
  await title.fill('Index')
  await title.press('Enter')
  await page.keyboard.insertText('[[./Plan]]')
  await save(page)
  assert.equal((await read(page)).path, 'Projects/Index.md')
  const index = page.url()
  await editor(page).press('ArrowLeft')
  await editor(page).press('ControlOrMeta+Enter')
  await button(page, 'Create Projects/Plan.md').click()
  await page.locator('.file-title').filter({ hasText: 'Plan' }).waitFor()
  await title.fill('Itinerary')
  await title.press('Enter')
  await page.locator('.file-title').filter({ hasText: 'Itinerary' }).waitFor()
  await save(page)
  assert.equal((await read(page)).path, 'Projects/Itinerary.md')
  await page.goto(index)
  await editor(page).getByText('Itinerary', { exact: false }).first().waitFor()
  assert.match((await read(page)).text, /Itinerary/)
})

test('the phone toolbar and expanded find controls fit without covering a match', async (t) => {
  const page = await profile(t)
  await create(page, 'Long title that needs to truncate', 'Needle in a haystack')
  await page.setViewportSize({ width: 320, height: 500 })
  await editor(page).press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Find in note' }).fill('Needle')
  await button(page, 'Toggle replace').click()
  const match = await page.locator('.cm-searchMatch-selected').boundingBox()
  const panel = await page.locator('.folio-find').boundingBox()
  assert.ok(panel.y + panel.height <= match.y && match.y + match.height <= 500)
  for (const selector of ['.topbar', '.folio-find', '.find-actions']) {
    assert.ok(await page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth), selector)
  }
  await button(page, 'Close find').click()
  const tools = page.getByRole('group', { name: 'Page tools' })
  await button(page, 'Page actions').click()
  await menu(page, 'Show contents').click()
  await page.getByText('No headings yet.').waitFor()
  await button(tools, 'Backlinks').click()
  await page.getByText('No incoming links.').waitFor()
  await button(tools, 'Backlinks').click()
  await page.getByRole('complementary', { name: 'Backlinks' }).waitFor({ state: 'hidden' })
  await button(page, 'Insert block').click()
  await menu(page, 'Table').waitFor()
})

test('search, version comparison and restore work with AI off and dark mode enabled', async (t) => {
  const page = await profile(t)
  await button(page, 'Settings').click()
  await page.getByLabel('Theme').selectOption('dark')
  await page.getByRole('switch', { name: 'Enable AI features' }).uncheck()
  await button(page, 'Close').click()
  const url = await create(page, 'Timeline', 'Initial paragraph')
  await editor(page).press('ControlOrMeta+End')
  await page.keyboard.insertText(' about shorebirds')
  await save(page)
  await create(page, 'Other page', 'Other content')
  await editor(page).press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search notes and folders' })
  await search.fill('shorebirds')
  await page.getByRole('option').filter({ hasText: 'Timeline' }).click()
  await page.waitForURL(url)
  await button(page, 'Version history').click()
  await page.locator('.history-group').first().waitFor()
  for (const summary of await page.locator('.history-group summary').all()) await summary.click()
  await page.locator('.history-group button span').getByText('Initial paragraph', { exact: true }).click()
  await button(page, 'Compare').click()
  await page
    .locator('.history-preview')
    .getByText(/shorebirds/)
    .waitFor()
  await button(page, 'Apply version').click()
  await button(page, 'Close history').waitFor({ state: 'detached' })
  await editor(page).getByText('Initial paragraph', { exact: true }).waitFor()
  await synced(page)
  assert.equal((await read(page)).text, 'Initial paragraph')
  await page.reload()
  await editor(page).getByText('Initial paragraph').waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await button(page, 'Settings').click()
  assert.equal(await page.getByRole('switch', { name: 'Enable AI features' }).isChecked(), false)
})

test('offline folder restore keeps separately deleted notes in Trash across reload and sync', async (t) => {
  const page = await profile(t)
  const folder = crypto.randomUUID(),
    child = crypto.randomUUID(),
    separate = crypto.randomUUID()
  await submit(page, [
    { kind: 'create', entityId: folder, fileKind: 'folder', path: 'Box' },
    { kind: 'create', entityId: child, path: 'Box/In.md', text: 'Keep this' },
    { kind: 'create', entityId: separate, path: 'Box/Out.md', text: 'Leave in Trash' },
  ])
  await page.goto(origin + '/n/' + child)
  await editor(page).getByText('Keep this').waitFor()
  await synced(page)
  await submit(page, [
    { kind: 'trash', entityId: separate, baseRevision: 1 },
    { kind: 'trash', entityId: folder, baseRevision: 1 },
  ])
  await button(page, 'Restore from trash').waitFor()
  await synced(page)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await page.context().setOffline(true)
  await page.locator('footer > .fn-bin').click()
  await button(page, 'Restore Box').click()
  await button(page, 'Restore Box/In.md').waitFor({ state: 'detached' })
  await button(page, 'Restore Box/Out.md').waitFor()
  await button(page, 'Close').click()
  await editor(page).getByText('Keep this').waitFor()
  await page.reload()
  await editor(page).getByText('Keep this').waitFor()
  const failures = []
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/files/' + child)) failures.push(r.url())
  })
  await page.context().setOffline(false)
  await synced(page)
  assert.equal((await read(page)).text, 'Keep this')
  assert.deepEqual(failures, [])
  const { entries } = await (await page.request.get(origin + '/api/tree')).json()
  assert.equal(entries.find((e) => e.id === separate).deleted, true)
})

test('an expired owner session preserves offline edits until the same device signs back in', async (t) => {
  const page = await profile(t)
  await create(page, 'Flight', 'Takeoff')
  await page.context().setOffline(true)
  await editor(page).press('ControlOrMeta+End')
  await page.keyboard.insertText(' and landing')
  await page.locator('[aria-description^="Offline ·"]').waitFor()
  await page.context().clearCookies({ name: 'folio_session' })
  await page.context().setOffline(false)
  await button(page, 'Sign in').click()
  await page.locator('.signin #password').fill(password)
  await button(page.locator('.signin'), 'Sign in').click()
  await page.locator('.signin').waitFor({ state: 'detached' })
  await synced(page)
  assert.equal((await read(page)).text, 'Takeoff and landing')
})

test('invalid and duplicate titles stay visibly unsaved until corrected or cancelled', async (t) => {
  const page = await profile(t)
  await create(page, 'Existing title', 'Original')
  await create(page, 'Draft title', 'Draft')
  const title = page.getByLabel('Page title', { exact: true })
  const error = page.locator('.page-heading [role=alert]')
  await title.fill('Folder/invalid')
  await title.press('Enter')
  await error.getByText(/slash/).waitFor()
  assert.equal(await title.getAttribute('aria-invalid'), 'true')
  await title.press('Escape')
  await error.waitFor({ state: 'detached' })
  assert.equal(await title.inputValue(), 'Draft title')
  await title.fill('Existing title')
  await title.press('Enter')
  await error.getByText(/already exists/).waitFor()
  assert.equal((await read(page)).path, 'Draft title.md')
  await title.fill('Renamed draft')
  await title.press('Enter')
  await page.locator('.file-title').filter({ hasText: 'Renamed draft' }).waitFor()
  await synced(page)
  assert.equal((await read(page)).path, 'Renamed draft.md')
  assert.equal(await error.count(), 0)
})

test('landscape sign-in follows system colors and keeps controls reachable with an error', async (t) => {
  const page = await browser.newPage({ viewport: { width: 600, height: 300 }, colorScheme: 'dark' })
  t.after(() => page.close())
  await page.goto(origin)
  await page.locator('#password').fill('wrong password')
  await button(page, 'Show password').click()
  assert.equal(await page.locator('#password').getAttribute('type'), 'text')
  await button(page, 'Hide password').click()
  await button(page, 'Sign in').click()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('html[data-theme=light]').waitFor()
  await page.locator('#password').fill(password)
  await button(page, 'Sign in').click()
  await synced(page)
})

test('equations, diagrams, note embeds, headings and backlinks survive a mode switch', async (t) => {
  const page = await profile(t)
  const goal = await create(page, 'Destination', 'Reached the summit')
  const source = [
    '# Route',
    '',
    '![[Destination]]',
    '',
    '$$',
    'a^2 + b^2 = c^2',
    '$$',
    '',
    '```mermaid',
    'flowchart LR',
    '  Start --> Finish',
    '```',
    '',
    '## Final stop',
    '',
    'Done',
  ].join('\n')
  const url = await create(page, 'Journey', source)
  const preview = async () => {
    await page.locator('.fr-note').getByText('Reached the summit').waitFor()
    await page.locator('.fr-math .katex').first().waitFor()
    const image = page.getByAltText('Mermaid diagram')
    await image.waitFor()
    await image.evaluate((el) => el.decode())
  }
  await preview()
  await button(page, 'Switch to Source').click()
  await editor(page)
    .getByText(/Start --> Finish/)
    .first()
    .waitFor()
  await button(page, 'Switch to Live Preview').click()
  await preview()
  await button(page, 'Page actions').click()
  await menu(page, 'Find in note').waitFor()
  assert.equal(await menu(page, 'Chat about page').count(), 0)
  assert.equal(await menu(page, 'Backlinks').count(), 0)
  await page.keyboard.press('Escape')
  const tools = page.getByRole('group', { name: 'Page tools' })
  await button(page, 'Page actions').click()
  await menu(page, 'Show contents').click()
  const outline = page.getByRole('complementary', { name: 'Contents' })
  await outline.getByRole('heading', { name: 'Contents' }).waitFor()
  await button(outline, 'Final stop').click()
  await page.waitForURL(url + '#final-stop')
  assert.equal((await read(page)).text, source)
  await button(tools, 'Comments').click()
  await button(page, 'Close comments').waitFor()
  await button(tools, 'Backlinks').click()
  await button(page, 'Close backlinks').click()
  await page.goto(goal)
  await editor(page).getByText('Reached the summit').waitFor()
  await button(tools, 'Backlinks').click()
  const backlinks = page.getByRole('complementary', { name: 'Backlinks' })
  await backlinks.getByRole('heading', { name: 'Backlinks' }).waitFor()
  await backlinks.getByRole('button', { name: /Journey\.md/ }).click()
  await page.waitForURL(url)
  assert.equal((await read(page)).text, source)
})

test('an open Backlinks panel follows edits made on another device', async (t) => {
  const reader = await profile(t)
  const writer = await profile(t)
  await create(reader, 'Lisbon', 'Weekend in the city')
  await button(reader, 'Backlinks').click()
  const panel = reader.getByRole('complementary', { name: 'Backlinks' })
  await panel.getByText('No incoming links.').waitFor()
  await create(writer, 'Itinerary', 'Visit [[Lisbon]]')
  await panel.getByRole('button', { name: /Itinerary\.md/ }).waitFor()
  await editor(writer).press('ControlOrMeta+a')
  await writer.keyboard.insertText('Destination undecided')
  await save(writer)
  await panel.getByText('No incoming links.').waitFor()
})

test('duplicating and downloading a note keeps its contents and the original identity', async (t) => {
  const page = await profile(t)
  const text = '# Café 😀  \n\n*Alpha*\n\n%% retained %%'
  const original = await create(page, 'Journal', text)
  await button(page, 'Page actions').click()
  await menu(page, 'Duplicate').click()
  await page.locator('.file-title').filter({ hasText: 'Journal copy' }).waitFor()
  await synced(page)
  assert.notEqual(page.url(), original)
  assert.equal((await read(page)).text, text)
  await editor(page).press('ControlOrMeta+End')
  await page.keyboard.insertText('\n\nNew paragraph')
  await button(page, 'Page actions').click()
  const download = page.waitForEvent('download')
  await menu(page, 'Download Markdown').click()
  const file = await download
  assert.equal(file.suggestedFilename(), 'Journal copy.md')
  assert.equal(await readFile(await file.path(), 'utf8'), text + '\n\nNew paragraph')
  await save(page)
  await page.goto(original)
  await editor(page).waitFor()
  assert.equal((await read(page)).text, text)
})

test('a conflicting edit that emptied a note can be previewed and recovered', async (t) => {
  const page = await profile(t)
  const entityId = crypto.randomUUID()
  const earlier = await profile(t)
  await submit(page, [
    { kind: 'create', entityId, path: 'Collision.md', text: 'Original', editedAt: '2025-03-01T07:00:00Z' },
    { kind: 'edit', entityId, baseRevision: 1, text: 'Revised', editedAt: '2025-03-01T11:00:00Z' },
  ])
  await submit(earlier, [
    { kind: 'edit', entityId, baseRevision: 1, text: '', editedAt: '2025-03-01T10:00:00Z' },
  ])
  await page.goto(origin + '/n/' + entityId)
  await editor(page).getByText('Revised').waitFor()
  await synced(page)
  await button(page, 'Version history').click()
  await page.locator('.history-group > button').first().click()
  await page.getByRole('checkbox', { name: /alternative/ }).check()
  await page.locator('.history-preview').getByText('Empty note').waitFor()
  await button(page, 'Apply version').click()
  await button(page, 'Close history').waitFor({ state: 'detached' })
  await synced(page)
  assert.equal((await read(page)).text, '')
})

test('Recoverability when a second trusted profile permanently deletes the first of two offline edits', async (t) => {
  const laptop = await profile(t)
  const live = await create(laptop, 'Live', 'Server base')
  const old = await create(laptop, 'Obsolete', 'Original')
  const phone = await profile(t)
  await phone.goto(old)
  await editor(phone).getByText('Original').waitFor()
  await synced(phone)
  await laptop.context().setOffline(true)
  await editor(laptop).press('ControlOrMeta+End')
  await laptop.keyboard.insertText(' + offline A')
  await laptop.locator('[aria-description^="Offline ·"]').waitFor()
  await laptop.getByRole('treeitem', { name: 'Live', exact: true }).click()
  await editor(laptop).getByText('Server base').waitFor()
  await editor(laptop).press('ControlOrMeta+End')
  await laptop.keyboard.insertText(' + offline B')
  await laptop.locator('[aria-description="Offline · 2 pending"]').waitFor()
  await button(phone, 'Page actions').click()
  await menu(phone, 'Move to trash').click()
  await button(phone, 'Restore from trash').waitFor()
  await synced(phone)
  await phone.locator('footer > .fn-bin').click()
  await button(phone, 'Clear trash').click()
  await button(phone, 'Delete permanently').click()
  await phone.getByText('Trash is empty.').waitFor()
  await laptop.context().setOffline(false)
  await laptop.locator('[aria-description="Needs recovery"]').waitFor()
  await laptop.reload()
  await laptop.locator('[aria-description="Needs recovery"]').waitFor()
  const download = laptop.waitForEvent('download')
  await button(laptop, 'Export pending work').click()
  const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  const body = await (await phone.request.get(origin + '/api/files/' + live.split('/').at(-1))).json()
  assert.equal(body.text, 'Server base + offline B')
  assert.deepEqual(
    exported.operations.map((o) => o.text),
    ['Original + offline A'],
  )
  await button(laptop, 'Save as new note').click()
  await editor(laptop).getByText('Original + offline A').waitFor()
  await synced(laptop)
  const recovered = await read(laptop)
  assert.equal(recovered.text, 'Original + offline A')
  assert.notEqual(recovered.id, old.split('/').at(-1))
  assert.equal(recovered.path, 'Obsolete (recovered).md')
})

test('a trusted deep link opens through a gateway error and a stalled session lookup', async (t) => {
  const page = await profile(t)
  const url = await create(page, 'Gateway note', 'Cached before the outage')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  let hit = false
  const ctx = page.context()
  await ctx.route(url, async (route) => {
    hit = true
    await route.fulfill({ status: 503, contentType: 'text/html', body: 'Unavailable' })
  })
  const release = Promise.withResolvers()
  await ctx.route('**/api/session', async (route) => {
    await release.promise
    await route.continue()
  })
  try {
    const response = await page.reload()
    assert.ok(hit)
    assert.equal(response.status(), 200)
    await editor(page).getByText('Cached before the outage').waitFor()
  } finally {
    release.resolve()
  }
})

test('properties, reference preview and dynamic views use real Markdown and survive undo', async (t) => {
  const page = await profile(t)
  const id = crypto.randomUUID()
  const raw =
    '\uFEFF---\r\nstatus: open # leave this\r\ntags:\r\n  - demo\r\n---\r\n# Plans\nPreview 😀\r\n- [ ] Call Sam'
  await submit(page, [{ entityId: id, kind: 'create', path: 'Project A.md', text: raw }])
  await page.goto(origin + '/n/' + id)
  await synced(page)
  await button(page, 'Page actions').click()
  await menu(page, 'Properties').click()
  const dialog = page.getByRole('dialog', { name: 'Properties' })
  await dialog.getByLabel('Property value').first().fill('active')
  await button(dialog, 'Add property').click()
  assert.ok(
    await dialog
      .getByLabel('Property name')
      .last()
      .evaluate((el) => el === document.activeElement),
  )
  await button(dialog, 'Save properties').click()
  await save(page)
  assert.equal((await read(page)).text, raw.replace('open', '"active"'))
  await editor(page).press('ControlOrMeta+z')
  await save(page)
  assert.equal((await read(page)).text, raw)
  await create(
    page,
    'Reading room',
    [
      '[[Project A]] and [Plans](Project%20A.md)',
      '',
      '~~~folio-view',
      'source: tasks',
      'filters: {status: open, tags: demo, done: false}',
      '~~~',
      '',
      '~~~folio-view',
      'layout: list',
      'filters: {tags: demo}',
      '~~~',
      '',
      'End',
    ].join('\n'),
  )
  await page.locator('table.view-rows').getByText('Call Sam').waitFor()
  await page.locator('table.view-rows').getByText('Open', { exact: true }).waitFor()
  await page.locator('ul.view-rows').getByText('Project A').waitFor()
  const preview = page.getByRole('tooltip')
  for (const target of ['Project A', 'Project%20A.md']) {
    const link = page.locator(`[data-folio-link="${target}"]`).first()
    await link.hover()
    await preview.getByText(/Preview 😀/).waitFor()
    assert.equal(await link.getAttribute('title'), null)
    const text = await preview.locator('span').boundingBox()
    const hint = await preview.getByText(/click to open/).boundingBox()
    assert.ok(hint.y >= text.y + text.height)
  }
  await editor(page).press('ControlOrMeta+e')
  await page.locator('.is-source').waitFor()
  await editor(page).press('ControlOrMeta+e')
  await page.locator('table.view-rows').getByText('Call Sam').waitFor()
  assert.match((await read(page)).text, /source: tasks/)
  const other = await profile(t)
  const original = await (await other.request.get(origin + '/api/files/' + id)).json()
  await submit(other, [
    {
      entityId: id,
      kind: 'edit',
      baseRevision: original.revision,
      baseText: original.text,
      text: original.text.replace('Call Sam', 'Call Alex'),
    },
  ])
  await page.locator('table.view-rows').getByText('Call Alex').waitFor()
  assert.equal(await page.locator('table.view-rows').getByText('Call Sam').count(), 0)
})

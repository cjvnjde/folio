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

test('a shared browser creates, edits, finds and restores a note without persisting a vault', async (t) => {
  const page = await profile(t, { trusted: false })
  const url = await create(page, 'Checklist', '- [ ] Ship package')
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
  await menu(page, 'Outline').click()
  await button(page, 'Final stop').click()
  await page.waitForURL(url + '#final-stop')
  assert.equal((await read(page)).text, source)
  await page.goto(goal)
  await editor(page).getByText('Reached the summit').waitFor()
  await button(page, 'Page actions').click()
  await menu(page, 'Backlinks').click()
  await page.locator('.note-outline button').filter({ hasText: 'Journey.md' }).click()
  await page.waitForURL(url)
  assert.equal((await read(page)).text, source)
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

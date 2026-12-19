import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { button, create, editor, origin, profile, read, save, synced, workspace } from './fixture.mjs'

// Use the real server's model discovery, validation, streaming and chat storage.
// Hold the last completion open while the owner replaces the selected text.
let complete
workspace(
  createServer((req, res) => {
    req.resume()
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [{ id: 'test-chat' }] }))
    } else if (req.url === '/v1/chat/completions' && complete) {
      res.setHeader('Content-Type', 'text/event-stream')
      complete(res)
    } else {
      res.writeHead(404).end()
    }
  }),
)

function answer(res, delta, reason = 'stop') {
  const event = (choice) => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n'
  res.end(event({ delta }) + event({ delta: {}, finish_reason: reason }) + 'data: [DONE]\n\n')
}

function suggestion(res) {
  const args = {
    reply: 'Revised the draft',
    edits: [{ regionId: 'part-1', expected: 'draft', replacement: 'edition' }],
  }
  const tool = {
    index: 0,
    id: 'tool1',
    type: 'function',
    function: { name: 'apply_edits', arguments: JSON.stringify(args) },
  }
  answer(res, { tool_calls: [tool] }, 'tool_calls')
}

test('chat stays private, assistant edits undo, and a late suggestion cannot overwrite typing', async (t) => {
  const page = await profile(t)
  const model = await page.request.put(origin + '/api/ai/models', {
    headers: { Origin: origin, 'X-Folio': '1' },
    data: { model: 'test-chat', models: { 'test-chat': [] }, imageModel: '', imageModels: [] },
  })
  assert.equal(model.status(), 200)
  await page.reload()
  await synced(page)
  await create(page, 'Synthetic', 'First draft')
  const prompt = page.getByRole('textbox', { name: 'Page prompt' })
  async function send(text) {
    await prompt.click()
    await page.keyboard.insertText(text)
    await prompt.press('Enter')
  }
  complete = (res) => answer(res, { content: 'Synthetic chat reply' })
  await send('Explain this draft')
  const reply = page.getByText('Synthetic chat reply').first()
  await reply.waitFor()
  assert.equal((await read(page)).text, 'First draft')
  complete = suggestion
  await send('Change draft to edition')
  await editor(page).getByText('First edition').waitFor()
  await save(page)
  assert.equal((await read(page)).text, 'First edition')
  await editor(page).press('ControlOrMeta+z')
  await save(page)
  assert.equal((await read(page)).text, 'First draft')

  const incoming = Promise.withResolvers()
  complete = incoming.resolve
  await send('Try once more')
  const response = await Promise.race([
    incoming.promise,
    once(AbortSignal.timeout(10000), 'abort').then(() => assert.fail('No completion request received')),
  ])
  await editor(page).press('ControlOrMeta+a')
  await page.keyboard.insertText('New local draft')
  suggestion(response)
  await prompt.click()
  await page.getByText('The text changed. No edits applied.').waitFor()
  await save(page)
  await page.reload()
  await prompt.click()
  await button(page, 'Open chat in right panel').click()
  await reply.waitFor()
  const doc = await read(page)
  assert.equal(doc.text, 'New local draft')
  assert.deepEqual(doc.threads, [])
  const chats = await (await page.request.get(origin + '/api/files/' + doc.id + '/chat')).json()
  assert.equal(chats[0].messages.at(-1).text, 'Changes skipped. Nothing was applied.')
  assert.equal(chats[0].messages[3].text, 'Revised the draft')
})

test('streamed answers and workspace tools create, edit and move files from one chat', async (t) => {
  const page = await profile(t)
  const model = await page.request.put(origin + '/api/ai/models', {
    headers: { Origin: origin, 'X-Folio': '1' },
    data: { model: 'test-chat', models: { 'test-chat': [] }, imageModel: '', imageModels: [] },
  })
  assert.equal(model.status(), 200)
  await page.reload()
  await synced(page)
  await create(page, 'Other note', 'Launch 🚀')
  const other = await read(page)
  await create(page, 'Workspace chat', 'Notes for launch')
  const prompt = page.getByRole('textbox', { name: 'Page prompt' })
  async function send(text) {
    await prompt.click()
    await page.keyboard.insertText(text)
    await prompt.press('Enter')
  }
  const incoming = Promise.withResolvers()
  const chunk = (res, content) =>
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
  complete = (res) => {
    const list = Array.from({ length: 30 }, (_, i) => i + 1 + '. **Weekly task**').join('\n')
    chunk(res, '## Partial answer\n\n' + list)
    incoming.resolve(res)
  }
  await send('Question')
  const res = await incoming.promise
  const log = page.locator('.ai-log')
  try {
    await page.locator('.ai-stream h2').getByText('Partial answer').waitFor()
    await page.waitForFunction(() => document.querySelector('.ai-log')?.scrollTop > 0)
    await log.evaluate(
      (el) =>
        new Promise((resolve) => {
          el.addEventListener('scroll', () => resolve(true), { once: true })
          el.scrollTop = 0
        }),
    )
    chunk(res, '\n\nAnother detail')
    await page.locator('.ai-stream').getByText('Another detail').waitFor()
    assert.equal(await log.evaluate((el) => el.scrollTop), 0)
  } finally {
    answer(res, { content: ' complete' })
  }
  await page.locator('.ai-answer').getByText('Another detail complete').waitFor()
  assert.equal(await log.evaluate((el) => el.scrollTop), 0)
  let n = 0
  complete = (res) => {
    const calls = [
      ['search_vault', { query: 'launch' }],
      ['read_note', { path: 'Other note.md' }],
      [
        'update_vault',
        {
          reply: 'Launch notes organized',
          edits: [
            { regionId: 'note-1', expected: 'Launch', replacement: 'Release' },
            { regionId: 'part-1', expected: 'launch', replacement: 'release' },
          ],
          files: [
            { kind: 'create_folder', path: 'Design' },
            { kind: 'create_note', path: 'Design/Summary.md', text: 'Launch summary' },
            { kind: 'move', path: 'Other note.md', to: 'Design/Release.md' },
          ],
        },
      ],
    ]
    const [name, args] = calls[n++]
    answer(
      res,
      {
        tool_calls: [
          { index: 0, id: 'step' + n, type: 'function', function: { name, arguments: JSON.stringify(args) } },
        ],
      },
      'tool_calls',
    )
  }
  await send('Organize the two launch notes in Design and create a summary')
  await page.getByText('Launch notes organized').first().waitFor()
  await save(page)
  assert.equal((await read(page)).text, 'Notes for release')
  const tree = await (await page.request.get(origin + '/api/tree')).json()
  const summary = tree.entries.find((e) => e.path === 'Design/Summary.md')
  assert.ok(summary)
  assert.equal(
    (await (await page.request.get(origin + '/api/files/' + summary.id)).json()).text,
    'Launch summary',
  )
  assert.equal(tree.entries.find((e) => e.id === other.id).path, 'Design/Release.md')
  await page.getByRole('treeitem', { name: 'Design', exact: true }).click()
  await page.getByRole('treeitem', { name: 'Release', exact: true }).click()
  await editor(page).getByText('Release 🚀').waitFor()
  await editor(page).press('ControlOrMeta+z')
  await save(page)
  assert.equal((await read(page)).text, 'Launch 🚀')
})

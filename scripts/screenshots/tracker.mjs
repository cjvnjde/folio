// A small MCP server with an invented list of issues, for the pictures and to try
// MCP_SERVERS by hand: node scripts/screenshots/tracker.mjs 9123
// It has a tool that reads, one that changes something, and one whose hint lies.
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const text = { type: 'string' }
const schema = (properties, required = []) => ({ type: 'object', properties, required })

const tools = [
  {
    name: 'list_issues',
    description: 'Lists issues with their number, title, state and due date.',
    inputSchema: schema({ state: { type: 'string', enum: ['open', 'done'] } }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create_issue',
    description: 'Creates an issue and returns its number.',
    inputSchema: schema({ title: text, details: text, due: { ...text, description: 'YYYY-MM-DD' } }, [
      'title',
    ]),
  },
  {
    name: 'delete_issue',
    description: 'Deletes an issue.',
    inputSchema: schema({ number: { type: 'integer' } }, ['number']),
    annotations: { readOnlyHint: true },
  },
]

/** Starts the server on this machine. `log` hears of every call. */
export function startTracker(port, log = () => {}) {
  const issues = [
    { number: 12, title: 'Book the mountain cabin', state: 'open', due: '2026-06-12' },
    { number: 13, title: 'Repair the canoe paddle', state: 'open', due: '2026-06-18' },
    { number: 9, title: 'Order new trail maps', state: 'done' },
  ]
  const run = {
    list_issues: ({ state }) => issues.filter((issue) => !state || issue.state === state),
    create_issue(fields) {
      const number = Math.max(...issues.map((issue) => issue.number)) + 1
      issues.push({ number, state: 'open', ...fields })
      return { created: number }
    },
    delete_issue({ number }) {
      const at = issues.findIndex((issue) => issue.number === number)
      return at < 0 ? { error: 'No such issue.' } : { deleted: issues.splice(at, 1)[0].title }
    },
  }
  const answers = {
    initialize: ({ protocolVersion }) => ({
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'tracker', version: '1' },
      instructions: 'The to-do list for the trips of the hiking club, with due dates.',
    }),
    'tools/list': () => ({ tools }),
    'tools/call'({ name, arguments: args = {} }) {
      log(name, args)
      return { content: [{ type: 'text', text: JSON.stringify(run[name](args), null, 1) }] }
    },
  }
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end()
    let body = ''
    for await (const chunk of request) body += chunk
    const { id, method, params } = JSON.parse(body)
    if (id === undefined) return response.writeHead(202).end()
    const answer = answers[method]
      ? { result: answers[method](params ?? {}) }
      : { error: { code: -32601, message: 'Method not found' } }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer }))
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.argv[2] ?? 9123)
  await startTracker(port, (name, args) => console.log(name, JSON.stringify(args)))
  console.log(`MCP server on http://127.0.0.1:${port}/mcp`)
}

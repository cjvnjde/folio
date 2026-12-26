// An AI provider with fixed answers, so that the pictures are the same each time.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { tasks } from './vault.mjs'

const patch = (id, expectedText, replacement, finalReply) => ({
  tool: 'patch_note',
  args: { id, edits: [{ expectedText, replacement }], finalReply },
})

const answers = [
  [
    /picture of the ridge/i,
    {
      tool: 'make_picture',
      args: {
        prompt: 'A mountain ridge at first light',
        name: 'Ridge at first light',
      },
      then: 'Here is the ridge at first light. Should it have a lake in front?',
      title: 'Ridge at first light',
    },
  ],
  [
    /every weekday at 8/i,
    {
      tool: 'create_note',
      args: {
        path: 'Prompts/Open tasks.md',
        text: tasks['Prompts/Open tasks.md'],
        finalReply:
          'Every weekday at 8:00, a task now lists what is open in the note **Today**, most urgent first.',
      },
    },
  ],
  [
    /collect the open tasks/i,
    {
      tool: 'create_note',
      args: {
        path: 'Today.md',
        text: '- [ ] Pick up the canoe and two paddles · [Alpine escape](Trips/Alpine%20escape.md)\n- [ ] Reserve the tram tour · [Lisbon](Plans/Lisbon.md)\n- [ ] Ask the huts for bunk beds · [Dolomites](Plans/Dolomites.md)\n',
        finalReply: 'Listed 9 open tasks from 6 notes. The canoe for Saturday comes first.',
      },
    },
  ],
  [
    /packing list/i,
    patch(
      'Trips/Alpine escape.md',
      '- [ ] Pick up the canoe and two paddles',
      '- [ ] Pick up the canoe and two paddles\n\n## Pack the night before\n\n- [ ] Head torches for the walk up\n- [ ] Dry bag and life jackets\n- [ ] Thermos, two mugs and breakfast',
      'Added **Pack the night before** below the checklist, based on the early start and the canoe.',
    ),
  ],
  [
    /single sentence/i,
    'Leave the cabin fifteen minutes before first light, and you reach the water just as **the first ridge turns gold**.',
  ],
  [
    /mean for saturday/i,
    'Be at the shore **forty minutes before sunrise**, and set up the tripod before anything else. The lake is calmest right after that [Light before sunrise](assets/Light%20before%20sunrise.pdf "The lake was calmest between thirty and ten minutes before sunrise").\n\nMeasure again for each frame: the light doubles every six minutes [Light before sunrise](assets/Light%20before%20sunrise.pdf "The light doubled every six minutes until the sun reached the ridge").',
  ],
  [
    /which route/i,
    'Take the **ridge trail**. The lookout faces east, and the birch grove is a sheltered place to wait if the wind picks up.',
  ],
  [
    /remind me to call/i,
    {
      tool: 'Tracker__create_issue',
      args: { title: 'Call the cabin about the keys', due: '2026-06-12' },
    },
  ],
  [
    /^mark/i,
    {
      tool: 'draw_on_image',
      args: {
        marks: [
          {
            kind: 'ellipse',
            points: [
              { x: 498, y: 700 },
              { x: 586, y: 832 },
            ],
            color: 'yellow',
            size: 'medium',
          },
          {
            kind: 'arrow',
            points: [
              { x: 400, y: 655 },
              { x: 488, y: 742 },
            ],
            color: 'yellow',
            size: 'medium',
            text: 'Look here first',
          },
        ],
      },
    },
  ],
]

const models = [
  {
    id: 'aurora-large',
    capabilities: { chat: true, image_generation: false, reasoning: true },
    supported_reasoning_efforts: ['low', 'medium', 'high'],
  },
  {
    id: 'aurora-small',
    capabilities: { chat: true, image_generation: false, reasoning: false },
  },
  {
    id: 'aurora-image',
    capabilities: { chat: false, image_generation: true, reasoning: false },
  },
]

const voices = [{ id: 'aurora-voice' }]
const spoken =
  'We should leave the cabin at half past five, not at six. The gate at the car park opens early on Saturday. Ask Mira whether she still has the second paddle, and bring the big thermos.'

/** Every text in a request, whether it is plain or inside of JSON. */
function texts(value, found = []) {
  if (typeof value === 'string') {
    found.push(value)
    if (value.startsWith('{'))
      try {
        texts(JSON.parse(value), found)
      } catch {}
  } else if (value && typeof value === 'object') Object.values(value).forEach((part) => texts(part, found))
  return found
}

/** In the video it thinks for a moment, and writes word by word. */
export function startProvider(port, { slow = false } = {}) {
  const server = createServer(async (request, response) => {
    const json = (value) => response.end(JSON.stringify(value))
    if (request.url.endsWith('/audio/transcriptions/models')) return json({ data: voices })
    if (request.url.endsWith('/models')) return json({ data: models })
    let body = ''
    for await (const part of request) body += part
    if (request.url.endsWith('/audio/transcriptions')) {
      if (slow) await sleep(700)
      return json({ text: spoken })
    }
    if (request.url.endsWith('/images/generations'))
      return json({
        data: [
          {
            b64_json: readFileSync(new URL('art/ridge.png', import.meta.url), 'base64'),
          },
        ],
      })
    const { messages } = JSON.parse(body)
    const asked = texts(messages.findLast((message) => message.role === 'user').content)
    const answer = answers.find(([question]) =>
      asked.some((text) => text.length < 200 && question.test(text)),
    )?.[1]
    if (process.env.DEBUG) console.error(asked.map((text) => text.slice(0, 300)))
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, finish_reason = null) =>
      response.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`)
    if (slow) await sleep(1100)
    const naming = messages[0].content.startsWith('Name a chat')
    const made = answer?.then && messages.at(-1).role === 'tool'
    if (answer?.tool && !naming && !made) {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: {
              name: answer.tool,
              arguments: JSON.stringify(answer.args),
            },
          },
        ],
      })
      send({}, 'tool_calls')
    } else {
      const text =
        (naming ? answer?.title : made ? answer.then : answer) ??
        'Everything in this note looks ready for Saturday.'
      for (const content of slow ? text.split(/(?<= )/) : [text]) {
        send({ content })
        if (slow) await sleep(40)
      }
      send({}, 'stop')
    }
    response.end('data: [DONE]\n\n')
  })
  return new Promise((ready) => server.listen(port, '127.0.0.1', () => ready(server)))
}

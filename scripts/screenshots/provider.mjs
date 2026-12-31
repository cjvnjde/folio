// An AI provider with fixed answers, so that the pictures are the same each time.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { tasks } from './vault.mjs'

const patch = (id, expectedText, replacement, finalReply) => ({
  tool: 'patch_note',
  args: { id, edits: [{ expectedText, replacement }], finalReply },
})

/** The steps of long work, of which the first ones are done. */
const plan = (done, ...steps) => ({
  tool: 'update_plan',
  args: {
    plan: steps.map((step, i) => ({
      step,
      status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending',
    })),
  },
})
const compare = ['Find the papers in your notes', 'Read each one', 'Compare what they found', 'Look for gaps']
const source = (name, words) =>
  `[${name}](Thesis/assets/${name.replaceAll(' ', '%20')}.pdf#page=1 "${words}")`

/** A cover for a book, drawn with a few shapes. */
const cover = (paper, ink, shapes) => `${'```'}html-embed
<style>body{margin:0}svg{display:block;width:100%;filter:drop-shadow(0 2px 5px #0003)}</style>
<svg viewBox="0 0 190 150"><g transform="translate(50 8)"><rect width="90" height="130" rx="3" fill="${paper}"/>${shapes}
<text x="45" y="112" text-anchor="middle" font-family="Georgia,serif" font-size="11" fill="${ink}">Field journal</text></g></svg>
${'```'}`

// Each has a text, or one call of a tool, or the calls of several steps with the text that follows them.
const answers = [
  [
    /when is a lake calm/i,
    {
      steps: [
        [plan(0, ...compare), { tool: 'search', args: { query: 'sunrise calm' } }],
        [
          plan(1, ...compare),
          {
            tool: 'ask_helpers',
            args: {
              tasks: ['Light before sunrise', 'Berg and Lind 2019', 'Moreau 2022'].map((title) => ({
                title,
                task: `Read the paper Thesis/assets/${title}.pdf and report when the water is calm.`,
              })),
            },
          },
        ],
        [plan(3, ...compare), { tool: 'read', args: { id: 'Thesis/2 What others found.md' } }],
      ],
      then: `**Before sunrise** ${source('Light before sunrise', 'The lake was calmest between thirty and ten minutes before sunrise')}, in the last half hour. All three papers agree on that, but not on when the calm ends. The height of the lake seems to be the reason.

| Paper | Based on | When the water is calm |
| --- | --- | --- |
| Light before sunrise | 31 mornings, one lake | Until 10 minutes before sunrise ${source('Light before sunrise', 'After that, the first warm air moved down the slope, and the reflection was gone on most mornings')} |
| Berg and Lind | 412 mornings, five lakes | At high lakes until 12 minutes before, at low ones until 20 minutes after ${source('Berg and Lind 2019', 'At the two low lakes, the water stayed calm until twenty minutes after sunrise')} |
| Moreau | 12 photographers | Not measured, but most of the frames that they kept are from this time ${source('Moreau 2022', 'More than half of them were taken between thirty and fifteen minutes before sunrise')} |

**What is missing:** nobody measured in winter ${source('Berg and Lind 2019', 'We did not measure in winter')}. Your own three lakes would be the first in a cold month.`,
      title: 'When a lake is calm',
    },
  ],
  [
    /^Read the paper (.*\.pdf)/,
    ([, id]) => ({
      steps: [[{ tool: 'read_asset', args: { id } }]],
      then: 'The water is calm in the half hour before sunrise.',
    }),
  ],
  [
    /cover for the field journal/i,
    {
      steps: [
        [
          {
            tool: 'ask_owner',
            args: {
              question: 'Which direction do you like for the cover?',
              choices: [
                {
                  label: 'Still water',
                  description: 'The ridge and its reflection',
                  view: cover(
                    '#dbe7ea',
                    '#17343f',
                    '<circle cx="62" cy="26" r="8" fill="#f4b860"/><path d="M0 62 26 26 45 48 60 34 90 62Z" fill="#3f6c7d"/><path d="M0 64 26 90 45 74 60 84 90 64Z" fill="#3f6c7d" opacity=".35"/>',
                  ),
                },
                {
                  label: 'Contour lines',
                  description: 'Quiet, like an old map',
                  view: cover(
                    '#f3ecdc',
                    '#5b4636',
                    [10, 18, 26, 34, 42]
                      .map(
                        (r) =>
                          `<ellipse cx="45" cy="52" rx="${r}" ry="${r * 0.8}" transform="rotate(-18 45 52)" fill="none" stroke="#a5784f" stroke-width="1.2"/>`,
                      )
                      .join(''),
                  ),
                },
                {
                  label: 'Night at the cabin',
                  description: 'Dark, with one warm window',
                  view: cover(
                    '#1d2340',
                    '#f3e6c4',
                    '<g fill="#fff"><circle cx="16" cy="20" r="1"/><circle cx="38" cy="12" r="1.2"/><circle cx="70" cy="22" r="1"/><circle cx="58" cy="36" r=".8"/></g><path d="M0 90 24 48 44 74 64 52 90 90Z" fill="#111529"/><path d="M34 90V72l12-9 12 9v18Z" fill="#3a2f45"/><rect x="42" y="76" width="8" height="8" fill="#ffc966"/>',
                  ),
                },
              ],
            },
          },
        ],
        [
          {
            tool: 'make_picture',
            args: { prompt: 'A mountain ridge at first light, as the cover of a book', name: 'Cover' },
          },
        ],
      ],
      then: 'Here is the first draft. There is room for the title in the sky.',
      title: 'Cover of the field journal',
    },
  ],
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
        path: 'Automations/Open tasks.md',
        text: tasks['Automations/Open tasks.md'],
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
    /still to do for the weekend/i,
    {
      title: 'Weekend',
      then: 'Two notes are about it:\n\n- [Alpine escape](Trips/Alpine%20escape.md) has the plan. You still have to pick up **the canoe and two paddles**.\n- [Getting there](Trips/Getting%20there.md) has the way from the bus stop to the cabin. Cell service ends at the bridge, so download **the trail maps** before you leave.',
    },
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
    /suit the colors/i,
    'Yes. Matte paper keeps the **dark pines** apart from the water, and the warm light around the sun stays soft.\n\nA glossy one would make the reflection stronger, but the shadows would run together.',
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
      then: 'Marked the canoe.',
    },
  ],
]

const perMillion = (read, written) => ({ prompt: `${read / 1e6}`, completion: `${written / 1e6}` })

const models = [
  {
    id: 'aurora-large',
    capabilities: { chat: true, image_generation: false, reasoning: true },
    supported_reasoning_efforts: ['low', 'medium', 'high'],
    pricing: perMillion(3, 15),
  },
  {
    id: 'aurora-small',
    capabilities: { chat: true, image_generation: false, reasoning: false },
    pricing: perMillion(0.25, 1.25),
  },
  // Only the search for a model shows these.
  ...Object.entries({
    'aurora-medium': [1, 5],
    'aurora-mini': [0.1, 0.4],
    'boreal-large': [2, 10],
    'boreal-small': [0.2, 0.8],
    'fjord-chat': [1.5, 6],
    'fjord-chat-mini': [0.15, 0.6],
    'fjord-chat-nano': [0.05, 0.2],
    'solstice-deep': [10, 40],
    'solstice-light': [0.5, 2],
    'tundra-open': [0, 0],
  }).map(([id, price]) => ({
    id,
    capabilities: { chat: true, image_generation: false, reasoning: false },
    pricing: perMillion(...price),
  })),
  {
    id: 'aurora-image',
    capabilities: { chat: false, image_generation: true, reasoning: false },
  },
]

const voices = [{ id: 'aurora-voice' }]
const spoken =
  'We should leave the cabin at half past five, not at six. The gate at the car park opens early on Saturday. Ask Mira whether she still has the second paddle, and bring the big thermos.'

// How a sentence goes on after its last words, for the suggested words.
const endings = {
  'we will': 'have breakfast on the dock before the wind comes up.',
  Bring: 'the thermos and two mugs.',
}

/** The last word before the caret and the next ones, as Folio asks for them. */
function nextWords(text) {
  const before = text.match(/<before>([^]*)<\/before>/)[1].trimEnd()
  const said = Object.keys(endings).find((words) => before.endsWith(words))
  const last = before.split(/\s/).at(-1)
  return said ? `${last} ${endings[said]}` : last
}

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

/** What it does for a message: maybe some steps, and then what it says. */
function answerTo(asked) {
  const short = asked.filter((text) => text.length < 200)
  for (const [question, answer] of answers) {
    const found = short.map((text) => question.exec(text)).find(Boolean)
    if (!found) continue
    if (typeof answer === 'string') return { then: answer }
    if (typeof answer === 'function') return answer(found)
    return answer.tool ? { ...answer, steps: [answer] } : answer
  }
  return { then: 'Everything in this note looks ready for Saturday.' }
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
    const { model, messages } = JSON.parse(body)
    const asked = texts(messages.findLast((message) => message.role === 'user').content)
    const suggesting = messages[0].content.startsWith('Someone is writing a note')
    const answer = suggesting ? { then: nextWords(asked[0]) } : answerTo(asked)
    if (process.env.DEBUG) console.error(asked.map((text) => text.slice(0, 300)))
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, finish_reason = null) =>
      response.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`)
    const naming = messages[0].content.startsWith('Name a chat')
    const said = messages.slice(messages.findLastIndex((message) => message.role === 'user'))
    const made = said.filter((message) => message.tool_calls).length
    const calls = !naming && [answer.steps?.[made] ?? []].flat()
    if (slow && !suggesting) await sleep(made ? 700 : 1100)
    if (calls.length) {
      send({
        tool_calls: calls.map(({ tool, args }, index) => ({
          index,
          id: `call_${made}_${index}`,
          type: 'function',
          function: { name: tool, arguments: JSON.stringify(args) },
        })),
      })
      send({}, 'tool_calls')
    } else {
      const text = (naming ? answer.title : answer.then) ?? 'Saturday'
      for (const content of slow ? text.split(/(?<= )/) : [text]) {
        send({ content })
        if (slow && !suggesting) await sleep(text.length > 400 ? 12 : 40)
      }
      send({}, 'stop')
    }
    const read = Math.round(body.length / 4)
    const cost = (read * 1.5 + 4000) / 1e6 / (model === 'aurora-small' ? 12 : 1)
    const usage = { prompt_tokens: read, completion_tokens: 400, cost }
    response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`)
    response.end('data: [DONE]\n\n')
  })
  return new Promise((ready) => server.listen(port, '127.0.0.1', () => ready(server)))
}

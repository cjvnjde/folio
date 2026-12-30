import Fuse from 'fuse.js'
import { getEmojis, type Emoji, type Group } from 'unicode-emoji'
import { skinTones, type SkinTone, type Toned } from './emojiState'
import { normalize } from './normalize'

export interface Choice {
  item: Emoji
  group: Group
  // Words of the emoji's own name, then its keywords and subgroup.
  name: string[]
  words: string[]
  // The name, its words joined without spaces, then the keywords.
  text: string
  // Skin-tone variants for this emoji, when it supports them.
  tones?: Partial<Record<Toned, Emoji>>
  // A skin tone variation of another emoji (excluded from the default grid).
  variant: boolean
}

const toneModifiers = /[\u{1F3FB}-\u{1F3FF}]/gu
const toneByModifier = new Map<string, Toned>(
  skinTones
    .filter((t): t is Exclude<(typeof skinTones)[number], { value: '' }> => !!t.modifier)
    .map((t) => [t.modifier, t.value]),
)
const stripToneWords = (description: string) =>
  description.replace(/: (?:light|medium-light|medium|medium-dark|dark) skin tone(?:, )?/, (part) =>
    part.endsWith(', ') ? ': ' : '',
  )

// Plain emoji shown in the grid (base emoji plus non-tone hair, beard and family variants).
export const choices: Choice[] = []
// Every emoji including skin-tone variations, for pasting, AI suggestions and explicit tone search.
const allChoices: Choice[] = []
const baseByEmoji = new Map<string, Choice>()

for (const base of getEmojis()) {
  const words = normalize(`${base.keywords.join(' ')} ${base.subgroup.replace(/-/g, ' ')}`).split(/[\s:,]+/)
  const byDescription = new Map<string, Choice>()
  function make(item: Emoji, variant: boolean): Choice {
    const description = normalize(item.description)
    const name = description.split(/[\s:,]+/).filter(Boolean)
    return {
      item,
      group: base.group,
      name,
      words: [...name, ...words],
      text: `${description} ${name.join('')} ${words.join(' ')}`,
      variant,
    }
  }
  const plain = make(base, false)
  choices.push(plain)
  allChoices.push(plain)
  byDescription.set(base.description, plain)
  baseByEmoji.set(base.emoji, plain)

  // First pass: non-skin-tone variations (hair, beard, family) stay in the grid as their own tiles.
  for (const item of base.variations ?? []) {
    if (toneModifiers.test(item.emoji)) {
      toneModifiers.lastIndex = 0
      continue
    }
    const entry = make(item, false)
    choices.push(entry)
    allChoices.push(entry)
    byDescription.set(item.description, entry)
    baseByEmoji.set(item.emoji, entry)
  }

  // Second pass: attach single-tone variants to their plain tile, and index all variants for lookup.
  for (const item of base.variations ?? []) {
    const mods = item.emoji.match(toneModifiers)
    if (!mods) continue
    const entry = make(item, true)
    allChoices.push(entry)
    const unique = new Set(mods)
    if (unique.size === 1) {
      const tone = toneByModifier.get(mods[0])
      const key = stripToneWords(item.description)
      const owner = byDescription.get(key) ?? plain
      if (tone) {
        owner.tones ??= {}
        owner.tones[tone] ??= item
      }
      baseByEmoji.set(item.emoji, owner)
    } else {
      baseByEmoji.set(item.emoji, plain)
    }
  }
}

const known = new Map(allChoices.map((choice) => [choice.item.emoji, choice]))
// Models often omit the emoji presentation selector. Accept either form.
const bare = (emoji: string) => emoji.replace(/\uFE0F/g, '')
const knownBare = new Map(allChoices.map((choice) => [bare(choice.item.emoji), choice]))
const baseBare = new Map([...baseByEmoji.entries()].map(([emoji, choice]) => [bare(emoji), choice]))

export const findEmoji = (emoji: string) => known.get(emoji) ?? knownBare.get(bare(emoji))
/** The plain grid tile an emoji (or any of its skin-tone variants) belongs to. */
export const baseOf = (emoji: string) => baseByEmoji.get(emoji) ?? baseBare.get(bare(emoji))

/** Returns the emoji rendered in the requested skin tone, or the plain emoji when it has none. */
export function emojiForTone(choice: Choice, tone: SkinTone): Emoji {
  if (!tone || !choice.tones) return choice.item
  return choice.tones[tone] ?? choice.item
}

/** All six skin-tone options for an emoji, or empty when the emoji does not take skin tones. */
export function toneChoices(choice: Choice): { tone: SkinTone; label: string; item: Emoji }[] {
  if (!choice.tones) return []
  return skinTones.flatMap(({ value, label }) => {
    const item = value ? choice.tones![value] : choice.item
    return item ? [{ tone: value, label, item }] : []
  })
}

// Ideas people search for that emoji names and keywords rarely contain.
// Each concept adds phrases to look for in emoji names and keywords.
const concepts: [string[], string[]][] = [
  [
    ['happy', 'glad', 'joy', 'cheerful', 'positive', 'smile', 'smiley'],
    ['smiling', 'grinning', 'joy', 'beaming'],
  ],
  [
    ['sad', 'unhappy', 'upset', 'grief', 'sorrow'],
    ['crying', 'frowning', 'disappointed', 'tear', 'pensive'],
  ],
  [
    ['angry', 'mad', 'furious', 'annoyed'],
    ['angry', 'pouting', 'rage', 'steam'],
  ],
  [
    ['love', 'romance', 'crush', 'valentine'],
    ['heart', 'kiss', 'love'],
  ],
  [
    [
      'money',
      'finance',
      'budget',
      'expense',
      'expenses',
      'salary',
      'invoice',
      'invoices',
      'cost',
      'price',
      'pay',
      'payment',
      'tax',
      'taxes',
      'accounting',
      'bookkeeping',
      'investing',
      'investment',
    ],
    ['money', 'dollar', 'coin', 'bank', 'credit card', 'receipt', 'chart increasing'],
  ],
  [
    ['work', 'job', 'office', 'career', 'business', 'company'],
    ['briefcase', 'office', 'building', 'necktie'],
  ],
  [
    ['idea', 'ideas', 'insight', 'brainstorm', 'inspiration', 'creative'],
    ['light bulb', 'brain', 'sparkles', 'thought balloon'],
  ],
  [
    ['code', 'coding', 'programming', 'developer', 'software', 'dev', 'engineering', 'tech'],
    ['laptop', 'computer', 'keyboard', 'technologist', 'gear', 'bug'],
  ],
  [
    [
      'note',
      'notes',
      'writing',
      'write',
      'journal',
      'diary',
      'draft',
      'docs',
      'document',
      'documents',
      'documentation',
      'paperwork',
      'paper',
      'papers',
      'forms',
      'form',
    ],
    ['memo', 'notebook', 'pencil', 'writing hand', 'page facing up', 'ledger'],
  ],
  [
    ['plan', 'planning', 'schedule', 'agenda', 'todo', 'task', 'tasks', 'checklist', 'roadmap'],
    ['calendar', 'clipboard', 'check mark', 'pushpin', 'spiral notepad'],
  ],
  [
    ['meeting', 'meetings', 'call', 'discussion', 'standup'],
    ['speech balloon', 'handshake', 'busts in silhouette', 'telephone', 'calendar'],
  ],
  [
    ['travel', 'trip', 'vacation', 'holiday', 'journey', 'flight'],
    ['airplane', 'luggage', 'beach', 'world map', 'globe', 'passport'],
  ],
  [
    ['home', 'house', 'household', 'apartment'],
    ['house', 'home', 'key'],
  ],
  [
    ['health', 'fitness', 'workout', 'gym', 'exercise', 'training'],
    ['flexed biceps', 'running', 'weight lifting', 'heart', 'apple', 'stethoscope'],
  ],
  [
    ['medical', 'doctor', 'medicine', 'hospital', 'sick', 'ill'],
    ['pill', 'syringe', 'stethoscope', 'hospital', 'thermometer', 'health worker'],
  ],
  [
    ['food', 'recipe', 'recipes', 'cooking', 'cook', 'meal', 'kitchen', 'dinner', 'lunch', 'breakfast'],
    ['cooking', 'fork and knife', 'pot of food', 'cook', 'bowl', 'plate'],
  ],
  [
    ['music', 'song', 'songs', 'playlist', 'audio', 'podcast'],
    ['musical note', 'headphone', 'guitar', 'microphone', 'radio'],
  ],
  [
    ['learn', 'learning', 'study', 'school', 'education', 'course', 'class', 'university', 'lecture'],
    ['books', 'graduation cap', 'school', 'pencil', 'student', 'teacher'],
  ],
  [
    ['science', 'research', 'experiment', 'lab', 'biology', 'chemistry', 'physics'],
    ['microscope', 'test tube', 'dna', 'telescope', 'atom', 'alembic'],
  ],
  [
    ['danger', 'warning', 'alert', 'important', 'urgent', 'caution', 'risk'],
    ['warning', 'exclamation', 'police car light', 'fire', 'no entry', 'siren'],
  ],
  [
    ['done', 'complete', 'completed', 'finished', 'success', 'win', 'achievement', 'goal', 'goals'],
    ['check mark', 'trophy', 'party popper', 'medal', 'direct hit', 'star'],
  ],
  [
    ['fast', 'speed', 'quick', 'launch', 'startup', 'ship', 'release'],
    ['rocket', 'high voltage', 'racing car', 'zap'],
  ],
  [
    ['security', 'secure', 'password', 'passwords', 'secret', 'private', 'privacy', 'auth', 'login'],
    ['locked', 'key', 'shield', 'closed lock'],
  ],
  [
    ['time', 'deadline', 'clock', 'timer', 'hour', 'late', 'history'],
    ['clock', 'hourglass', 'stopwatch', 'alarm', 'timer'],
  ],
  [
    ['weather', 'forecast', 'climate'],
    ['sun', 'cloud', 'rain', 'snowflake', 'umbrella', 'rainbow'],
  ],
  [
    ['nature', 'garden', 'gardening', 'plant', 'plants', 'green', 'eco', 'environment'],
    ['seedling', 'herb', 'potted plant', 'tree', 'flower', 'leaf'],
  ],
  [
    ['pet', 'pets', 'animal', 'animals'],
    ['dog', 'cat', 'paw prints', 'rabbit'],
  ],
  [
    ['party', 'celebrate', 'celebration', 'birthday', 'anniversary', 'event', 'events'],
    ['party popper', 'balloon', 'birthday cake', 'confetti', 'wrapped gift'],
  ],
  [
    ['family', 'kids', 'children', 'parent', 'parents', 'baby'],
    ['family', 'baby', 'child', 'house'],
  ],
  [
    ['photo', 'photos', 'picture', 'pictures', 'image', 'images', 'photography'],
    ['camera', 'framed picture', 'mobile phone'],
  ],
  [
    ['video', 'videos', 'movie', 'movies', 'film', 'films', 'cinema', 'watch', 'tv', 'series'],
    ['clapper', 'film', 'movie camera', 'television', 'popcorn'],
  ],
  [
    ['game', 'games', 'gaming', 'play'],
    ['video game', 'joystick', 'game die', 'chess pawn', 'puzzle'],
  ],
  [
    ['shopping', 'shop', 'buy', 'purchase', 'store', 'groceries', 'grocery', 'wishlist'],
    ['shopping cart', 'shopping bags', 'department store', 'convenience store', 'gift'],
  ],
  [
    ['mail', 'email', 'inbox', 'letter', 'message', 'messages', 'newsletter'],
    ['envelope', 'e-mail', 'incoming envelope', 'speech balloon', 'mailbox'],
  ],
  [
    ['phone', 'mobile', 'contact', 'contacts'],
    ['telephone', 'mobile phone', 'address book'],
  ],
  [
    ['ai', 'robot', 'bot', 'assistant', 'llm', 'gpt', 'agent', 'automation', 'machine'],
    ['robot', 'sparkles', 'brain', 'gear'],
  ],
  [
    [
      'data',
      'chart',
      'charts',
      'analytics',
      'stats',
      'statistics',
      'metrics',
      'report',
      'reports',
      'dashboard',
      'kpi',
    ],
    ['chart', 'bar chart', 'chart increasing', 'clipboard', 'abacus'],
  ],
  [
    ['bug', 'bugs', 'issue', 'issues', 'error', 'errors', 'crash', 'debug', 'incident'],
    ['bug', 'lady beetle', 'warning', 'collision', 'fire'],
  ],
  [
    [
      'tool',
      'tools',
      'settings',
      'setting',
      'config',
      'configuration',
      'setup',
      'admin',
      'maintenance',
      'fix',
      'repair',
    ],
    ['gear', 'hammer and wrench', 'wrench', 'toolbox', 'screwdriver'],
  ],
  [
    ['book', 'books', 'reading', 'read', 'library', 'novel', 'literature'],
    ['books', 'open book', 'bookmark', 'glasses'],
  ],
  [
    ['art', 'design', 'paint', 'painting', 'draw', 'drawing', 'sketch', 'ui', 'ux', 'color', 'colors'],
    ['artist palette', 'paintbrush', 'crayon', 'art', 'pencil', 'framed picture'],
  ],
  [
    ['sport', 'sports', 'football', 'soccer', 'team sport'],
    ['soccer ball', 'basketball', 'trophy', 'medal'],
  ],
  [
    ['car', 'cars', 'drive', 'driving', 'vehicle', 'transport', 'commute'],
    ['automobile', 'bus', 'train', 'bicycle', 'fuel pump'],
  ],
  [
    [
      'cloud',
      'server',
      'servers',
      'database',
      'storage',
      'backup',
      'infrastructure',
      'hosting',
      'deploy',
      'deployment',
    ],
    ['cloud', 'file cabinet', 'card file box', 'floppy disk', 'computer disk', 'package'],
  ],
  [
    ['world', 'global', 'international', 'internet', 'web', 'website', 'online'],
    ['globe', 'world map', 'spider web', 'link'],
  ],
  [
    ['question', 'questions', 'help', 'faq', 'support', 'ask'],
    ['question mark', 'information', 'sos', 'raising hand'],
  ],
  [
    ['archive', 'archives', 'old', 'legacy', 'box', 'files', 'folder', 'folders'],
    ['card file box', 'file folder', 'package', 'file cabinet', 'open file folder'],
  ],
  [
    ['link', 'links', 'bookmark', 'bookmarks', 'reference', 'references', 'resources'],
    ['link', 'bookmark', 'paperclip', 'books'],
  ],
  [
    ['target', 'objective', 'objectives', 'focus', 'okr', 'okrs', 'mission'],
    ['direct hit', 'trophy', 'flag', 'compass'],
  ],
  [
    ['growth', 'grow', 'progress', 'improve', 'improvement', 'improvements', 'better'],
    ['chart increasing', 'seedling', 'up arrow', 'sparkles', 'rocket'],
  ],
  [
    ['team', 'people', 'collaboration', 'community', 'group', 'users', 'customers', 'hr', 'hiring'],
    ['people', 'handshake', 'busts in silhouette', 'family'],
  ],
  [
    ['think', 'thinking', 'thoughts', 'reflection', 'philosophy', 'mind'],
    ['thinking face', 'brain', 'thought balloon'],
  ],
  [
    ['sleep', 'sleeping', 'tired', 'rest', 'bed', 'night'],
    ['sleeping', 'zzz', 'bed', 'crescent moon'],
  ],
  [
    ['magic', 'magical', 'fantasy', 'wizard', 'dream', 'dreams'],
    ['sparkles', 'crystal ball', 'magic wand', 'mage', 'unicorn'],
  ],
  [
    ['energy', 'power', 'electric', 'electricity', 'battery', 'charge'],
    ['high voltage', 'battery', 'electric plug', 'light bulb'],
  ],
  [
    ['news', 'blog', 'article', 'articles', 'press', 'announcement', 'announcements'],
    ['newspaper', 'megaphone', 'loudspeaker', 'rolled-up newspaper'],
  ],
  [
    ['location', 'place', 'places', 'map', 'maps', 'address', 'city'],
    ['round pushpin', 'world map', 'compass', 'cityscape'],
  ],
  [
    ['legal', 'law', 'contract', 'contracts', 'policy', 'policies', 'compliance', 'rules'],
    ['balance scale', 'page with curl', 'scroll', 'judge', 'classical building'],
  ],
  [
    ['question answer', 'interview', 'interviews', 'chat', 'conversation', 'feedback', 'review', 'reviews'],
    ['speech balloon', 'left speech bubble', 'thought balloon', 'memo'],
  ],
  [
    ['inbox', 'later', 'someday', 'backlog', 'queue', 'waiting'],
    ['inbox tray', 'hourglass', 'card index', 'spiral notepad'],
  ],
  [
    ['cool', 'awesome', 'nice', 'great'],
    ['smiling face with sunglasses', 'fire', 'star', 'hundred points', 'thumbs up'],
  ],
  [
    ['coffee', 'tea', 'cafe', 'break'],
    ['hot beverage', 'teacup without handle', 'coffee'],
  ],
  [
    ['holiday', 'christmas', 'xmas', 'winter'],
    ['christmas tree', 'snowflake', 'snowman', 'wrapped gift'],
  ],
]
// Phrases match whole words: "key" is not in "monkey", nor "joy" in "joystick".
const conceptIndex = new Map<string, RegExp[]>()
for (const [names, phrases] of concepts) {
  const patterns = phrases.map((phrase) => new RegExp(`(?:^| )${phrase}(?= |$)`))
  for (const name of names) conceptIndex.set(name, patterns)
}

// Close spellings come from Fuse.js: about one typo per three letters, as
// in note search, starting at the beginning of a word. Words under four
// letters must match exactly.
const fuzzy = (term: string) => term.length >= 4
let vocabulary: Fuse<string> | undefined
function words() {
  if (vocabulary) return vocabulary
  const all = new Set(choices.flatMap((choice) => choice.words).filter(Boolean))
  return (vocabulary = new Fuse([...all], {
    location: 0,
    distance: 10,
    threshold: 0.34,
    ignoreFieldNorm: true,
    includeScore: true,
  }))
}
// Closer spellings rank higher, then words of about the query's length.
function closeWords(term: string) {
  const close = new Map<string, number>()
  if (fuzzy(term))
    for (const { item, score = 1 } of words().search(term))
      close.set(item, 4 - 3 * score - Math.abs(item.length - term.length) / 10)
  return close
}
// A misspelled idea pulls in every emoji for it, so allow fewer typos there:
// one below eight letters, two from eight, in a name of about the same length.
const conceptNames = new Fuse([...conceptIndex.keys()].filter(fuzzy), {
  ignoreLocation: true,
  ignoreFieldNorm: true,
  includeScore: true,
  threshold: 0.25,
})

// How well one query word matches a word: exact, prefix, inside the word,
// or a close spelling of the word or of its beginning.
function match(term: Term, word: string) {
  if (word === term.text) return 10
  if (word.startsWith(term.text)) return 8
  if (term.text.length >= 3 && word.includes(term.text)) return 5
  return term.close.get(word) ?? 0
}

interface Term {
  text: string
  phrases?: RegExp[]
  // The word names the concept itself, not a close spelling of it.
  exact: boolean
  // Words from emoji names and keywords spelled close to this one, by score.
  close: Map<string, number>
  // Scores by word. Most words recur across thousands of emoji.
  cache: Map<string, number>
}

function wordScore(term: Term, words: string[]) {
  let score = 0
  for (const word of words) {
    let value = term.cache.get(word)
    if (value === undefined) term.cache.set(word, (value = match(term, word)))
    if (value === 10) return 10
    score = Math.max(score, value)
  }
  return score
}

// The concept a query word stands for, allowing a typo in longer words.
function concept(term: string): RegExp[] | undefined {
  const exact = conceptIndex.get(term)
  if (exact || !fuzzy(term)) return exact
  const typos = term.length >= 8 ? 2 : 1
  // Fuse scores typos per letter when location is ignored.
  const found = conceptNames
    .search(term)
    .find(
      ({ item, score = 1 }) =>
        Math.round(score * term.length) <= typos && Math.abs(item.length - term.length) <= typos,
    )
  return found && conceptIndex.get(found.item)
}

function termScore(term: Term, choice: Choice) {
  const own = wordScore(term, choice.name)
  let score = Math.max(own ? own + 2 : 0, wordScore(term, choice.words))
  // "lightbulb" for "light bulb".
  if (!score && term.text.length >= 5 && choice.text.includes(term.text)) score = 6
  const { phrases } = term
  if (!phrases) return score
  // An emoji named for the idea ranks with exact names; one that only lists
  // it among its keywords ranks with good keyword matches. Earlier phrases
  // are the more typical picture of the idea.
  let related = 0
  const name = choice.name.join(' ')
  phrases.forEach((phrase, index) => {
    if (!phrase.test(choice.text)) return
    const value = (phrase.test(name) ? (term.exact ? 11 : 9) : 6) - index / 20
    related = Math.max(related, value)
  })
  return Math.max(score, related)
}

const explicitTone = /\b(?:skin|tone)\b/
const toneWord = /\b(?:light|dark|medium)\b/

function rank(terms: Term[], search: string, pool: Choice[], tones: boolean) {
  const scored: { choice: Choice; score: number; index: number; last: boolean; matched: number }[] = []
  pool.forEach((choice, index) => {
    let total = 0,
      matched = 0
    for (const term of terms) {
      const score = termScore(term, choice)
      if (score) matched++
      total += score
    }
    if (!matched) return
    const name = choice.name.join(' ')
    if (name === search) total += 6
    else if (choice.text.startsWith(search)) total += 1
    // "red heart" is a heart, "heart decoration" a decoration.
    if (choice.name.at(-1) === terms.at(-1)!.text) total += 2
    // Among equal matches, a shorter name is usually the plainer emoji.
    total += 0.9 / choice.name.length
    scored.push({ choice, score: total, index, last: choice.variant && !tones, matched })
  })
  const all = scored.filter(({ matched }) => matched === terms.length)
  const shown = all.length || terms.length < 2 ? all : scored
  // Skin tone variations follow plain emoji unless asked for.
  return {
    exact: all.length > 0,
    list: shown
      .sort(
        (a, b) =>
          b.matched - a.matched || Number(a.last) - Number(b.last) || b.score - a.score || a.index - b.index,
      )
      .map(({ choice }) => choice),
  }
}

// Rank emoji for a query. Every word must match by name, keyword, a close
// spelling or a related idea. When nothing matches every word of a longer
// description, emoji matching the most words come first. Emoji typed or
// pasted into the search match themselves. Ties keep Unicode order.
export function searchEmoji(query: string, pool: Choice[] = choices) {
  const search = normalize(query.trim())
  if (!search) return pool
  const typed = findEmoji(query.trim())
  if (typed) return [typed]
  const terms: Term[] = search
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((text) => ({
      text,
      phrases: concept(text),
      exact: conceptIndex.has(text),
      close: closeWords(text),
      cache: new Map(),
    }))
  const defaultPool = pool === choices
  const asksTone = explicitTone.test(search)
  if (defaultPool && asksTone) return rank(terms, search, allChoices, true).list
  const plain = rank(terms, search, pool, false)
  // "thumbs up dark" names a skin tone without writing "skin": fall back to all variants
  // only when plain emoji did not match every word.
  if (defaultPool && !plain.exact && terms.length >= 2 && toneWord.test(search)) {
    const toned = rank(terms, search, allChoices, true)
    if (toned.exact) return toned.list
  }
  return plain.list
}

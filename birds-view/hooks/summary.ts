// What the model is asked and how its answer is read. No engine calls here.
import type { Board, Bullet, Saved } from '../types'
import { capped, glyphOf, SECTIONS, wordOf } from './sections'
import type { SectionKey } from './sections'

/** What parts a bullet's short form from its long one, as the model is asked to write it. */
const SEPARATOR = ' || '

/** A bullet as the model writes it: the short form, then the long one after the separator when it has one. */
const written = ({ short, long }: Bullet) => (long === undefined ? short : short + SEPARATOR + long)

/** The fullest wording of a bullet: its long form where the model gave one. */
const fullest = ({ short, long }: Bullet) => long ?? short

/** The board in Markdown, each bullet as `line` words it, `- none` under an empty section. */
export const boardText = (board: Pick<Board, 'items'>, line: (b: Bullet) => string = fullest) =>
  SECTIONS.map(({ key, heading }) => {
    const items = board.items[key] ?? []

    return [`## ${heading}`, ...(items.length > 0 ? items.map(b => `- ${line(b)}`) : ['- none'])].join('\n')
  }).join('\n\n')

/**
 * How every bullet is written, in both forms: first who reads it and when, since the altitude follows from that, then
 * the few rules that matter for one line. Written for Opus 5.6: it gives the reader and the reason
 * and leaves the wording to the model, with no lists of banned words. It was measured: measure again before changing it. No line
 * here may hold the separator or start with `##`: the parser and the previous summary read those.
 */
const STYLE = [
  'The person glances at this board beside the conversation, often coming back from other work, to recall where things stand and what waits on them. So each bullet, in both forms, reads on its own to someone who has not seen the transcript:',
  "- Stay at bird's-eye level: milestones, outcomes, decisions and questions, in the person's terms, leading with what changes for them. Leave out file, function and command names, commit SHAs, flags, ticket or PR numbers, counts, and labels the conversation made up. The transcript keeps those.",
  '- The point comes first and the reason after it, since the eye may stop there. In Japanese, finish the sentence that makes the point, then give the reason (…した。…ため). Where the reason is plain, as in most goals and questions, add what makes the point clearer instead.',
  '- The long form never zooms in to implementation.',
  '- One idea per bullet, in plain words and the active voice, with nothing that adds no fact. Use a period or a comma (。、), not a dash, with no period at the end of the bullet, and full-width marks (？) in Japanese.',
]

/** `name` is the session's current name, '' when it has none yet. */
export const buildPrompt = (previous: Board | undefined, name: string) =>
  [
    // Opus 5.6 is steered by effort, not by prose about thinking. This line stays because it was measured: without it,
    // a session at xhigh spends about four times the tokens on the same board.
    'You have no tools. Answer straight away without thinking it over.',
    'Summarize this whole session so far. A parser reads the answer, so start at line 1 below, with nothing before or after and no code fence.',
    '',
    'Line 1: "emoji: " and one emoji that stands for the session now.',
    name
      ? `The session is named "${name}". Only if the conversation has drifted away from that name, write line 2 as "name: " and a better one; otherwise skip line 2.`
      : 'Line 2: "name: " and a name for the session.',
    'A name centres on the goal from the start, not the latest detour, names the thing being worked on, and stays near 20 characters.',
    `Then these ${SECTIONS.length} sections, headings exactly as written:`,
    '',
    ...SECTIONS.map(s => `## ${s.heading}`),
    '',
    `- Under each heading, one line per bullet, written "- <short>${SEPARATOR}<long>", and no more bullets than its line below allows.`,
    '- <short> is about 25 characters, about 15 in Japanese. <long> is about 52, about 30 in Japanese. A wide pane shows <long> alone, in place of <short>, only when it fits on one row, so keep to that length. <long> opens with the point of <short>, naming what it is about, and the context or the reason comes after it.',
    '- "- none" when a section has nothing.',
    ...SECTIONS.map(s => `- ${wordOf(s.key)} (at most ${s.max} bullet${s.max === 1 ? '' : 's'}) ${s.rule}`),
    '- Write the bullets in the language the person writes in.',
    '',
    ...STYLE,
    ...(previous
      ? [
          '',
          'The previous summary follows. Update it rather than starting over:',
          '- the rules above outrank it: rewrite any bullet that breaks one',
          '- keep every other bullet that is still true word for word, both its forms',
          `- drop answered questions from ${wordOf('open')}, and move what got decided to ${wordOf('done')}`,
          `- keep ${wordOf('goal')} and ${wordOf('done')} even if the early conversation was compacted away`,
          `- past a section's limit, merge or drop the least important bullets, and in ${wordOf('done')} the oldest`,
          '',
          boardText(previous, written),
        ]
      : []),
  ].join('\n')

const LEAD = /^(?:emoji|name|絵文字|名前)\s*[:：]/i
const HEADING = /^#{1,6}\s+(.+)$/
const BULLET = /^[-*•]\s+(.*)$/
// The separator as it may come back: two or more bars, ASCII or full-width, spaces around them or not.
const SPLIT = /\s*[|｜]{2,}\s*/g

/**
 * A bullet's text read into its two forms, split at the first separator outside a `code` span so bars in
 * code stay. With nothing after the separator, or no separator, it is the short form alone; with nothing
 * before it, the long form stands in as the short. Null when there is no text at all.
 */
const readBullet = (text: string): Bullet | null => {
  const at = [...text.matchAll(SPLIT)].find(m => text.slice(0, m.index).split('`').length % 2 === 1)
  const head = (at ? text.slice(0, at.index) : text).trim()
  const tail = at ? text.slice(at.index + at[0].length).trim() : ''
  const short = head || tail
  if (short === '') return null

  return tail === '' || tail === short ? { short } : { short, long: tail }
}

/**
 * Reads the model's answer into a board, or null when no section heading in it matched. Each section keeps
 * at most its `max` bullets. Fences and anything before the first `emoji:`, `name:` or heading line are
 * dropped; a heading is matched by its emoji, so translated words still read.
 */
export const readAnswer = (raw: string): Omit<Board, 'at'> | null => {
  const lines = raw
    .split('\n')
    .map(l => l.trim())
    .filter(l => !l.startsWith('```'))
  const first = lines.findIndex(l => LEAD.test(l) || HEADING.test(l))
  if (first === -1) return null

  const board: Omit<Board, 'at'> = { items: {} }
  let key: SectionKey | null = null
  let isInSections = false
  for (const line of lines.slice(first)) {
    const heading = HEADING.exec(line)?.[1]
    if (heading !== undefined) {
      key = SECTIONS.find(s => heading.includes(glyphOf(s.heading)))?.key ?? null
      isInSections ||= key !== null
      continue
    }
    if (!isInSections) {
      const emoji = /^(?:emoji|絵文字)\s*[:：]\s*(\S+)/i.exec(line)?.[1]
      const name = /^(?:name|名前)\s*[:：]\s*(.+)$/i.exec(line)?.[1]
      if (emoji) board.emoji = [...emoji].slice(0, 8).join('')
      if (name) board.name = name.trim().replace(/^["「『]|["」』]$/g, '').slice(0, 60)
      continue
    }
    const item = readBullet(BULLET.exec(line)?.[1] ?? '')
    if (key === null || item === null || /^(none|なし)$/i.test(item.short)) continue
    board.items[key] = capped(key, [...(board.items[key] ?? []), item])
  }

  return isInSections ? board : null
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** A bullet read back from the store, or null when the entry isn't one. */
const savedBullet = (value: unknown): Bullet | null => {
  if (!isRecord(value) || typeof value.short !== 'string' || value.short === '') return null

  return typeof value.long === 'string' && value.long !== '' ? { short: value.short, long: value.long } : { short: value.short }
}

/** A board read back from the store with the turns it was behind, the name and the cost, or null when the value isn't one. */
export const readSaved = (value: unknown): Saved | null => {
  if (!isRecord(value) || typeof value.at !== 'number' || !isRecord(value.items)) return null
  const board: Board = { items: {}, at: value.at }
  for (const { key } of SECTIONS) {
    const list = value.items[key]
    if (Array.isArray(list)) board.items[key] = list.map(savedBullet).filter((b): b is Bullet => b !== null)
  }
  if (typeof value.emoji === 'string') board.emoji = value.emoji
  if (typeof value.name === 'string') board.name = value.name
  const behind = typeof value.behind === 'number' && value.behind > 0 ? Math.floor(value.behind) : 0
  // A record without a name or a cost still reads: '' and 0 stand in.
  const title = typeof value.title === 'string' ? value.title : ''
  const spent = typeof value.spent === 'number' && Number.isFinite(value.spent) && value.spent > 0 ? value.spent : 0

  return { board, behind, title, spent }
}

/** `16:52`: the local hour and minute, the seconds dropped. */
const hhmm = (at: number) => {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Whether this machine's clock says nothing of the person's: a session in the cloud runs in UTC, wherever they are, and
 * the engine does not tell their zone. An hour of the day would then be wrong, so the pane says how long ago instead.
 */
export const isAwayClock = () => /^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC')

/**
 * The summary's own name for a session in the cloud whose name bv cannot read: an app there may show a name of its own
 * that never reaches the transcript. It heads the pane in place of the id, and is not offered as a rename.
 */
export const standInName = (board: Board | null, title: string) => (title === '' && isAwayClock() ? board?.name : undefined)

/** `just now`, `5m ago`, `3h ago`, `2d ago`. */
export const ago = (at: number, now: number) => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`

  return minutes < 24 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / (24 * 60))}d ago`
}

/** `YYYY-MM-DD 16:52`: the full local date and minute, for a header with room for it. */
export const stamp = (at: number) => {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm(at)}`
}

/** `16:52`, or `12/2 16:52` on another day. */
export const clock = (at: number, now: number) => {
  const d = new Date(at)
  const day = d.toDateString() === new Date(now).toDateString() ? '' : `${d.getMonth() + 1}/${d.getDate()} `

  return `${day}${hhmm(at)}`
}

/** The newest session name in a transcript's tail: a /rename first, else the automatic title. */
export const pickTitle = (tail: string) => {
  const last = (re: RegExp) => {
    let found: string | undefined
    for (const m of tail.matchAll(re)) found = m[1]
    try {
      return found === undefined ? undefined : (JSON.parse(`"${found}"`) as string)
    } catch {
      return undefined
    }
  }

  return last(/"customTitle":"((?:[^"\\]|\\.)*)"/g) ?? last(/"aiTitle":"((?:[^"\\]|\\.)*)"/g)
}

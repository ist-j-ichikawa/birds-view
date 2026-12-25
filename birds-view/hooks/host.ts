// The engine, as the rest of the mod uses it. Each member is one engine call and what it falls back to,
// so a call the engine lacks, refuses or answers in another shape reads as a default here instead of
// throwing into the logic. Every answer is read here: past this file, a value has the type it claims.
import type { EngineInterface, ModelUsage, RenderSurface } from 'claude-code'

import type { Cache, Saved } from '../types'
import { isRecord, pickTitle, readSaved } from './summary'

const PANE = 'birds-view'
const TITLE = "Bird's view"
const BAR = 'birds-view'
// Each value is a board, its bullets in both lengths, with `behind`, `title` and `spent` beside its fields.
const BOARD_KEY = 'board5:'
const KEEP_MS = 8 * 24 * 60 * 60 * 1000
// The person's choice to keep the pane shut, one key per session, so a new session opens it again. Dated, so it ages
// out with the boards.
const CLOSED_KEY = 'closed:'
// Their choice to have it open, kept the same way: a session in the cloud opens it unasked only after that.
const OPENED_KEY = 'opened:'
const SHORT_TAIL = 64 * 1024
const LONG_TAIL = 256 * 1024
// Read each minute and at each turn's end while a command runs, so an end written between two reads is within it.
const TASKS_TAIL = 1024 * 1024
const DESCRIPTION = "Bird's view: the session's goal, where it stands, what waits on you, the next step and what was decided"

/** What a failed call answers in place of a value, with the error's words. */
class Refused {
  constructor(readonly reason: string) {}
}

/**
 * Makes one engine call. A member the engine lacks, a synchronous throw and a rejection all resolve a
 * Refused, so nothing escapes it; what the call answers stays unknown until the member reads it.
 */
const safe = async (call: () => unknown): Promise<unknown> => {
  try {
    return await call()
  } catch (err) {
    return new Refused(String(err))
  }
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * The prompt cache as the engine reported it; `unknown` for an answer of any other shape. A `ttl` not
 * written like `5m` or `1h` is dropped, and so is an expiry that is not a time.
 */
export const cacheOf = (promptCache: unknown): Cache => {
  if (!isRecord(promptCache) || typeof promptCache.isWarm !== 'boolean') return { state: 'unknown' }
  const { ttl, expiresAt } = promptCache
  const isWarm = promptCache.isWarm
  const cache: Cache = { state: isWarm ? 'warm' : 'cold' }
  if (typeof ttl === 'string' && /^\d+[smh]$/.test(ttl)) cache.ttl = ttl
  if (isWarm && typeof expiresAt === 'number' && Number.isFinite(expiresAt)) cache.expiresAt = Math.floor(expiresAt / 60_000) * 60_000

  return cache
}

/** A call's four token counts, each a count or 0; undefined when the answer carries none. */
const usageOf = (u: unknown): ModelUsage | undefined => {
  if (!isRecord(u)) return undefined
  const count = (key: keyof ModelUsage) => {
    const n = u[key]

    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
  }

  return {
    input_tokens: count('input_tokens'),
    output_tokens: count('output_tokens'),
    cache_read_input_tokens: count('cache_read_input_tokens'),
    cache_creation_input_tokens: count('cache_creation_input_tokens'),
  }
}

/** The fork's text or why there is none, with what it cost on every arm that made a request. */
export type Forked = ({ text: string } | { reason: string }) & { usage?: ModelUsage }

const forkOf = (r: unknown): Forked => {
  if (r instanceof Refused) return { reason: r.reason }
  if (!isRecord(r)) return { reason: 'no answer' }
  const usage = usageOf(r.usage)
  if (r.isAnswered === true) return typeof r.text === 'string' ? { text: r.text, usage } : { reason: 'no answer', usage }
  if (r.reason === 'api-error') {
    const why = r.status ?? r.error

    return { reason: why === undefined || why === null ? 'API error' : `API error ${String(why)}`, usage }
  }

  return { reason: typeof r.reason === 'string' ? r.reason : 'no answer', usage }
}

/** The command a Bash call left running in the background, by the call's own description; null when it left none. */
export const shellOf = (call: unknown, done: unknown): { id: string; task: string } | null => {
  const id = isRecord(done) && isRecord(done.result) ? textOf(done.result.backgroundTaskId) : ''
  if (id === '' || !isRecord(call)) return null
  const task = (textOf(call.description) || textOf(call.command)).replace(/\s+/g, ' ').trim()

  return { id, task: task || 'a command' }
}

export type Host = {
  /** '' when the engine can't say. */
  sessionId: () => Promise<string>
  /** The main conversation's prompt cache, as last reported. */
  cache: () => Promise<Cache>
  /** The main loop's model, which a fork runs on, as the engine spells it; '' when it can't say. */
  model: () => Promise<string>
  /** The fork's text, or why there is none: `nothing-to-fork`, `aborted`, or what went wrong. */
  fork: (prompt: string, signal: AbortSignal) => Promise<Forked>
  loadBoard: (sessionId: string) => Promise<Saved | null>
  saveBoard: (sessionId: string, saved: Saved) => Promise<void>
  /** Forgets the session's board: a rewind left no row it could describe. */
  dropBoard: (sessionId: string) => Promise<void>
  /** Deletes the boards and closed flags read back and dated past 8 days; one that couldn't be read stays for the next look. */
  prune: () => Promise<void>
  /** Whether the person shut the pane in this session; never for the '' id. */
  isClosed: (sessionId: string) => Promise<boolean>
  /** Whether the person last chose to have it open in this session; never for the '' id. */
  isOpened: (sessionId: string) => Promise<boolean>
  /** Keeps the person's choice, dated now, in place of the one before. */
  setClosed: (sessionId: string, isClosed: boolean) => Promise<void>
  /** Whether this session runs in the cloud, as its environment says. */
  isCloud: () => Promise<boolean>
  /** One line for the person, `undefined` to take it back: see the member for where it goes. */
  bar: (text: string | undefined) => Promise<void>
  every: (ms: number, fn: () => void) => Promise<void>
  /** Calls `fn` once after `ms`; the call it returns stops that. Where the engine sets no timer, `fn` never runs. */
  after: (ms: number, fn: () => void) => () => void
  /** Whether the pane is drawn now. `columns` is the width the terminal's dock is asked to open at. */
  open: (columns: number) => Promise<boolean>
  close: () => Promise<void>
  /** Draws the pane again though nothing it reads has moved. */
  redraw: () => Promise<void>
  isShown: () => Promise<boolean>
  copy: (text: string, surface: RenderSurface) => Promise<{ isCopied: true } | { isCopied: false; reason: string }>
  /** The tasks of the agents running now, as their callers described them; an agent another one started is part of that one's task. */
  agentTasks: () => Promise<string[]>
  /** Which of these background tasks have ended, as the transcript's tail tells: done, or stopped by the person or by Claude. */
  endedTasks: (ids: string[]) => Promise<string[]>
  /** Runs /rename; resolves the error's text when it failed. */
  rename: (name: string) => Promise<string | undefined>
  /** The session's name, which lives only in its transcript: a short tail first, then a longer one. */
  readTitle: () => Promise<string | undefined>
  /** /bv, with /birds-view as its other name; /birds-view alone where another command holds /bv. */
  registerCommand: () => Promise<void>
}

// A function declaration, not an arrow: `claude plugin validate` follows `$` across an import only into one.
export function hostOf($: EngineInterface): Host {
  /** The transcript file's size and a reader of its last bytes; size 0 and '' where there is none. */
  const transcript = async () => {
    const info = await safe(() => $.session.info())
    const path = isRecord(info) ? textOf(info.transcriptPath) : ''
    const stat = path === '' ? undefined : await safe(() => $.fs.stat(path))
    const size = isRecord(stat) && typeof stat.size === 'number' ? stat.size : 0
    const tailOf = async (bytes: number) => {
      const offset = Math.max(0, size - bytes)

      return size === 0 ? '' : textOf(await safe(() => $.fs.read(path, { offset, length: size - offset })))
    }

    return { size, tailOf }
  }

  const host: Host = {
    sessionId: async () => textOf(await safe(() => $.session.id())),

    cache: async () => {
      const usage = await safe(() => $.session.usage())

      return cacheOf(isRecord(usage) ? usage.promptCache : undefined)
    },

    model: async () => textOf(await safe(() => $.session.model())),

    fork: async (prompt, signal) => forkOf(await safe(() => $.model.fork({ prompt }, { signal }))),

    loadBoard: async id => (id === '' ? null : readSaved(await safe(() => $.store.get(BOARD_KEY + id)))),

    saveBoard: async (id, { board, behind, title, spent }) => {
      if (id !== '') await safe(() => $.store.set(BOARD_KEY + id, { ...board, behind, title, spent }))
    },

    dropBoard: async id => {
      if (id !== '') await safe(() => $.store.delete(BOARD_KEY + id))
    },

    prune: async () => {
      const keys = await safe(() => $.store.keys())
      if (!Array.isArray(keys)) return
      const now = Date.now()
      for (const key of keys) {
        if (typeof key !== 'string' || ![BOARD_KEY, CLOSED_KEY, OPENED_KEY].some(prefix => key.startsWith(prefix))) continue
        const value = await safe(() => $.store.get(key))
        const at = isRecord(value) ? value.at : undefined
        if (typeof at === 'number' && now - at > KEEP_MS) await safe(() => $.store.delete(key))
      }
    },

    isClosed: async id => id !== '' && isRecord(await safe(() => $.store.get(CLOSED_KEY + id))),

    isOpened: async id => id !== '' && isRecord(await safe(() => $.store.get(OPENED_KEY + id))),

    setClosed: async (id, isClosed) => {
      if (id === '') return
      const [chosen, other] = isClosed ? [CLOSED_KEY, OPENED_KEY] : [OPENED_KEY, CLOSED_KEY]
      await safe(() => $.store.delete(other + id))
      await safe(() => $.store.set(chosen + id, { at: Date.now() }))
    },

    isCloud: async () => textOf(await safe(() => $.env.get('CLAUDE_CODE_REMOTE'))) === 'true',

    // The bar is the terminal's (a session under the REPL lists `terminal`). With no terminal there is no
    // bar (ToastOptions.place), so the line is a plain toast, which leaves by itself and has nothing to take
    // back. Where the surfaces are unknown, the bar: a host without one is still sent its text. Either way
    // the line names the mod, as the bar draws no plugin name.
    bar: async text => {
      const line = text === undefined ? undefined : `Bird's view: ${text}`
      const surfaces = await safe(() => $.session.surfaces())
      if (!Array.isArray(surfaces) || surfaces.includes('terminal')) await safe(() => $.ui.toast(line, { place: 'bar', key: BAR }))
      else if (line !== undefined) await safe(() => $.ui.toast(line))
    },

    every: async (ms, fn) => {
      await safe(() => $.clock.every(ms, fn))
    },

    // Synchronous, unlike `safe()`, so the caller holds the way to stop it before anything else can run.
    after: (ms, fn) => {
      try {
        const timer: unknown = $.clock.after(ms, fn)

        return () => {
          if (isRecord(timer) && typeof timer.cancel === 'function') timer.cancel()
        }
      } catch {
        return () => undefined
      }
    },

    // `columns` reaches only the dock beside a fullscreen transcript: the inline block ignores it, the dock caps
    // it at 45% of the terminal, and a width the person dragged wins (PaneOpenArgs).
    open: async columns => {
      const r = await safe(() => $.ui.open({ id: PANE, title: TITLE, columns }))

      return isRecord(r) && r.isPlaced === true
    },

    close: async () => {
      await safe(() => $.ui.close({ id: PANE }))
    },

    isShown: async () => {
      const panes = await safe(() => $.ui.panes())

      return Array.isArray(panes) && panes.some(p => isRecord(p) && p.id === PANE && p.isPlaced === true && p.isShown === true)
    },

    copy: async (text, surface) => {
      const r = await safe(() => $.ui.copy({ text, surface }))
      if (r instanceof Refused) return { isCopied: false, reason: r.reason }
      if (isRecord(r) && r.isCopied === true) return { isCopied: true }

      return { isCopied: false, reason: isRecord(r) && typeof r.reason === 'string' ? r.reason : 'unanswered' }
    },

    agentTasks: async () => {
      const list = await safe(() => $.agent.list())
      if (!Array.isArray(list)) return []

      return list
        .filter(a => isRecord(a) && (a.status === 'running' || a.status === 'pending' || a.status === 'waiting') && a.parentId === undefined)
        .map(a => textOf(a.description).replace(/\s+/g, ' ').trim())
    },

    endedTasks: async ids => {
      const tail = await (await transcript()).tailOf(TASKS_TAIL)

      return ids.filter(id => tail.includes(`<task-id>${id}</task-id>`) || tail.includes(`Successfully stopped task: ${id} `))
    },

    rename: async name => {
      const r = await safe(() => $.command.run({ command: 'rename', args: name }))

      return r instanceof Refused ? r.reason : undefined
    },

    readTitle: async () => {
      const { size, tailOf } = await transcript()
      // A /rename anywhere in the long tail outranks a newer automatic title, so the short one settles it only when it holds one.
      const short = await tailOf(SHORT_TAIL)
      if (size <= SHORT_TAIL || short.includes('"customTitle":"')) return pickTitle(short)

      return pickTitle(await tailOf(LONG_TAIL))
    },

    redraw: async () => {
      await safe(() => $.ui.invalidate('ui.render'))
    },

    registerCommand: async () => {
      const both = await safe(() =>
        $.command.register({ name: 'bv', description: DESCRIPTION, immediate: true, aliases: ['birds-view'] }),
      )
      if (!(both instanceof Refused)) return
      // Another command holds /bv: keep /birds-view at least.
      const alone = await safe(() => $.command.register({ name: 'birds-view', description: DESCRIPTION, immediate: true }))
      if (alone instanceof Refused) await safe(() => $.ui.log(`birds-view: couldn't register /birds-view: ${alone.reason}`))
    },
  }

  return host
}

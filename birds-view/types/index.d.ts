/** One bullet in two lengths: `short`, about 25 characters, and `long`, about 52, which adds the context or the reason. */
export type Bullet = {
  short: string
  /** Absent when the model gave none; never empty, never the short form again. */
  long?: string
}

/** The summary the model wrote, read into its sections. */
export type Board = {
  /** One emoji the model picked for the session. */
  emoji?: string
  /** A new session name, offered only when the current one no longer fits. */
  name?: string
  /** Each section's bullets, in order, keyed by `SectionKey` (hooks/sections.ts); a section with none is absent. */
  items: Partial<Record<string, Bullet[]>>
  /** When it was written (epoch ms). */
  at: number
}

/**
 * A session's board as the store keeps it, with the main turns that had ended since it was written and the session's
 * name as last found ('' when none was), so a resume shows the name even when the transcript's tail holds none, and
 * what its summaries cost so far (View's `spent`).
 */
export type Saved = { board: Board; behind: number; title: string; spent: number }

/**
 * The same record kept with the conversation (`lasts: "transcript"`), so a resume, a branch, a fork in another process
 * and a rewind bring back the board that stood there. Flat, as the store holds it. The transcript file
 * can be edited by hand, so the record is read back through `readSaved`, like the store's.
 */
export type Kept = Board & { behind: number; title: string; spent: number }

/** The main conversation's prompt cache as last reported; `unknown` before the first response or where the engine says nothing. */
export type Cache = {
  state: 'warm' | 'cold' | 'unknown'
  /** How long the cache lives after a request: `5m`, `1h`. */
  ttl?: string
  /** Warm only: the minute it expires in (epoch ms, the seconds dropped), so it reads as a deadline and moves once a minute. */
  expiresAt?: number
}

/** Everything the pane draws from, in one value so a new version can decline it whole. */
export type View = {
  board: Board | null
  run: 'idle' | 'running'
  /** Main turns ended since the board was written. */
  behind: number
  cache: Cache
  /** The session's name, as /rename or the automatic title left it. */
  title: string
  /** The conversation the board belongs to; '' until first seen, and again after /clear, /resume, /branch reset the state. */
  sessionId: string
  /** What Bird's view's own summaries of this conversation cost so far, in US dollars: an estimate at list price, never the bill. */
  spent: number
  /**
   * Live only: a summary is on its way without a press, as a main turn runs or the quiet timer counts down. A board
   * behind then is the plan, not a fault, so the header keeps calm and saves its warning for a board left behind.
   */
  pending: boolean
  /** Live only: what the session has stopped for until the person answers, in the engine's words (`permission prompt`); absent while it waits on nothing. */
  waitingFor?: string
  /** Live only: the background agents still running once the main turn is over; absent with none. `task` is the first one's own description. */
  agents?: { count: number; task: string }
  /** Live only: the background commands started in this conversation and not heard to end; each `task` is the call's description, else its command. */
  shells?: { id: string; task: string }[]
  /** Live only: those commands as drawn, once the main turn is over; absent with none. */
  commands?: { count: number; task: string }
}

declare module 'claude-code' {
  interface PluginState {
    'birds-view': { view: Shaped<View>; kept: Shaped<Kept | null> }
  }
}

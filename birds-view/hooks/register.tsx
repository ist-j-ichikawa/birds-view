// Engine wiring only: which events feed the View, and what the pane's buttons do.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionState } from 'claude-code'

import type { Board, Cache, Kept, Saved, View } from '../types'
import { usdOf } from './cost'
import { cacheOf, hostOf, shellOf } from './host'
import { statusOf } from './status'
import { ago, boardText, buildPrompt, isAwayClock, readAnswer, readSaved, standInName } from './summary'
import { PANE_COLUMNS, paneView, seatOf } from './view'

const EMPTY: View = { board: null, run: 'idle', behind: 0, cache: { state: 'unknown' }, title: '', sessionId: '', spent: 0, pending: false }
// Bump the tag when View's shape changes, or when an older board must not carry over: a value stored under another
// tag is then read as EMPTY.
const view = atom({ plugin: 'birds-view', key: 'view' } as const, EMPTY, { shape: 'view-11' })

/**
 * The board as the conversation itself keeps it (`lasts: "transcript"`): what /branch, a fork, a resume and /rewind
 * bring back. `keep` is its only writer, as one write that leaves `lasts` out stops it coming back. The View stays out
 * of it: a run, a cache or a session id brought back would be stale.
 */
const kept = atom({ plugin: 'birds-view', key: 'kept' } as const, null as Kept | null, { shape: 'kept-1' })

const set = ($: EngineInterface, change: Partial<View>) => update($, view, v => ({ ...v, ...change }))

// When a summary starts unasked. Once a main turn ends answered, QUIET_MS after the session goes idle, unless
// another turn starts first; at once when a turn's end leaves the board BEHIND_NOW turns behind, so a run of quick
// turns still moves it. Opening the pane also summarizes when the board is empty or
// behind and the cache is warm; Refresh always does.
const QUIET_MS = 60_000
const BEHIND_NOW = 3

// Module-local: none of these is drawn. `generation` counts the drops, and `stop` cuts the fork still
// running at one; `running` keeps two summaries from starting at once; `again` asks for one more.
// `isWanted`: a main turn ended answered since the last summary started. `quiet` stops the quiet timer
// pending. `heard` is what `session.state` said last, undefined until it says anything (never, on an engine without it).
let generation = 0
let stop: AbortController | null = null
let running = false
let again = false
let isWanted = false
let quiet: (() => void) | null = null
let heard: SessionState['status'] | undefined
let toggling = false
/** The name a pressed rename is waiting to set: `$.command.run` queues the command until the session is idle. */
let renaming: string | null = null
// The unasked open decides once per load: `session.start` (a new process, a reload) lets it decide again.
let hasAutoOpened = false

/** A main turn runs, as far as bv can tell on an engine that never says `session.state`. */
let inTurn = false

/**
 * Updates `pending`: whether a summary may come without a press. True while a turn runs, even one waiting for the
 * person's answer, and while the quiet timer counts down.
 */
const syncPending = async ($: EngineInterface) => {
  const pending = heard === 'busy' || (heard !== 'idle' && inTurn) || quiet !== null
  if ((await read($, view)).pending !== pending) await set($, { pending })
}

// Whether the main turn has ended. Starts false, so after a reload in mid-turn the pane does not say the session is
// waiting for an agent that the turn itself is still using.
let isTurnOver = false
let agentsLook: (() => void) | null = null
/** How long after an event the agents are read: the session reads idle, and an agent done, a moment after its turn ends. */
const AGENTS_MS = 500

/** Writes the agents the session waits for where they changed: those running with the main turn over. */
const syncAgents = async ($: EngineInterface) => {
  const isWaiting = () => isTurnOver && heard !== 'idle'
  const tasks = isWaiting() ? await hostOf($).agentTasks() : []
  const agents = tasks.length > 0 && isWaiting() ? { count: tasks.length, task: tasks[0]! } : undefined
  const was = (await read($, view)).agents
  if (was?.count !== agents?.count || was?.task !== agents?.task) await set($, { agents })
}

/** Drops the background commands that ended, and draws the rest once the main turn is over. */
const syncShells = async ($: EngineInterface) => {
  const { shells = [], commands: was } = await read($, view)
  const ended = shells.length > 0 ? await hostOf($).endedTasks(shells.map(s => s.id)) : []
  const left = shells.filter(s => !ended.includes(s.id))
  const count = isTurnOver ? left.length : 0
  if (ended.length === 0 && (was?.count ?? 0) === count && (count === 0 || was?.task === left[0]!.task)) return
  // Filtered again on the View it lands on: a command may have started meanwhile.
  await update($, view, v => {
    const now = (v.shells ?? []).filter(s => !ended.includes(s.id))

    return { ...v, shells: now, commands: isTurnOver && now.length > 0 ? { count: now.length, task: now[0]!.task } : undefined }
  })
}

/** Reads the agents and the commands once things settle; a later event starts the wait over. */
const lookAtAgents = ($: EngineInterface) => {
  agentsLook?.()
  agentsLook = hostOf($).after(AGENTS_MS, () => {
    syncAgents($).catch(() => undefined)
    syncShells($).catch(() => undefined)
  })
}

const cancelQuiet = () => {
  quiet?.()
  quiet = null
}

/** What a write that lands after an await began under: the conversation, and the drops so far. */
type Ticket = { sessionId: string; generation: number }

/**
 * The one gate for those writes: `change` applies only while nothing was dropped since `t` was taken and
 * the View is still `t`'s conversation. The check runs inside the updater, which `update` runs again on
 * each CAS miss, so it judges the View the write lands on. Resolves whether it landed.
 */
const land = async ($: EngineInterface, t: Ticket, change: (v: View) => View) => {
  let isLanded = false
  await update($, view, v => {
    isLanded = t.generation === generation && v.sessionId === t.sessionId

    return isLanded ? change(v) : v
  })

  return isLanded
}

/**
 * Drops the summary in flight: its fork is cut and whatever it still writes is voided, at once.
 * Resolves the ticket for the writes that follow, once run idle is written with it through the gate.
 */
const drop = async ($: EngineInterface, sessionId: string): Promise<Ticket> => {
  generation += 1
  stop?.abort()
  stop = null
  running = false
  again = false
  isWanted = false
  cancelQuiet()
  const t = { sessionId, generation }
  await land($, t, v => ({ ...v, run: 'idle' }))
  await syncPending($).catch(() => undefined)

  return t
}

/**
 * Keeps the View's board, how far behind it is, the session's name and the cost, twice: in the store under its id, and
 * with the conversation.
 */
const keep = async ($: EngineInterface) => {
  const { board, behind, title, spent, sessionId } = await read($, view)
  if (!board || sessionId === '') return
  await hostOf($).saveBoard(sessionId, { board, behind, title, spent })
  await update($, kept, () => ({ ...board, behind, title, spent }), { lasts: 'transcript' }).catch(() => undefined)
}

/**
 * What the conversation brought back with it, checked like the store's record. Under a new id (a branch, a fork, a
 * session moved to the background) the cost comes along: what this conversation has cost so far, each side adding its own from there.
 */
const readKept = async ($: EngineInterface): Promise<Saved | null> => readSaved(await read($, kept).catch(() => null))

/** Writes the cache only where a figure moved: the poll and each measure would otherwise redraw the pane for nothing. */
const setCache = async ($: EngineInterface, cache: Cache) => {
  const was = (await read($, view)).cache
  if (!(['state', 'ttl', 'expiresAt'] as const).every(k => cache[k] === was[k])) await set($, { cache })
}

/** Reads the cache again, and resolves it for the callers that decide on it. */
const refreshCache = async ($: EngineInterface) => {
  const cache = await hostOf($).cache()
  await setCache($, cache)

  return cache
}

/** The board's age moves with nothing written, so each minute it reads otherwise the pane is drawn again. */
const syncAgo = async ($: EngineInterface) => {
  const { board } = await read($, view)
  const now = Date.now()
  if (board && isAwayClock() && ago(board.at, now) !== ago(board.at, now - 60_000)) await hostOf($).redraw()
}

const refreshTitle = async ($: EngineInterface) => {
  const was = await read($, view)
  const t = { sessionId: was.sessionId, generation }
  const title = await hostOf($).readTitle()
  // Every write redraws the pane, so a name that has not moved is not written. A tail with no name keeps the one known.
  if (title && title !== was.title && (await land($, t, v => (v.title === title ? v : { ...v, title })))) await keep($)
}

/**
 * Follows the conversation to the id it has now. /clear, /resume and /branch reset `$.state`, so an
 * empty sessionId means either the first look or one of those: either way the board is the id's saved
 * one, with the turns it was behind, and anything in flight is dropped. The engine has put `kept` back by
 * then. The later written of the two wins, the store on a tie; an id the store has never seen (a branch, a
 * fork, a transcript from another machine) has `kept` alone, and /clear leaves neither.
 */
const syncSession = async ($: EngineInterface) => {
  const host = hostOf($)
  const id = await host.sessionId()
  const v = await read($, view)
  if (id === '' || id === v.sessionId) return
  // Dropped at once, before the board is read: a drop after that read could void a summary already started for `id`.
  const t = await drop($, v.sessionId)
  host.bar(undefined)
  const [stored, brought] = await Promise.all([host.loadBoard(id), readKept($)])
  const saved = stored && brought && brought.board.at > stored.board.at ? brought : (stored ?? brought)
  const isSwitched = await land($, t, was => ({
    ...was,
    sessionId: id,
    board: saved?.board ?? null,
    behind: saved?.behind ?? 0,
    run: 'idle',
    title: saved?.title ?? '',
    spent: saved?.spent ?? 0,
  }))
  if (isSwitched) refreshTitle($).catch(() => undefined)
}

/**
 * A rewind keeps the id but not the rows, and the engine has put back the board that stood there. Where none stood the
 * board may describe rows that are gone, so it reads behind; with no row left (`isEmptied`) it goes. The name and the
 * cost are the session's, not the rows', so they stay.
 */
const rewind = async ($: EngineInterface, isEmptied: boolean) => {
  const { sessionId } = await read($, view)
  const t = await drop($, sessionId)
  const back = isEmptied ? null : await readKept($)
  const isLanded = await land($, t, v => {
    if (isEmptied) return { ...v, board: null, behind: 0 }

    return back ? { ...v, board: back.board, behind: back.behind } : { ...v, behind: Math.max(1, v.behind) }
  })
  if (!isLanded) return
  if (isEmptied) await hostOf($).dropBoard(sessionId)
  else await keep($)
}

const summarize = async ($: EngineInterface, isAuto: boolean): Promise<void> => {
  await syncSession($)
  if (running) {
    // A press while one runs does nothing; an unasked one meanwhile (the quiet timer, the guard) asks for one more.
    again ||= isAuto

    return
  }
  const host = hostOf($)
  const gen = generation
  const cut = new AbortController()
  stop = cut
  running = true
  again = false
  // What this run reads covers every turn ended so far, so the quiet timer has nothing left to do.
  isWanted = false
  cancelQuiet()
  syncPending($).catch(() => undefined)
  let t: Ticket | null = null
  let isIdle = false
  // What the fork cost, added with the run's last write even when it gave no usable answer: that was billed too.
  // A fork cut by a drop is the exception: its cost is not counted (see the finally below).
  let usd = 0
  try {
    const v = await read($, view)
    t = { sessionId: v.sessionId, generation: gen }
    host.bar(undefined)
    // Dropped while reading: nothing more of this run may land.
    if (!(await land($, t, now => ({ ...now, run: 'running' })))) return
    const model = await host.model()
    // Handed back as the session's name, a stand-in stays from one summary to the next until the work drifts from it.
    const standIn = standInName(v.board, v.title)
    const r = await host.fork(buildPrompt(v.board ?? undefined, v.title || standIn || ''), cut.signal)
    usd = r.usage ? usdOf(r.usage, model, v.cache.ttl) : 0
    if (gen !== generation) return
    if ('reason' in r) {
      if (r.reason === 'nothing-to-fork') host.bar('nothing to summarize until the first turn ends')
      else if (r.reason !== 'aborted') host.bar(`couldn't summarize — ${r.reason}`)

      return
    }
    const answer = readAnswer(r.text)
    if (answer === null) {
      host.bar("couldn't summarize — the reply had no sections")

      return
    }
    const board: Board = { ...answer, at: Date.now() }
    if (board.name === undefined && standIn !== undefined) board.name = standIn
    // Turns that ended while this ran are still not in it.
    // The board and the end of the run in one write, so the pane redraws once for both.
    isIdle = await land($, t, now => ({ ...now, board, behind: Math.max(0, now.behind - v.behind), run: 'idle', spent: now.spent + usd }))
    if (isIdle) await keep($)
  } catch (err) {
    if (gen === generation) host.bar(`couldn't summarize — ${String(err)}`)
  } finally {
    if (gen === generation) {
      stop = null
      running = false
    }
    // Through the gate too: after a drop, the drop has written idle itself, and what the cut fork cost is let go.
    if (t && !isIdle) {
      const isLanded = await land($, t, now => ({ ...now, run: 'idle', spent: now.spent + usd })).catch(() => false)
      if (isLanded && usd > 0) await keep($).catch(() => undefined)
    }
  }
  if (gen === generation && again) await summarize($, true)
}

const kick = ($: EngineInterface) => {
  summarize($, true).catch(() => undefined)
}

/** The quiet timer ran out: a summary while the board still needs one, the pane is shown and the cache is warm. Cold, the header says so. */
const quietEnds = async ($: EngineInterface) => {
  if (!isWanted || statusOf(await read($, view)).kind === 'fresh') return
  if ((await hostOf($).isShown()) && (await refreshCache($)).state === 'warm') kick($)
}

/** Starts the quiet timer again from now. Only the timer pending may summarize: one stopped since never does. */
const armQuiet = ($: EngineInterface) => {
  cancelQuiet()
  const cancel = hostOf($).after(QUIET_MS, () => {
    if (quiet !== cancel) return
    quiet = null
    syncPending($).catch(() => undefined)
    quietEnds($).catch(() => undefined)
  })
  quiet = cancel
  syncPending($).catch(() => undefined)
}

/**
 * A main turn ended. At BEHIND_NOW turns behind with the pane shown, a summary now. Otherwise the quiet timer, armed
 * here only when the session reads idle already or has never said: else `session.state` arms it as the session goes idle.
 */
const turnEnded = async ($: EngineInterface, isAnswered: boolean) => {
  if (isAnswered && (await read($, view)).behind >= BEHIND_NOW && (await hostOf($).isShown())) {
    cancelQuiet()
    kick($)

    return
  }
  if (isWanted && (heard === undefined || heard === 'idle')) armQuiet($)
}

const open = async ($: EngineInterface) => {
  const isPlaced = await hostOf($).open(PANE_COLUMNS)
  const s = statusOf(await read($, view))
  if (isPlaced && (s.kind === 'empty' || s.kind === 'behind') && (await refreshCache($)).state === 'warm') kick($)

  return isPlaced
}

/**
 * Opens the pane unasked, once per load, and only where it would be a sidebar; never in a session the person shut it
 * in. In the cloud only in one they opened it in: a project there shows several sessions side by side, each with a pane
 * of its own. The choice found is dated again, so it ages out only for a session unused for 8 days.
 */
const autoOpen = async ($: EngineInterface) => {
  if (hasAutoOpened) return
  hasAutoOpened = true
  const host = hostOf($)
  const id = await host.sessionId()
  if (await host.isClosed(id)) return host.setClosed(id, true)
  const isOpened = await host.isOpened(id)
  if (isOpened) await host.setClosed(id, false)
  if (isOpened || !(await host.isCloud())) await open($)
}

const toggle = async ($: EngineInterface) => {
  if (toggling) return {}
  toggling = true
  try {
    const host = hostOf($)
    await syncSession($)
    const id = await host.sessionId()
    if (await host.isShown()) {
      await host.close()
      await host.setClosed(id, true)

      return {}
    }
    await host.setClosed(id, false)
    if (!(await open($))) host.bar('nothing here can draw the pane yet; it opens as soon as something can')

    // The pane opening or closing says it all; nothing goes in the transcript.
    return {}
  } finally {
    toggling = false
  }
}

// Matchers spell the pane's and the command's names (host.ts's PANE) so `claude plugin validate` reads them.
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const host = hostOf($)
    hasAutoOpened = false
    // A reload mid-summary leaves none running.
    await set($, { run: 'idle' }).catch(() => undefined)
    await syncSession($).catch(() => undefined)
    await refreshCache($).catch(() => undefined)
    host.prune()
    // Nothing raises an event when the cache simply expires, so look again every minute.
    host.every(60 * 1000, () => {
      refreshCache($).catch(() => undefined)
      syncAgo($).catch(() => undefined)
      syncAgents($).catch(() => undefined)
      syncShells($).catch(() => undefined)
    })
    // The desktop app docks panes; a terminal says so on its first drawing (AbovePrompt below).
    if (e.surface === 'desktop') autoOpen($).catch(() => undefined)
    // Last, so a refused name cannot stop the rest.
    await host.registerCommand()

    return next(e)
  }).catch(($, e, next) => next(e))

  // Either name arrives as the registered one: `bv`, or `birds-view` where another command holds /bv.
  on('command.run', { command: 'bv' }, async $ => toggle($)).catch(() => ({}))
  on('command.run', { command: 'birds-view' }, async $ => toggle($)).catch(() => ({}))

  // The person's own /rename: the name is in the line they typed; a bare /rename makes one up.
  on('command.run', { command: 'rename' }, async ($, e, next) => {
    const done = await next(e)
    const name = e.args.trim()
    if (name !== '')
      await set($, { title: name })
        .then(() => keep($))
        .catch(() => undefined)
    else refreshTitle($).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  // /model changes the cache between turns: read it at once.
  on('command.run', { command: 'model' }, async ($, e, next) => {
    const done = await next(e)
    refreshCache($).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  // The desktop app joining a session that began elsewhere (in the background, in a terminal) docks the pane as a start there does.
  on('session.attach', { surface: 'desktop' }, async ($, e, next) => {
    autoOpen($).catch(() => undefined)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!hasAutoOpened && e.viewport?.isFullscreen === true) autoOpen($).catch(() => undefined)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.close', { id: 'birds-view' }, async ($, e, next) => {
    const done = await next(e)
    const host = hostOf($)
    if (e.origin.kind === 'person') await host.setClosed(await host.sessionId(), true)

    return done
  }).catch(($, e, next) => next(e))

  // /resume, /clear, /branch (a new id) and /rewind (same id, other rows), heard directly rather than
  // through classic hooks another plugin may stop. turn.start below stays as the net for hosts that don't raise it.
  on('session.load', async ($, e, next) => {
    const done = await next(e)
    if (done.id === undefined) return done
    // After `next`, nothing may throw: the hook's .catch would run the load's bottom a second time.
    if (e.id !== undefined && e.messages !== undefined) await rewind($, e.messages.length === 0).catch(() => undefined)
    else await syncSession($).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  on('session.measure', { changed: 'promptCache' }, async ($, e, next) => {
    await setCache($, cacheOf(e.promptCache))

    return next(e)
  }).catch(($, e, next) => next(e))

  // Idle arms the quiet timer once a turn ended answered; busy stops it, and idle again starts it over.
  on('session.state', async ($, e, next) => {
    heard = e.status
    if (e.status === 'busy') cancelQuiet()
    else if (e.status === 'idle' && isWanted) armQuiet($)
    await syncPending($).catch(() => undefined)
    const waitingFor = e.status === 'waiting' ? (e.waitingFor ?? '') : undefined
    if ((await read($, view)).waitingFor !== waitingFor) await set($, { waitingFor })
    if (e.status === 'idle') await syncAgents($).catch(() => undefined)
    lookAtAgents($)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      cancelQuiet()
      inTurn = true
      isTurnOver = false
      await syncAgents($).catch(() => undefined)
      await syncShells($).catch(() => undefined)
      await syncSession($).catch(() => undefined)
      await syncPending($).catch(() => undefined)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // A command the main loop left running, by its call or moved there later (Ctrl+B, a timeout). Its end raises no event
  // bv can count on, so `syncShells` reads that from the transcript.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const done = await next(e)
    const shell = e.agentId === undefined ? shellOf(e, done) : null
    if (shell) await update($, view, v => ({ ...v, shells: [...(v.shells ?? []).filter(s => s.id !== shell.id), shell] })).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  // A turn just ended, so the cache is warm: no need to ask before forking at once.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    lookAtAgents($)
    if (e.agentId !== undefined) return done
    isTurnOver = true
    // Before any await: the session reads idle about 20 ms after this, and that arms the quiet timer.
    const isAnswered = e.reason === 'answer'
    isWanted ||= isAnswered
    await update($, view, v => ({ ...v, behind: v.behind + 1 }))
      .then(() => keep($))
      .catch(() => undefined)
    refreshTitle($).catch(() => undefined)
    inTurn = false
    await turnEnded($, isAnswered).catch(() => undefined)
    await syncPending($).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  // The desktop's menu on the transcript (a right-click) offers the pane, shut or shown: a pane the person closed there
  // leaves nothing to click to bring it back. One row on every menu, its label steady, so its answer never goes stale.
  on('ui.render', { component: 'ContextMenu' }, async ($, e) => {
    const { Button } = $.ui.resolve(e)

    return <Button key="birds-view" label="Bird's view" onPress={() => toggle($)} />
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: 'birds-view' }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const host = hostOf($)
    const v = await read($, view)

    // A change of width draws the pane again, so the layout follows the body's cells; the viewport stands in before they're known.
    const columns = e.props.bodyColumns || e.viewport?.columns || 80
    const kit = { ui: { Box, Text, Button }, surface: e.surface, seat: seatOf(e.props.placement), columns, rows: e.props.scroll?.bodyRows }

    return paneView(kit, v, v.sessionId.slice(0, 8), {
      refresh: () => summarize($, false),
      copy: async surface => {
        const r = await host.copy(v.board ? boardText(v.board) : '', surface)
        host.bar(r.isCopied ? 'copied' : r.reason === 'unanswered' ? 'copy sent, not confirmed' : `couldn't copy — ${r.reason}`)
      },
      // `$.command.run` holds the command until the session is idle, so a press mid-turn would seem to do nothing:
      // the bar says it waits, and pressing again does not queue a second.
      rename: async name => {
        if (renaming === name) return void host.bar('rename runs when this turn ends')
        const t = { sessionId: v.sessionId, generation }
        renaming = name
        const waits = heard === 'busy'
        if (waits) host.bar('rename runs when this turn ends')
        try {
          const err = await host.rename(name)
          if (err !== undefined) host.bar(`couldn't rename — ${err}`)
          else {
            if (waits) host.bar(undefined)
            if (await land($, t, now => ({ ...now, title: name }))) await keep($)
          }
        } finally {
          renaming = null
        }
      },
    })
  })
}

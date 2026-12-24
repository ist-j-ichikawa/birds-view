// Where the board stands: the only place freshness is decided.
import type { Cache, View } from '../types'

export type Status = { kind: 'empty' | 'running' | 'fresh' | 'behind' }

export const statusOf = (v: Pick<View, 'board' | 'run' | 'behind'>): Status => {
  if (v.run === 'running') return { kind: 'running' }
  if (v.board === null) return { kind: 'empty' }

  return { kind: v.behind > 0 ? 'behind' : 'fresh' }
}

/** The engine's words for what the session waits on, as the pane says them. */
const WAITS: Record<string, string> = {
  'permission prompt': 'your permission',
  'input needed': 'your answer',
  'dialog open': 'you to close a dialog',
  'goal proposal': 'your OK on the goal',
  'sandbox request': 'your OK on sandbox access',
  'worker request': "your OK on an agent's request",
}

/** What the session waits on, and whether it is the person. */
export type Wait = { text: string; isYours: boolean }

/**
 * The line under the header, the first of these that holds:
 * 1. The session has stopped for the person: `waiting for your permission`, or `waiting for you` for a reason not in WAITS.
 * 2. Background agents still run: how many, or the task of a single one.
 * 3. Background commands still run: `still running`, not `waiting`, since one may be a dev server that never ends.
 * Null when none holds.
 */
export const waitOf = ({ waitingFor, agents, commands }: Pick<View, 'waitingFor' | 'agents' | 'commands'>): Wait | null => {
  if (waitingFor !== undefined) return { text: `waiting for ${WAITS[waitingFor] ?? 'you'}`, isYours: true }
  if (!agents) return commands ? { text: `still running: ${commands.count > 1 ? `${commands.count} commands` : commands.task}`, isYours: false } : null
  if (agents.count > 1) return { text: `waiting for ${agents.count} agents`, isYours: false }

  return { text: agents.task === '' ? 'waiting for an agent' : `waiting for an agent: ${agents.task}`, isYours: false }
}

/**
 * Whether a summary now would write the whole cache again. A warm reading past its minute is cold by now: the poll has
 * not caught up.
 */
export const isColdAt = ({ state, expiresAt }: Cache, now: number) =>
  state === 'cold' || (state === 'warm' && expiresAt !== undefined && now >= expiresAt + 60_000)

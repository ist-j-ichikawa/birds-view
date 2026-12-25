// How the pane looks. It reads only the View it is handed and calls back through `act`.
import type { ElementTable, RenderSurface } from 'claude-code'

import type { Bullet, View } from '../types'
import { rowsOf, widthOf } from './cells'
import { capped, emojiOf, FOCUS, labelOf, SECTIONS, WAITING, WIDGET_LEAD } from './sections'
import type { SectionKey } from './sections'
import type { Status } from './status'
import { isColdAt, statusOf, waitOf } from './status'
import { ago, clock, isAwayClock, standInName, stamp } from './summary'

export type Ui = Pick<ElementTable<'terminal' | 'desktop' | 'vscode'>, 'Box' | 'Text' | 'Button'>

/**
 * What one drawing is handed: the surface's elements, the surface, the seat it gave the pane, the body's width in
 * cells and its rows (`scroll.bodyRows`), when the surface said.
 */
export type Kit = { ui: Ui; surface: RenderSurface; seat: 'widget' | 'inline' | 'dock'; columns: number; rows?: number }

export type Actions = {
  refresh: () => Promise<void>
  copy: (surface: RenderSurface) => Promise<void>
  rename: (name: string) => Promise<void>
}

/** The desktop's minimized pane is a widget, the block above the prompt is inline; any other seat is a dock, as the d.ts asks. */
export const seatOf = (placement: string): Kit['seat'] => (placement === 'widget' || placement === 'inline' ? placement : 'dock')

const NAME = "Bird's view"

/** What a pane with no board says. */
const NO_BOARD = 'no summary yet'

/** The rows the sections need to scroll alone: under these, below a header, the whole tree scrolls. */
const SECTION_ROWS = 3

/** A fresh board carries no mark: only a state that asks for a look does. */
const MARK: Record<Status['kind'], { glyph: string; color?: 'warning' } | null> = {
  empty: { glyph: '○' },
  running: { glyph: '◌' },
  fresh: null,
  behind: { glyph: '◐', color: 'warning' },
}

/**
 * The board in one glance, as the pane's header and the desktop's widget read it: where it stands, the step ahead
 * (else the goal) and how many questions wait on the person.
 */
export const glanceOf = (v: View) => {
  const items = v.board?.items ?? {}
  const lead: { key: SectionKey; text: string } | undefined = WIDGET_LEAD.flatMap(key => {
    const text = items[key]?.[0]?.short

    return text === undefined ? [] : [{ key, text }]
  })[0]

  return { status: statusOf(v), lead, asks: capped(WAITING, items[WAITING] ?? []).length }
}

/** The widest section label: the label column is as wide. */
const LABEL = Math.max(...SECTIONS.map(s => s.label.length))

/**
 * How the pane lays out at a body width: the first row whose `min` the width reaches.
 * `label` is the label column (its cells and the gap after it), or `above`: a dim line over the values,
 * where the rename button also goes over its proposal and nothing is indented.
 * `isStacked` gives the header a line each: the name, the time, then the actions. Wider, they share one line (see
 * `paneView`).
 * `air` is the terminal's cell inside its frame, given up at the narrowest so `summarizing…` stays whole.
 * `longRows` is how many rows of the value column a bullet's long form may wrap into; past them it shows
 * its short form, and at 0 every bullet does.
 */
const FITS = [
  { min: 36, label: { cells: LABEL + 4, gap: 0 }, isStacked: false, air: 1, longRows: 1 },
  { min: 24, label: { cells: LABEL, gap: 1 }, isStacked: true, air: 1, longRows: 0 },
  { min: 16, label: 'above', isStacked: true, air: 1, longRows: 0 },
  { min: 0, label: 'above', isStacked: true, air: 0, longRows: 0 },
] as const

// The last row's `min` is 0, so the fallback is never reached.
const fitOf = (columns: number) => FITS.find(f => columns >= f.min) ?? FITS[FITS.length - 1]!

/**
 * The body width the dock is asked to open at: the widest tier's content. A long form aims at about 30 Japanese
 * characters (summary.ts's prompt), 60 cells, and "about" runs over, so its column gets 74 beside the label column,
 * with the terminal's cell of air on each side.
 */
export const PANE_COLUMNS = FITS[0].label.cells + 74 + 2 * FITS[0].air

/** The cells between the header's groups: the name, the time, the actions with what rides beside them. */
const GAP = 2

/**
 * The time's color says the board's freshness: up to date `success`, turns behind `warning`.
 * While a summary runs, and with no board, the time is dim.
 */
const TIME_COLORS: Record<Status['kind'], 'success' | 'warning' | undefined> = { fresh: 'success', behind: 'warning', running: undefined, empty: undefined }

/** The least of the name a one-line header keeps: past it, `behind` goes, then the actions drop a line. */
const NAME_MIN = 12

/** Shown when the prompt cache has run out. */
const COLD = 'cold'

/** What bv's own summaries cost so far, an estimate at list price: `$0.62`; nothing before the first. */
const costNoteOf = (usd: number) => (usd <= 0 ? '' : usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)
// Gold, to read as money; it is not a warning.
const COST_COLOR = 'warning'

/** Cells of groups set side by side, GAP apart; a group of 0 cells is not drawn and takes no gap. */
const span = (...groups: number[]) => {
  const drawn = groups.filter(g => g > 0)

  return drawn.reduce((a, b) => a + b, 0) + GAP * Math.max(0, drawn.length - 1)
}

/** `id` stands in for the name until one is known, and the pane's own name for both. */
export const paneView = ({ ui, surface, seat, columns, rows: bodyRows }: Kit, v: View, id: string, act: Actions) => {
  const { Box, Text, Button } = ui
  const { status, lead, asks } = glanceOf(v)
  const wait = waitOf(v)
  const mark = status.kind === 'behind' && v.pending ? null : MARK[status.kind]
  const glyph = mark && (
    <Text color={mark.color} dimColor={mark.color === undefined}>
      {mark.glyph}
    </Text>
  )
  const items = v.board?.items ?? {}

  // The desktop app's minimized pane: one line that reads at a glance, since a click may not reach it.
  if (seat === 'widget') {
    // The step ahead, else the goal; each led by its own section's emoji. A session stopped for the person says so in place of the asks.
    return (
      <Box flexDirection="row" gap={1}>
        {glyph}
        <Box flexGrow={1} flexShrink={1}>
          <Text wrap="truncate-end" dimColor={lead === undefined}>
            {lead ? `${emojiOf(lead.key)} ${lead.text}` : NO_BOARD}
          </Text>
        </Box>
        {(wait?.isYours || asks > 0) && (
          <Box flexShrink={0}>
            <Text color="warning">{wait?.isYours ? 'waiting' : `${labelOf(WAITING)} ${asks}`}</Text>
          </Box>
        )}
      </Box>
    )
  }

  const fit = fitOf(columns)
  const isTight = fit.label === 'above'
  const air = surface === 'terminal' ? fit.air : 0
  const inner = columns - 2 * air
  const indent = isTight ? 0 : 2
  // Each bullet in the longest form the value column holds within `longRows`; a change of width picks again.
  const valueCells = fit.label === 'above' ? inner : inner - fit.label.cells - fit.label.gap
  const wording = ({ short, long }: Bullet) => (long !== undefined && fit.longRows > 0 && rowsOf(long, valueCells) <= fit.longRows ? long : short)
  const now = Date.now()
  // Behind while a summary is on its way (a turn runs, the quiet timer counts) is the plan: the header keeps calm.
  const isBehind = status.kind === 'behind' && !v.pending
  const isRunning = status.kind === 'running'
  // The board's time stays while a new one is written: the refresh button says that, and the row keeps its place.
  const isAway = isAwayClock()
  const at = v.board ? (isAway ? ago : clock)(v.board.at, now) : ''
  const refresh = isRunning ? 'summarizing…' : 'refresh'
  const standIn = standInName(v.board, v.title)
  const name = `${v.board?.emoji ? `${v.board.emoji} ` : ''}${v.title || standIn || id || NAME}`

  // The header in groups: the glyph, the name, the time, the actions. Wide, one line while the rest fits whole
  // beside NAME_MIN of the name, `behind` going first (the glyph still says so); past that, the actions drop to a
  // second line. Stacked, the time takes a line of its own. Only the name is ever cut.
  const glyphCells = mark ? mark.glyph.length : 0
  const nameCells = Math.min(NAME_MIN, widthOf(name))
  const actionCells = span(refresh.length, v.board ? 'copy'.length : 0)
  const timeCells = (withBehind: boolean) => (withBehind && isBehind ? `${at} behind` : at).length
  const isOneLine = (withBehind: boolean) => span(glyphCells, nameCells, timeCells(withBehind), actionCells) <= inner
  const form = fit.isStacked ? 'stacked' : isOneLine(true) || isOneLine(false) ? 'line' : 'split'
  const room = inner - indent
  const showsBehind = {
    line: isOneLine(true),
    split: span(glyphCells, nameCells, timeCells(true)) <= inner,
    stacked: timeCells(true) <= room,
  }[form]
  // The layout is settled on the short time, so the widths it breaks at stay; the full date takes its place only where
  // it fits the same layout with the whole name beside it. The name outranks the date.
  const full = v.board && !isAway ? stamp(v.board.at) : at
  // Under the name, the actions sit side by side while both labels fit whole.
  const isPiled = actionCells > room
  // Beside the actions, where they fit whole and move nothing: `cold`, before Refresh, says a press now costs a whole
  // cache write; what bv has cost comes last and is the first to go, before a cell of the name.
  const fitsBeside = (nameTakes: number, coldTakes: number, costTakes: number) =>
    form === 'line'
      ? span(glyphCells, nameTakes, timeCells(showsBehind), coldTakes, actionCells, costTakes) <= inner
      : !isPiled && span(coldTakes, actionCells, costTakes) <= room
  const coldCells = !isRunning && isColdAt(v.cache, now) && fitsBeside(nameCells, COLD.length, 0) ? COLD.length : 0
  const cost = costNoteOf(v.spent)
  const costCells = fitsBeside(widthOf(name), coldCells, cost.length) ? cost.length : 0
  const fullCells = (showsBehind && isBehind ? `${full} behind` : full).length
  const wholeName = widthOf(name)
  const takesFull = { line: span(glyphCells, wholeName, fullCells, coldCells, actionCells, costCells) <= inner, split: span(glyphCells, wholeName, fullCells) <= inner, stacked: fullCells <= room }[form]
  const shownAt = takesFull ? full : at
  const when = isBehind && showsBehind ? `${shownAt} behind` : shownAt
  const timeColor = status.kind === 'behind' && v.pending ? undefined : TIME_COLORS[status.kind]
  const time = when !== '' && (
    <Text wrap="truncate-end" color={timeColor} dimColor={timeColor === undefined} size="footnote">
      {when}
    </Text>
  )
  const actions = (
    <Box flexDirection={isPiled ? 'column' : 'row'} gap={isPiled ? 0 : GAP} flexShrink={0}>
      {coldCells > 0 && (
        <Text color="suggestion" size="footnote">
          {COLD}
        </Text>
      )}
      <Button key="refresh" label={refresh} plain dimColor onPress={() => (isRunning ? undefined : act.refresh())} />
      {v.board && <Button key="copy" label="copy" plain dimColor onPress={() => act.copy(surface)} />}
      {costCells > 0 && (
        <Text color={COST_COLOR} size="footnote">
          {cost}
        </Text>
      )}
    </Box>
  )
  // The way out of an empty pane is named only where a press would work and nothing is on its way: a session with no
  // name yet has had no turn to summarize.
  const hint = status.kind !== 'empty' ? null : v.pending || v.title === '' ? NO_BOARD : `${NO_BOARD} — press refresh`
  const proposal = v.board?.name && v.board.name !== v.title && standIn === undefined ? v.board.name : undefined
  // On a terminal's dock the sections alone scroll: the header stays on the first rows, as the
  // Box that scrolls takes what it leaves. The engine asks that it be shorter than the body, so one too short for
  // SECTION_ROWS besides scrolls whole. Inline the frame fits the tree, and other surfaces scroll the whole tree.
  const actionRows = isPiled && v.board ? 2 : 1
  const renameRows = proposal ? rowsOf(`rename → ${proposal}`, inner - indent) : 0
  const headRows = (form === 'line' ? 1 : form === 'stacked' ? 2 + actionRows : 1 + actionRows) + (wait ? 1 : 0) + renameRows
  const isSplit =
    surface === 'terminal' && seat === 'dock' && bodyRows !== undefined && bodyRows >= headRows + 1 + SECTION_ROWS
  const rows = v.board ? SECTIONS.filter(s => ('always' in s && s.always) || (items[s.key]?.length ?? 0) > 0) : []
  // Where the work stands and what it asks come first and bright, then the rest in dim.
  const ordered = [...FOCUS.flatMap(key => rows.filter(r => r.key === key)), ...rows.filter(r => !FOCUS.includes(r.key))]

  return (
    <Box flexDirection="column" gap={isSplit ? 0 : 1}>
      {/* A blank line between the header and each section. */}
      <Box flexDirection="column" paddingX={air} paddingBottom={isSplit ? 1 : 0}>
        {/* The time sits right after the name, not at the far edge, so the eye reads them together. */}
        <Box flexDirection="row" gap={GAP}>
          {glyph && <Box flexShrink={0}>{glyph}</Box>}
          <Box flexShrink={1}>
            <Text wrap="truncate-end" dimColor={v.title === '' && standIn === undefined}>
              {name}
            </Text>
          </Box>
          {form !== 'stacked' && time && <Box flexShrink={0}>{time}</Box>}
          {form === 'line' && actions}
        </Box>
        {form === 'stacked' && time && <Box paddingLeft={indent}>{time}</Box>}
        {form !== 'line' && <Box paddingLeft={indent}>{actions}</Box>}
        {/* What the session waits on; a row of its own, so the reason fits. Bright only where the person is the one to act. */}
        {wait && (
          <Box paddingLeft={indent}>
            <Text color={wait.isYours ? 'warning' : undefined} dimColor={!wait.isYours} wrap="truncate-end">
              {wait.text}
            </Text>
          </Box>
        )}
        {/* The whole row is the button: the name proposed is what the eye and the pointer go to. */}
        {proposal && (
          <Box paddingLeft={indent}>
            <Button key="rename" plain dimColor onPress={() => act.rename(proposal)}>
              rename → {proposal}
            </Button>
          </Box>
        )}
      </Box>
      {/* The terminal's cell of air on the right is this Box's own padding: the scrollbar shows there on hover. */}
      {(isSplit || rows.length > 0 || hint !== null) && (
        <Box flexDirection="column" gap={1} paddingX={air} overflowY={isSplit ? 'scroll' : undefined}>
          {hint !== null && (
            <Box paddingLeft={indent}>
              <Text dimColor>{hint}</Text>
            </Box>
          )}
          {ordered.map(s => {
            const isFocus = FOCUS.includes(s.key)
            // The parser caps too; this holds the glance for any board the View is handed.
            const list = capped(s.key, items[s.key] ?? [])
            const color = isFocus ? (s.key === WAITING ? 'warning' : 'suggestion') : undefined
            const label = (
              <Text color={color} dimColor={!isFocus}>
                {s.label}
              </Text>
            )
            const values = (
              <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                {list.length > 0 ? list.map(b => <Text dimColor={!isFocus}>{wording(b)}</Text>) : <Text dimColor>—</Text>}
              </Box>
            )

            return fit.label === 'above' ? (
              <Box key={s.key} flexDirection="column">
                {label}
                {values}
              </Box>
            ) : (
              <Box key={s.key} flexDirection="row" alignItems="flex-start" gap={fit.label.gap}>
                <Box width={fit.label.cells} flexShrink={0} alignSelf="flex-start">
                  {label}
                </Box>
                {values}
              </Box>
            )
          })}
        </Box>
      )}
    </Box>
  )
}

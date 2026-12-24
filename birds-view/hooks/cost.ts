// What Bird's view's own summaries cost, worked out from a fork's token counts. No engine calls here.
// The engine prices no single call: a fork answers token counts alone, and the session's cost sums every request
// with no part per mod. So this is an estimate at Anthropic's list price, never the bill (the d.ts's SessionCost):
// fast mode, a managed `modelPricing` and a cloud provider's own prices are not in it.
import type { ModelUsage } from 'claude-code'

/** US dollars per million tokens: uncached input, output, and a cache read. */
type Card = { input: number; output: number; read: number }

/**
 * List prices as of 2026-12. The first row whose `id` matches wins, so a version comes before its family. A cache
 * write costs 1.25 times `input` for five minutes and twice for an hour. `long` is the price for a prompt over
 * LONG_PROMPT tokens; only Haiku 5.5 has one.
 */
const PRICES: readonly (Card & { id: RegExp; long?: Card })[] = [
  { id: /opus-5-[56]/, input: 4, output: 20, read: 0.2 },
  { id: /opus/, input: 5, output: 25, read: 0.5 },
  { id: /(fable|mythos)-5-2/, input: 8, output: 40, read: 0.2 },
  { id: /(fable|mythos)-5-1/, input: 10, output: 50, read: 0.25 },
  { id: /fable|mythos/, input: 10, output: 50, read: 1 },
  { id: /sonnet-5-[56]/, input: 2, output: 10, read: 0.1 },
  { id: /sonnet-5/, input: 2, output: 10, read: 0.2 },
  { id: /sonnet/, input: 3, output: 15, read: 0.3 },
  { id: /haiku-5-5/, input: 0.1, output: 0.5, read: 0.01, long: { input: 0.5, output: 2.5, read: 0.05 } },
  { id: /haiku/, input: 1, output: 5, read: 0.1 },
]

const LONG_PROMPT = 100_000

/**
 * A fork's cost in US dollars, on `model` (the session's, as the engine spells it: `claude-opus-5-5`, `Opus 5.5`
 * and `claude-opus-5-5[1m]` all read as Opus 5.5), with cache writes at `ttl`'s rate. 0 for a model the table
 * has no row for: no estimate rather than another model's.
 */
export const usdOf = (usage: ModelUsage, model: string, ttl: string | undefined) => {
  const id = model.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const row = PRICES.find(p => p.id.test(id))
  if (row === undefined) return 0
  const prompt = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
  const card = row.long !== undefined && prompt > LONG_PROMPT ? row.long : row
  const write = card.input * (ttl === '1h' ? 2 : 1.25)

  return (
    (usage.input_tokens * card.input +
      usage.output_tokens * card.output +
      usage.cache_read_input_tokens * card.read +
      usage.cache_creation_input_tokens * write) /
    1_000_000
  )
}

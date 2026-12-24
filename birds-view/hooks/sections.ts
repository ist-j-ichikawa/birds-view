// The one place the board's sections exist: the prompt, the parser, the pane, the widget and Copy read this.
// A heading's emoji is how its answer is found again, so each emoji is the section's alone.
// `max` is the section's share of the glance: the most bullets the prompt asks for, and the parser and the pane keep.
// `rule` is what the prompt asks of the section, read after its heading's word ("Goal restates ...").

export const SECTIONS = [
  {
    key: 'goal',
    label: 'goal',
    heading: '🎯 Goal',
    always: true,
    max: 1,
    rule: "restates in your own words the person's purpose and the problem it solves, not the task at hand.",
  },
  {
    key: 'now',
    label: 'now',
    heading: '📍 Now',
    max: 2,
    rule: 'says first which stage the whole work has reached, then the last outcome that was verified, not what was meant to happen. In plain terms: "the narrow-width bugs are fixed and checked", not which checks ran.',
  },
  {
    // Shown as `ask`; the key stays `open`, as stored boards are keyed by it.
    key: 'open',
    label: 'ask',
    heading: '❓ Ask',
    max: 3,
    rule: 'lists only the questions still waiting on the person, ones only they can answer, each phrased as the question in both forms. A to-do, a check the assistant could run itself, or a wait on someone else is not one.',
  },
  { key: 'next', label: 'next', heading: '👉 Next', max: 1, rule: 'names the next milestone, not a task list.' },
  {
    key: 'done',
    label: 'done',
    heading: '✅ Decided',
    max: 3,
    rule: 'lists the decisions that shape the product, the kind the person would still remember a week later, newest first. Each says what was decided, and its long form then adds why.',
  },
] as const

export type SectionKey = (typeof SECTIONS)[number]['key']

/** The section whose bullets wait on the person: they stand out in the pane, and the widget counts them. */
export const WAITING: SectionKey = 'open'

/** What the pane puts first and bright, in this order; the other sections follow in dim. The prompt keeps SECTIONS' order. */
export const FOCUS: readonly SectionKey[] = ['now', 'open']

/** What the desktop widget leads with: the first of these that has a bullet. */
export const WIDGET_LEAD: readonly SectionKey[] = ['next', 'goal']

const rowOf = (key: SectionKey) => SECTIONS.find(s => s.key === key)

const headingOf = (key: SectionKey): string => rowOf(key)?.heading ?? key

/** The heading's emoji, which survives when the model translates the words. */
export const glyphOf = (heading: string) => heading.split(' ')[0] ?? heading

/** A section's emoji, the one its heading leads with. */
export const emojiOf = (key: SectionKey) => glyphOf(headingOf(key))

/** The heading's words, as the prompt's rules name the section. */
export const wordOf = (key: SectionKey) => headingOf(key).split(' ').slice(1).join(' ')

/** A section's label, as the pane and the widget write it. */
export const labelOf = (key: SectionKey): string => rowOf(key)?.label ?? key

/** The most bullets a section keeps. */
export const maxOf = (key: SectionKey): number => rowOf(key)?.max ?? 0

/** A section's bullets within its `max`: the first ones, as the prompt puts what matters most (in Decided, the newest) first. */
export const capped = <T>(key: SectionKey, list: readonly T[]): T[] => list.slice(0, maxOf(key))

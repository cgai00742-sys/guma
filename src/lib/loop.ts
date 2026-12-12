/**
 * The learning loop -- how client work is shown (CG, 12 Dec 2026).
 *
 * CG: "We create a plan with them, execute the plan, review how it went,
 * learn from the build, then return to the client and deliver it with the
 * potential to create another plan for future products."
 *
 * The seven stored stages do not change; nothing is migrated. The loop is a
 * way of READING them, in five steps, and a board of four columns:
 *
 *   Plan     intake · approval · design        (with the client)
 *   Make     scheduled · building
 *   Review   review, while its checks are still open
 *   Learn    review, once only the lesson is left (or it is written)
 *   Deliver  delivered -- and from there, the next plan
 *
 * Learn is deliberately NOT an eighth stage. A stage is a gate to clear, and
 * "less is more" means the lesson rides on the Review gate as one item with a
 * note (gates.ts, `learned`). The board gives Review and Learn one column;
 * the loop header counts them apart, so it is visible which projects are only
 * waiting on someone to write down what the build taught.
 *
 * Seven columns at 212px each was why Delivered sat off the right edge of
 * the screen. Four always fit.
 *
 * IN-HOUSE WORK (CG, 12 Dec 2026: "incorporate this methodology for
 * In-House design as well") reads the same five steps off its own three
 * stages, still with no new stage and no migration:
 *
 *   Plan     Working, before anything is printed or logged
 *   Make     Working, once it has
 *   Review   Made, while "what it made" is open
 *   Learn    Made, once only the lesson is left
 *   Deliver  Done: on the Shelf or in its series
 *
 * and the return step is the next piece of the same series, continuing
 * from this one and carrying its lesson. Its board keeps its three columns,
 * which already fit.
 *
 * Pure: no data access, so it is tested on its own.
 */
import type { GateAnswer, JobKind, JobPhase } from './data.types'

export type LoopStep = 'plan' | 'make' | 'review' | 'learn' | 'deliver'

/** The step subtitles for the shop's own work. */
export const IN_HOUSE_STEP_SUB: Record<LoopStep, string> = {
  plan: 'what you are making',
  make: 'printing and logging',
  review: 'what came out of it',
  learn: 'what the piece taught',
  deliver: 'on the Shelf, or done',
}

export const LOOP_STEPS: { key: LoopStep; label: string; sub: string }[] = [
  { key: 'plan', label: 'Plan', sub: 'with the client' },
  { key: 'make', label: 'Make', sub: 'schedule and print' },
  { key: 'review', label: 'Review', sub: 'check it against the brief' },
  { key: 'learn', label: 'Learn', sub: 'what the build taught' },
  { key: 'deliver', label: 'Deliver', sub: 'back to the client' },
]

export type LoopColumn = 'plan' | 'make' | 'review' | 'deliver'

export const LOOP_COLUMNS: { key: LoopColumn; label: string; phases: JobPhase[] }[] = [
  { key: 'plan', label: 'Plan', phases: ['intake', 'approval', 'design'] },
  { key: 'make', label: 'Make', phases: ['scheduled', 'building'] },
  { key: 'review', label: 'Review & learn', phases: ['review'] },
  { key: 'deliver', label: 'Delivered', phases: ['delivered'] },
]

/** The Review gate item that holds the lesson. */
export const LESSON_KEY = 'learned'

export function columnOf(phase: JobPhase): LoopColumn {
  return LOOP_COLUMNS.find((c) => c.phases.includes(phase))?.key ?? 'plan'
}

/**
 * Which of the five steps a client project is on.
 *
 * `reviewOpen` is how many Review gate items, the lesson aside, are still
 * neither ticked nor skipped. With none left, the project is on Learn.
 */
export function loopStepOf(phase: JobPhase, reviewOpen = 0, kind: JobKind = 'client', started = true): LoopStep {
  if (kind === 'inhouse') {
    // In-house stores design / review / delivered (Working / Made / Done).
    if (phase === 'delivered') return 'deliver'
    if (phase === 'review') return reviewOpen > 0 ? 'review' : 'learn'
    return started ? 'make' : 'plan'
  }
  const col = columnOf(phase)
  if (col === 'review') return reviewOpen > 0 ? 'review' : 'learn'
  return col
}

/**
 * Where a card dropped on a column lands. Into the same column: nowhere
 * (null). Forward: the column's first stage, so no stage's work is skipped
 * by a drag. Backward: the column's last stage, the nearest step back.
 */
export function dropPhase(from: JobPhase, to: LoopColumn): JobPhase | null {
  const fromIdx = LOOP_COLUMNS.findIndex((c) => c.key === columnOf(from))
  const toIdx = LOOP_COLUMNS.findIndex((c) => c.key === to)
  if (toIdx === fromIdx || toIdx < 0) return null
  const phases = LOOP_COLUMNS[toIdx].phases
  return toIdx > fromIdx ? phases[0] : phases[phases.length - 1]
}

/** The written lesson on a project, from its Review gate answers. */
export function lessonFrom(reviewAnswers: Record<string, GateAnswer> | undefined): string | null {
  const note = reviewAnswers?.[LESSON_KEY]?.note?.trim()
  return note ? note : null
}

/**
 * What to start the lesson from: the build's own numbers, so the note is
 * about what happened rather than a blank box. Only facts the app holds.
 */
export function lessonPrompt(
  f: {
    actualHours: number
    machineHours: number
    failedUnits: number
    reprintsEver: number
    actualCost: number
    quotePreTax: number | null
  },
  money: (n: number) => string = (n) => n.toFixed(2),
): string {
  const bits: string[] = []
  const h = (n: number) => `${Math.round(n * 10) / 10} h`
  if (f.actualHours > 0 || f.machineHours > 0) {
    bits.push(`${h(f.actualHours)} of your time and ${h(f.machineHours)} on the machines`)
  }
  if (f.reprintsEver > 0) bits.push(`${f.reprintsEver} part${f.reprintsEver === 1 ? '' : 's'} sent back for a reprint`)
  if (f.quotePreTax != null && f.actualCost > 0) {
    bits.push(`cost ${money(f.actualCost)} against ${money(f.quotePreTax)} quoted`)
  }
  const numbers = bits.length ? `This build: ${bits.join(', ')}. ` : ''
  return `${numbers}What would you change next time, in the file, the settings or the quote?`
}

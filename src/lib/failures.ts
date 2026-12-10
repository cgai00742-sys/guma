/**
 * What went wrong on a build, counted the two ways it happens.
 *
 * CG, 10 Dec: the 32" Anson closeout said "no failures". It read only
 * failed_units, which counts runs recorded as FAILED -- but a print stopped
 * part way is recorded as cancelled, and a piece that came off warped and
 * was printed again is a part failure on a run that succeeded. The Anson
 * had both: two prints stopped for warping, and two pieces failed and
 * reprinted. Neither reached the page.
 */
import type { PartRow, PrintRunRow } from './data.types'

export interface FailureSummary {
  /** Prints that did not finish: failed or stopped part way. */
  stoppedRuns: number
  stoppedUnits: number
  /** Copies failed at the check and sent back, net of fails undone as a mistake. */
  piecesFailed: number
  /** Why, most common first: "Warping ×3". */
  reasons: string[]
}

export function failureSummary(runs: Pick<PrintRunRow, 'outcome' | 'unitsUsed' | 'failureReason'>[], parts: Pick<PartRow, 'history'>[]): FailureSummary {
  const why = new Map<string, number>()
  const add = (r: string | null | undefined) => {
    const k = (r ?? '').split(/[·.—]/)[0].trim()
    if (k) why.set(k, (why.get(k) ?? 0) + 1)
  }
  const stopped = runs.filter((r) => r.outcome !== 'success')
  stopped.forEach((r) => add(r.failureReason))
  let pieces = 0
  for (const p of parts) {
    // Oldest first, so an undo cancels the fail it undid, reason and all.
    const fails: { n: number; note: string | null }[] = []
    for (const h of [...p.history].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '') || (a.id ?? 0) - (b.id ?? 0))) {
      const n = h.copies?.length ?? h.n ?? 1
      if (h.toStatus === 'reprint') fails.push({ n, note: h.note })
      else if (h.fromStatus === 'reprint' && /^Undid the fail/.test(h.note ?? '')) fails.pop()
    }
    for (const f of fails) {
      pieces += f.n
      add(f.note)
    }
  }
  return {
    stoppedRuns: stopped.length,
    stoppedUnits: stopped.reduce((a, r) => a + (r.unitsUsed ?? 0), 0),
    piecesFailed: Math.max(0, pieces),
    reasons: [...why].sort((a, b) => b[1] - a[1]).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)),
  }
}

/** One line for a document: "2 pieces reprinted · 8 g in 2 stopped prints · Warping ×4", or "no failures". */
export function failureLine(f: FailureSummary, unit: string): string {
  const parts = [
    f.piecesFailed ? `${f.piecesFailed} piece${f.piecesFailed === 1 ? '' : 's'} failed and reprinted` : null,
    f.stoppedRuns
      ? `${Math.round(f.stoppedUnits).toLocaleString()} ${unit} in ${f.stoppedRuns} print${f.stoppedRuns === 1 ? '' : 's'} that did not finish`
      : null,
  ].filter(Boolean)
  if (!parts.length) return 'no failures'
  return [...parts, f.reasons.length ? f.reasons.join(', ') : null].filter(Boolean).join(' · ')
}

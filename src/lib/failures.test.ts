import { describe, expect, it } from 'vitest'
import { failureLine, failureSummary } from './failures'

let t = 0
const h = (fromStatus: string | null, toStatus: string, note: string | null = null) => ({ id: ++t, at: `2026-11-0${t % 9}T10:00`, fromStatus, toStatus, note, copies: [1], n: 1 }) as never

describe('what went wrong on a build (CG, 10 Dec: the 32" Anson closeout said "no failures")', () => {
  it('counts stopped prints and pieces failed at the check, not only runs marked failed', () => {
    const runs = [
      { outcome: 'success', unitsUsed: 283, failureReason: null },
      { outcome: 'cancelled', unitsUsed: 6, failureReason: 'Warping' },
      { outcome: 'cancelled', unitsUsed: 2, failureReason: 'Warping' },
    ] as never[]
    const parts = [
      { history: [h('printed', 'reprint', 'Warping'), h('reprint', 'printed', 'Replaced by the 2026-11-09 print.')] },
      { history: [h('pending', 'reprint', 'Warping · brim on'), h('reprint', 'printed')] },
      // Failed by mistake and undone: not a failure.
      { history: [h('printed', 'reprint', 'Layer shift'), h('reprint', 'printed', 'Undid the fail: marked by mistake.')] },
    ] as never[]
    const f = failureSummary(runs, parts)
    expect([f.stoppedRuns, f.stoppedUnits, f.piecesFailed]).toEqual([2, 8, 2])
    expect(failureLine(f, 'g')).toBe('2 pieces failed and reprinted · 8 g in 2 prints that did not finish · Warping ×4')
    expect(failureLine(failureSummary([{ outcome: 'success', unitsUsed: 9, failureReason: null }] as never[], []), 'g')).toBe('no failures')
  })
})

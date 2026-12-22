import { describe, expect, it } from 'vitest'
import { pieceName, piecesCount, piecesSummary, plateRows, printPieces, replacementCandidates, waitingToCheck } from './PlateCheck'
import type { PartRow, PrintRunRow, SliceImportRow, SliceSectionRow } from '../lib/data.types'

let id = 0
const ev = (runId: string, copies: number[], at: string, toStatus: 'printed' | 'reprint' | 'passed' = 'printed') =>
  ({ id: ++id, kind: 'status', toStatus, fromStatus: null, copies, runId, at, n: null, note: null, actor: null, sliceImportId: null }) as never
const part = (pid: string, qty: number, copyStates: string[], history: unknown[]): PartRow =>
  ({ id: pid, label: pid, qty, status: 'printed', note: null, sort: 0, history, variants: [], chosenSectionId: null, printedN: 0, passedN: 0, reprintN: 0, copyStates, spareN: 0 }) as never
const sec = (partId: string, qty = 1): SliceSectionRow => ({ id: `s-${partId}-${++id}`, partId, label: partId, qty, estMinutes: null, estGrams: null, material: null })
const where = (r: string) => (r === 'nov1' ? '2026-11-01 · PETG 31m' : r)

describe('the parts on a plate (CG, 25 Nov)', () => {
  it('reads slicer instances as copies of one piece, for titles', () => {
    expect(pieceName("Gu'ut lucha (Instance 3)")).toBe("Gu'ut lucha")
    expect(piecesSummary([{ label: 'A', qty: 1 }, { label: 'B', qty: 2 }, { label: 'C', qty: 1 }, { label: 'D', qty: 1 }, { label: 'E', qty: 1 }])).toBe('A, 2 × B, C and 2 more')
  })

  it('lists every part the plate file holds, one row each -- even ones another plate already counted', () => {
    // The Nov 12 PETG plate printed the same 14 pieces the Nov 1 plate had;
    // each part needs 1, so its print marked nothing. Before, it showed none.
    const parts = [part('lucha (Instance 1)', 1, ['printed'], [ev('nov1', [1], '2026-11-01T10:00')]), part('lucha (Instance 2)', 1, ['passed'], [ev('nov1', [1], '2026-11-01T10:00')])]
    const rows = plateRows([sec('lucha (Instance 1)'), sec('lucha (Instance 2)')], parts, new Set(['nov12']), where)
    expect(rows.map((r) => [r.part.label, r.kind, r.where, r.copies.map((c) => c.state)])).toEqual([
      ['lucha (Instance 1)', 'elsewhere', '2026-11-01 · PETG 31m', ['printed']],
      ['lucha (Instance 2)', 'elsewhere', '2026-11-01 · PETG 31m', ['passed']],
    ])
  })

  it("acts on this plate's own copies, and a piece failed here and reprinted elsewhere is checked there", () => {
    const parts = [
      part('Body1', 1, ['printed'], [ev('a', [1], '2026-11-09T10:00'), ev('a', [1], '2026-11-09T11:00', 'reprint'), ev('b', [1], '2026-11-11T10:00')]),
      part('torus', 2, ['printed', 'printed'], [ev('a', [1, 2], '2026-11-09T10:00')]),
    ]
    const onA = plateRows([sec('Body1'), sec('torus', 2)], parts, new Set(['a']), (r) => r)
    expect(onA.map((r) => [r.part.label, r.kind, r.onPlate, r.copies.length])).toEqual([
      ['Body1', 'reprinted', 1, 0],
      ['torus', 'mine', 2, 2],
    ])
    const onB = plateRows([sec('Body1')], parts, new Set(['b']), (r) => r)
    expect(onB.map((r) => [r.kind, r.copies.length])).toEqual([['mine', 1]])
  })

  it('keeps each copy its own row, and an undone check stays on its plate (CG, 26 Nov)', () => {
    // Two shells: copy 1 failed, copy 2 passed by mistake and undone on the same print.
    const parts = [
      part('shell', 2, ['reprint', 'printed'], [ev('a', [1, 2], '2026-11-09T10:00'), ev('a', [1], '2026-11-09T11:00', 'reprint'), ev('a', [2], '2026-11-09T11:01', 'passed'), ev('a', [2], '2026-11-09T11:02')]),
    ]
    const [row] = plateRows([sec('shell', 2)], parts, new Set(['a']), (r) => r)
    expect([row.kind, row.copies.map((c) => [c.copy, c.state, c.runId])]).toEqual(['mine', [[1, 'reprint', 'a'], [2, 'printed', 'a']]])
  })

  describe('a failure and the later print that replaced it (CG, 27 Nov)', () => {
    // The 32" Anson cross-member: printed Oct 30 (recorded clean), printed
    // again Nov 9 on a plate with Body1 -- which filled nothing of it.
    const run = (id: string, day: string, slice: string, outcome = 'success') => ({ id, startedAt: day, sliceImportId: slice, outcome }) as unknown as PrintRunRow
    const runs = [run('oct30', '2026-10-30', 'p1'), run('nov9', '2026-11-09', 'p2'), run('nov11', '2026-11-11', 'p3', 'failed'), run('oct1', '2026-10-01', 'p2')]
    const slices = [
      { id: 'p1', sections: [sec('cross'), sec('outrigger')] },
      { id: 'p2', sections: [sec('cross'), sec('Body1')] },
      { id: 'p3', sections: [sec('cross')] },
    ] as unknown as SliceImportRow[]

    it('offers the later clean prints of the piece that filled nothing', () => {
      const cross = part('cross', 1, ['printed'], [ev('oct30', [1], '2026-10-30T10:00')])
      expect(replacementCandidates({ part: cross, runId: 'oct30' }, runs, slices).map((r) => r.id)).toEqual(['nov9'])
      // A print that filled a copy of it is not a spare.
      const two = part('cross', 2, ['printed', 'printed'], [ev('oct30', [1], '2026-10-30T10:00'), ev('nov9', [2], '2026-11-09T10:00')])
      expect(replacementCandidates({ part: two, runId: 'oct30' }, runs, slices)).toEqual([])
    })

    it('shows each plate its own piece once linked, and goes back when undone', () => {
      const linked = part('cross', 1, ['printed'], [
        ev('oct30', [1], '2026-10-30T10:00'),
        ev('oct30', [1], '2026-11-27T10:00', 'reprint'),
        ev('nov9', [1], '2026-11-27T10:01'),
      ])
      const onOct30 = plateRows([sec('cross')], [linked], new Set(['oct30']), (r) => r)
      expect(onOct30.map((r) => [r.kind, r.where, r.replaced?.map((x) => [x.copy.copy, x.failedOn])])).toEqual([['reprinted', 'nov9', [[1, 'oct30']]]])
      const onNov9 = plateRows([sec('cross')], [linked], new Set(['nov9']), (r) => r)
      expect(onNov9.map((r) => [r.kind, r.copies.map((c) => [c.state, c.runId])])).toEqual([['mine', [['printed', 'nov9']]]])

      // Undone: failed on Oct 30 again, still to reprint; Nov 9 an extra print.
      const undone = part('cross', 1, ['reprint'], [...linked.history, ev('oct30', [1], '2026-11-27T10:02', 'reprint')])
      expect(plateRows([sec('cross')], [undone], new Set(['oct30']), (r) => r).map((r) => [r.kind, r.copies.map((c) => c.state)])).toEqual([['mine', ['reprint']]])
      expect(plateRows([sec('cross')], [undone], new Set(['nov9']), (r) => r).map((r) => r.kind)).toEqual(['elsewhere'])
    })
  })

  it('undoes a mark back to what the copy was: never printed stays never printed (bug, 29 Nov)', () => {
    // A failed plate sends a copy that never came off straight to failed.
    const never = part('lucha', 1, ['reprint'], [ev('bad', [1], '2026-11-12T21:00', 'reprint')])
    expect(plateRows([sec('lucha')], [never], new Set(['bad']), (r) => r)[0].copies.map((c) => [c.state, c.before])).toEqual([['reprint', 'pending']])
    // Printed, then failed on inspection: undo is back to printed.
    const judged = part('lucha', 1, ['reprint'], [ev('a', [1], '2026-11-12T21:00'), ev('a', [1], '2026-11-13T09:00', 'reprint')])
    expect(plateRows([sec('lucha')], [judged], new Set(['a']), (r) => r)[0].copies.map((c) => c.before)).toEqual(['printed'])
  })

  it('names the piece the QC gate waits on, and the print it is checked on (CG, 9 Dec: 32" Anson)', () => {
    // Failed on the Oct 30 plate, linked to the Nov 9 print, never passed:
    // every plate looked green while the gate sat at 36 of 37.
    const cross = part('Center Cross-Member v2', 1, ['printed'], [
      ev('oct30', [1], '2026-11-25T07:18'),
      ev('oct30', [1], '2026-11-28T00:54:09.234', 'reprint'),
      ev('nov9', [1], '2026-11-28T00:54:09.241'),
    ])
    const done = part('Outrigger', 1, ['passed'], [ev('oct30', [1], '2026-11-25T07:18'), ev(null as never, [1], '2026-11-27T01:00', 'passed')])
    expect(waitingToCheck([cross, done]).map((w) => [w.part.label, w.copy, w.runId])).toEqual([['Center Cross-Member v2', 1, 'nov9']])
    // On the Nov 9 plate it is this plate's own piece, waiting for a Pass.
    const onNov9 = plateRows([sec('Center Cross-Member v2')], [cross], new Set(['nov9']), (r) => r)
    expect(onNov9.map((r) => [r.kind, r.copies.map((c) => c.state)])).toEqual([['mine', ['printed']]])
  })
})

describe('what one print of a plate made (Chach, 21 Dec 2026)', () => {
  const sections = [sec('A'), sec('B', 2)]
  it('reads the marks a print left on the build sheet: lost, came off, failed when checked', () => {
    const parts = [
      part('A', 1, ['printed'], [ev('bad', [1], '2026-12-15T01:00', 'reprint'), ev('good', [1], '2026-12-15T02:00')]),
      part('B', 2, ['reprint', 'printed'], [ev('bad', [1, 2], '2026-12-15T01:00', 'reprint'), ev('good', [1, 2], '2026-12-15T02:00'), ev('good', [1], '2026-12-16T01:00', 'reprint')]),
    ]
    const bad = printPieces({ id: 'bad', outcome: 'failed' }, sections, parts, [], where)
    expect(bad.map((r) => [r.part.label, r.kind, r.lost, r.bad])).toEqual([['A', 'reprinted', 1, 1], ['B', 'reprinted', 2, 2]])
    expect(piecesCount(bad)).toBe('none of 3 came off')
    const good = printPieces({ id: 'good', outcome: 'success' }, sections, parts, [], where)
    expect(good.map((r) => [r.part.label, r.kind, r.lost, r.bad])).toEqual([['A', 'mine', 0, 0], ['B', 'mine', 0, 1]])
    expect(piecesCount(good)).toBe('2 of 3 came off')
  })

  it('goes by the pieces recorded with the print on your own work, and says where they went', () => {
    const parts = [part('A', 1, ['printed'], [ev('dec20', [1], '2026-12-20T01:00')]), part('B', 2, ['printed', 'printed'], [ev('dec20', [1, 2], '2026-12-20T01:00')])]
    const item = (runId: string, label: string, status: string) => ({ id: `${++id}`, runId, sectionId: null, label, status }) as never
    const made = [item('good', 'A', 'shelved'), item('good', 'B', 'made'), item('good', 'B', 'failed'), item('bad', 'A', 'failed')]
    const rows = printPieces({ id: 'good', outcome: 'success' }, sections, parts, made, where)
    expect(rows.map((r) => [r.kind, r.lost, r.went])).toEqual([['elsewhere', 0, 'on the Shelf'], ['elsewhere', 1, null]])
  })
})

import { describe, expect, it } from 'vitest'
import type { SpoolRow } from './data.types'
import { listNumbers, nextSpoolNumber, printedWithoutSpool, skippedNumbers, spoolFlags, validateSpool } from './spools'

const spool = (number: number, over: Partial<SpoolRow> = {}): SpoolRow => ({
  id: `s${number}`,
  number,
  materialId: 'pla',
  materialName: 'PLA',
  swatch: '#fff',
  openedOn: '2026-12-10',
  emptiedOn: null,
  note: null,
  hasPhoto: false,
  createdAt: '2026-12-10T08:00:00',
  ...over,
})

describe('the spool log', () => {
  it('offers the number after the highest one, and names the ones skipped', () => {
    expect(nextSpoolNumber([])).toBe(1)
    expect(nextSpoolNumber([spool(1), spool(4)])).toBe(5)
    expect(skippedNumbers([spool(1), spool(2), spool(5)])).toEqual([3, 4])
    expect(skippedNumbers([spool(2)])).toEqual([1])
    expect(skippedNumbers([])).toEqual([])
    expect(listNumbers([13])).toBe('#13')
    expect(listNumbers([13, 15, 16])).toBe('#13, #15 and #16')
  })

  it('flags a material printed on a day no spool of it was open, only since the log began', () => {
    const spools = [
      spool(1, { materialId: 'pla', openedOn: '2026-12-10' }),
      spool(2, { materialId: 'wood', openedOn: '2026-12-10', emptiedOn: '2026-12-12', createdAt: '2026-12-10T09:00:00' }),
    ]
    const runs = [
      { materialId: 'petg', at: '2026-12-01T10:00:00' }, // before the log began: not counted
      { materialId: 'petg', at: '2026-12-11T10:00:00' }, // no PETG spool at all
      { materialId: 'petg', at: '2026-12-11T15:00:00' },
      { materialId: 'pla', at: '2026-12-11T10:00:00' }, // PLA #1 open
      { materialId: 'wood', at: '2026-12-12T10:00:00' }, // emptied that day: still counts as open
      { materialId: 'wood', at: '2026-12-14T10:00:00' }, // after wood #2 ran out
    ]
    const out = printedWithoutSpool(spools, runs)
    expect(out).toEqual([
      { materialId: 'petg', prints: 2, days: ['2026-12-11'] },
      { materialId: 'wood', prints: 1, days: ['2026-12-14'] },
    ])
    expect(printedWithoutSpool([], runs)).toEqual([])
    expect(spoolFlags([spool(1), spool(3)], []).count).toBe(1)
  })

  it('refuses a spool with no number, material or date', () => {
    expect(() => validateSpool({ number: 1.5, materialId: 'pla', openedOn: '2026-12-10', note: null })).toThrow(/whole number/)
    expect(() => validateSpool({ number: 1, materialId: '', openedOn: '2026-12-10', note: null })).toThrow(/material/)
    expect(() => validateSpool({ number: 1, materialId: 'pla', openedOn: '', note: null })).toThrow(/date/)
  })
})

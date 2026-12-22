/** Sizes from the outline, and the scale they give away, on the real
 *  measurements of jobs 199 (1:740k), 210 (1:900k) and 171 (CG, 22 Dec 2026). */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { InboxRow } from './data.types'
import { sizeOfOutline, sizeWords, type PieceSize } from './pieceSize'
import { plateName, withGuesses, wrongScale } from './plateName'
import { pieceSizes } from './sliceImport'

const turned = (w: number, d: number, deg: number) => {
  const a = (deg * Math.PI) / 180
  return [[0, 0], [w, 0], [w, d], [0, d]].map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)])
}

describe('sizeOfOutline', () => {
  it('is the same however the piece was turned on the bed', () => {
    const flat = { across: 457.2, long: 457.2, short: 6 }
    expect(sizeOfOutline(turned(457.16, 6, 0))).toEqual(flat)
    expect(sizeOfOutline(turned(457.16, 6, 45))).toEqual(flat)
  })
  it('is nothing when there is no outline', () => {
    for (const x of [undefined, 'x', [], [[1, 1], [2, 2]], [[1, 1], [2, 2], [3, 3]]]) expect(sizeOfOutline(x)).toBeNull()
  })
})

it('says a size, or both ends when copies differ', () => {
  const s = (across: number): PieceSize => ({ across, long: across, short: 3 })
  expect(sizeWords([s(205.1)])).toBe('205 mm across')
  expect(sizeWords([s(12.4)])).toBe('12.4 mm across')
  expect(sizeWords([s(125.1), s(53.2)])).toBe('53 to 125 mm across')
  expect(sizeWords([])).toBeNull()
  expect(sizeWords(undefined)).toBeNull()
})

it('reads the outlines out of a real PrusaSlicer file', async () => {
  const sizes = await pieceSizes('maui-top_prusa-xl.bgcode', new Uint8Array(readFileSync('samples/maui-top_prusa-xl.bgcode')))
  const [maui] = sizes.get('Maui LAND STANDALONE 3x')!
  expect(maui.across).toBeGreaterThan(50)
  expect(maui.across).toBeLessThan(360)
  expect((await pieceSizes('x.gcode', new Uint8Array(4))).size).toBe(0)
})

describe('a scale the size gives away', () => {
  const JOBS = [
    { jobId: 'set740', title: 'Hawai’i Set 1:740k' },
    { jobId: 'set900', title: 'Hawai’i Set 1:900k' },
  ]
  // across, long, short, as measured in the files.
  const REAL: Record<string, Record<string, [number, number, number]>> = {
    '1-740k': { 'Hawaiʻi (Big Island)': [205.1, 186.9, 164.9], Maui: [105.4, 104.4, 57.7], 'Kahoʻolawe (Kahoolawe)': [24.7, 24.3, 14.5] },
    '1-900k': { 'Hawaiʻi (Big Island)': [168.6, 153.7, 135.6], Maui: [86.7, 85.9, 47.4], 'Kahoʻolawe (Kahoolawe)': [20.3, 20, 11.9] },
  }
  const islands = Object.keys(REAL['1-740k'])
  /** A set named for one scale whose pieces are really of another. */
  const print = (id: string, named: string, real: string | ((island: string) => string), more: Partial<InboxRow> = {}) =>
    ({
      id,
      fileName: 'old project.bgcode',
      objects: islands.map((n) => {
        const [across, long, short] = REAL[typeof real === 'string' ? real : real(n)][n]
        return { label: `${n} PIECE${named && ` ${named}`}`, qty: 1, estGrams: null, sizes: [{ across, long, short }] }
      }),
      status: 'new', decision: {}, suggestedJobId: null, suggestReason: null, endedAt: '2026-12-09', createdAt: '2026-12-09', ...more,
    }) as InboxRow
  const approved = (jobId: string): Partial<InboxRow> => ({ status: 'approved', decision: { jobId } })
  const good = print('a', '1-740k', '1-740k', approved('set740'))

  it('stays quiet when name and size agree, at the same scale or another', () => {
    for (const s of ['1-740k', '1-900k']) {
      const [r] = withGuesses([good, print('b', s, s)], JOBS)
      expect(r).toMatchObject({ measuredScale: null, oddSizes: {} })
    }
  })
  it('goes by the size when every piece is named for the wrong scale', () => {
    const [r] = withGuesses([good, print('b', '1-740k', '1-900k')], JOBS)
    expect(r).toMatchObject({ measuredScale: '1:900k', oddSizes: {} })
    expect(plateName(r)).toMatchObject({ scale: '1:900k', namedScale: '1:740k', title: expect.stringContaining('PIECE 1:900k') })
    expect(wrongScale(r, 'Hawai’i Set 1:740k')).toMatchObject({ plate: '1:900k' })
    expect(r.suggestedJobId).toBe('set900')
  })
  it('points at the one piece that is the wrong size', () => {
    const [r] = withGuesses([good, print('b', '1-740k', (n) => (n === 'Maui' ? '1-900k' : '1-740k'))], JOBS)
    expect(r).toMatchObject({ measuredScale: null, oddSizes: { 'Maui PIECE 1-740k': '1:900k' } })
  })
  it('learns nothing from a waiting print, a clashing project, or prints that disagree', () => {
    const wrong = print('b', '1-740k', '1-900k')
    const waiting = { ...good, status: 'new' as const }
    const misfiled = { ...good, decision: { jobId: 'set900' } }
    const other = print('c', '1-740k', '1-900k', approved('set740'))
    for (const past of [[waiting], [misfiled], [good, other]]) {
      expect(withGuesses([...past, wrong], JOBS).find((r) => r.id === 'b')).toMatchObject({ measuredScale: null, oddSizes: {} })
    }
  })
  it('does not compare a different shape of the same name', () => {
    const odd = print('b', '1-740k', '1-900k')
    odd.objects!.forEach((o) => (o.sizes = [{ ...o.sizes![0], short: o.sizes![0].short / 2 }]))
    expect(withGuesses([good, odd], JOBS)[0]).toMatchObject({ measuredScale: null, oddSizes: {} })
  })
})

import { describe, expect, it } from 'vitest'
import { cleanScale, colorGuess, colorStock, familyNameFrom, scaleOrder, shortName, standardName, suggestFamilies } from './families'

describe('scales are written one way', () => {
  it.each([
    ['1:465k', '1:465k'],
    ['1-465k', '1:465k'],
    ['1:465K', '1:465k'],
    ['1:465,000', '1:465k'],
    ['1:465000', '1:465k'],
    ['1:192k', '1:192k'],
    ['1-700k', '1:700k'],
    ['1:1.5M', '1:1.5M'],
    ['1:250', '1:250'],
    ['3x', '3x'],
    ['  ', null],
  ])('%s → %s', (a, b) => expect(cleanScale(a)).toBe(b))

  it('orders bigger pieces first', () => {
    expect(['1:465k', '1:192k', null, '1:700k'].sort((a, b) => scaleOrder(a) - scaleOrder(b))).toEqual(['1:192k', '1:465k', '1:700k', null])
  })
})

describe('the standard name, Island – Format · Scale', () => {
  it('builds it the way the slicer files read', () => {
    expect(standardName('Maui', 'Hang + magnet', '1-465k')).toBe('Maui – Hang + magnet · 1:465k')
    expect(standardName('Oʻahu', '2mm top', null)).toBe('Oʻahu – 2mm top')
  })
  it('shows only the part after the family inside it', () => {
    expect(shortName('Maui – Hang + magnet · 1:465k', 'Maui')).toBe('Hang + magnet · 1:465k')
    expect(shortName('BathyTopo of Maui', 'Maui')).toBe('BathyTopo of Maui')
    expect(shortName('Maui Nui – 12×7 in model · 1:780k', 'Maui')).toBe('Maui Nui – 12×7 in model · 1:780k')
    expect(shortName('Maui 2mm Base', 'Maui')).toBe('Maui 2mm Base')
    expect(shortName('Maui', 'Maui')).toBe('Maui')
  })
})

describe('a new color guesses from its name', () => {
  it.each([
    ['Ocean blue', 'Blue'],
    ['Blue green', 'Green'],
    ['Slate grey', 'Gray'],
    ['Rose gold', 'Rose gold'],
    ['Lagoon', null],
  ])('%s files under %s', (name, etsy) => expect(colorGuess(name).etsyColor).toBe(etsy))
})

describe('stock by color', () => {
  it('adds batches of one color together, list order, not-said last', () => {
    const b = (color_id: string | null, made: number, left: number) => ({ color_id, units_made: made, units_left: left, units_reserved: 0 })
    expect(colorStock([b(null, 1, 1), b('g', 1, 0), b('b', 2, 2), b('b', 1, 1)], [{ id: 'b' }, { id: 'g' }])).toEqual([
      { colorId: 'b', made: 3, left: 3, reserved: 0 },
      { colorId: 'g', made: 1, left: 0, reserved: 0 },
      { colorId: null, made: 1, left: 1, reserved: 0 },
    ])
  })
})

describe('suggested families', () => {
  const series = [{ id: 's', name: 'BathyTopo' }]
  const jobs = [
    { jobId: 'jm', title: 'Maui BathyTopo', seriesId: 's' },
    { jobId: 'jk', title: 'Kauai BathyTopo', seriesId: 's' },
    { jobId: 'jb', title: 'Hawai’i (Big Island)', seriesId: 's' },
  ]
  const p = (id: string, design_job_id: string | null, family_id: string | null = null, archived = 0) => ({ id, design_job_id, family_id, archived })

  it('names the family from the project, less the series', () => {
    expect(familyNameFrom('Maui BathyTopo', 'BathyTopo')).toBe('Maui')
    expect(familyNameFrom('BathyTopo – Maui', 'BathyTopo')).toBe('Maui')
    expect(familyNameFrom('Hawai’i (Big Island)', 'BathyTopo')).toBe('Hawai’i (Big Island)')
    expect(familyNameFrom('BathyTopo', 'BathyTopo')).toBe('BathyTopo')
  })

  it('groups ungrouped products by the project they were made in, biggest first', () => {
    const out = suggestFamilies([p('a', 'jm'), p('b', 'jm'), p('c', 'jk'), p('d', null), p('e', 'jm', 'f1'), p('x', 'jk', null, 1)], jobs, series, [])
    expect(out).toEqual([
      { name: 'Maui', familyId: null, seriesId: 's', jobId: 'jm', jobTitle: 'Maui BathyTopo', productIds: ['a', 'b'] },
      { name: 'Kauai', familyId: null, seriesId: 's', jobId: 'jk', jobTitle: 'Kauai BathyTopo', productIds: ['c'] },
    ])
  })

  it('reuses a family that already has the name', () => {
    const out = suggestFamilies([p('a', 'jm')], jobs, series, [{ id: 'f1', name: 'maui', series_id: 's', archived: 0 }])
    expect(out[0]).toMatchObject({ name: 'maui', familyId: 'f1', productIds: ['a'] })
  })
})

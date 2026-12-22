/** Names and guesses from the plate, on the real prints that went wrong (CG, 22 Dec 2026). */
import { describe, expect, it } from 'vitest'
import { guessProject, plateName, withGuesses, wrongScale, type FiledPlate } from './plateName'
import { scaleIn } from './families'
import { guessSort } from './sortParts'
import type { InboxRow } from './data.types'

const plate = (fileName: string, ...labels: string[]) => ({ fileName, objects: labels.map((label) => ({ label, qty: 1, estGrams: null })) })
const filed = (jobId: string, at: string, p: ReturnType<typeof plate>): FiledPlate => ({ ...p, jobId, at })

const HAWAII_740 = plate('Hawaiʻi_PLATE-PROJECT_1-450k_0.6n_0.15mm_PLA_XLIS_7h46m.bgcode', 'Hawaiʻi PLATE 1-740k')
const islands = (scale: string) => ['Lānaʻi (Lanai)', 'Oʻahu (Oahu)', 'Kahoʻolawe (Kahoolawe)', 'Maui', 'Hawaiʻi (Big Island)'].map((n) => `${n} PIECE ${scale}`)
const MARIANAS = plate('PuertoRico_HANG-MAGNET_2MM_1-700k_0.4n_0.15mm_PLA_XLIS_2h17m.bgcode', 'Tinian 2MM TOP', 'Saipan 2MM TOP', 'Rota 2MM TOP')
const PUERTO_RICO = plate('PuertoRico_HANG-MAGNET_2MM_1-700k_0.4n_0.15mm_PLA_XLIS_5h14m.bgcode', 'PuertoRico HANG-MAGNET 2MM 1-700k')

const JOBS = [
  { jobId: 'set900', title: 'Hawai’i Set 1:900k' },
  { jobId: 'arch465', title: 'Hawai’i Archipelago - 1:465k Magnet plus wall mount' },
  { jobId: 'big', title: 'Hawai’i (Big Island)' },
  { jobId: 'pr', title: 'Puerto Rico BathyTopo' },
  { jobId: 'cham', title: 'Chamoru Archipelago' },
  { jobId: 'kauai', title: 'Kauai BathyTopo' },
  { jobId: 'rs', title: 'RS850' },
]

describe('scaleIn', () => {
  it('reads a scale out of a name, and nothing else', () => {
    expect(scaleIn('Hawaiʻi_PLATE-PROJECT_1-450k_0.6n_0.15mm')).toBe('1:450k')
    expect(scaleIn('Hawai’i Set 1:900k')).toBe('1:900k')
    expect(scaleIn('Map 1:465,000')).toBe('1:465k')
    expect(scaleIn('RS850 - 11.17.2026')).toBeNull()
    expect(scaleIn('Plate 1-2 of 3')).toBeNull()
    expect(scaleIn('32 Inch Model')).toBeNull()
  })
})

describe('plateName', () => {
  it('goes by the object, and says when the file name is another size (job 196)', () => {
    expect(plateName(HAWAII_740)).toEqual({ title: 'Hawaiʻi PLATE 1:740k', from: 'plate', scale: '1:740k', fileScale: '1:450k', namedScale: null })
  })
  it('lists several pieces, saying what they share once', () => {
    expect(plateName(plate('x.bgcode', ...islands('1-740k'))).title).toBe('Lānaʻi, Oʻahu, Kahoʻolawe +2 · PIECE 1:740k')
  })
  it('uses the file name when the objects say nothing', () => {
    const p = plateName(plate('Plate 2 - RS850_0.4n_0.15mm_PETG_XLIS_1h5m.bgcode', 'Shape-Box', 'Body1'))
    expect(p).toMatchObject({ title: 'Plate 2 - RS850', from: 'file' })
    expect(plateName({ fileName: 'Guam_TOP.gcode', objects: null })).toMatchObject({ title: 'Guam TOP', from: 'file' })
  })
})

describe('guessProject', () => {
  it('never guesses a project of another size, and names the one to start', () => {
    const before = [filed('set900', '2026-12-09', HAWAII_740)]
    expect(guessProject(HAWAII_740, JOBS, before)).toMatchObject({ jobId: null, newTitle: 'Hawai’i Set 1:740k' })
    // Once it exists, it is the guess.
    const jobs = [...JOBS, { jobId: 'set740', title: "Hawai'i Set 1:740k" }]
    expect(guessProject(HAWAII_740, jobs, before).jobId).toBe('set740')
    const set = plate('Hawai’i Set_1-900k.bgcode', ...islands('1-740k'))
    expect(guessProject(set, JOBS, [filed('set900', '2026-12-14', plate('a.bgcode', ...islands('1-900k')))])).toMatchObject({ jobId: null, newTitle: 'Hawai’i Set 1:740k' })
  })
  it('does not take one island of a set for the whole plate', () => {
    expect(guessProject(plate('a.bgcode', ...islands('1-740k')), JOBS, []).jobId).toBeNull()
  })
  it('does not send Mariana islands to Puerto Rico because the 3MF was reused (job 183)', () => {
    const before = [filed('pr', '2026-12-04', PUERTO_RICO)]
    expect(guessProject(MARIANAS, JOBS, before).jobId).toBeNull()
    expect(guessProject(PUERTO_RICO, JOBS, []).jobId).toBe('pr')
    // Filed once, the same islands go there again, whatever the file says.
    expect(guessProject(MARIANAS, JOBS, [...before, filed('cham', '2026-12-05', plate('other.bgcode', 'Saipan 2MM TOP', 'Rota 2MM TOP'))]).jobId).toBe('cham')
  })
  it('matches across ʻokina and spacing, and falls back to the file name for unnamed objects', () => {
    expect(guessProject(plate('z.bgcode', 'Kauaʻi HANG-MAGNET 1-465k'), JOBS, []).jobId).toBe('kauai')
    expect(guessProject(plate('Plate 2 - RS850_0.4n_1h.bgcode', 'Shape-Box'), JOBS, []).jobId).toBe('rs')
  })
})

describe('withGuesses', () => {
  const row = (id: string, p: ReturnType<typeof plate>, more: Partial<InboxRow> = {}) =>
    ({ id, ...p, status: 'new', decision: {}, suggestedJobId: null, suggestReason: null, endedAt: '2026-12-09', createdAt: '2026-12-09', ...more }) as InboxRow
  it('filing one print guesses the rest like it', () => {
    const [, b] = withGuesses([row('a', MARIANAS, { decision: { jobId: 'cham' } }), row('b', MARIANAS)], JOBS)
    expect(b).toMatchObject({ id: 'b', suggestedJobId: 'cham' })
  })
  it('drops an earlier guess of the wrong size, and learns nothing from prints set aside', () => {
    const [r] = withGuesses([row('a', HAWAII_740, { suggestedJobId: 'set900' })], JOBS)
    expect(r.suggestedJobId).toBeNull()
    const pr = row('p', PUERTO_RICO, { status: 'approved', decision: { jobId: 'pr' } })
    const aside = row('x', MARIANAS, { status: 'ignored', decision: { jobId: 'cham' } })
    expect(withGuesses([pr, aside, row('a', MARIANAS)], JOBS)[0].suggestedJobId).toBeNull()
  })
})

it('wrongScale names both sizes and the project to use instead', () => {
  expect(wrongScale(HAWAII_740, 'Hawai’i Set 1:900k')).toEqual({ plate: '1:740k', project: '1:900k', twin: 'Hawai’i Set 1:740k' })
  expect(wrongScale(HAWAII_740, 'Hawai’i (Big Island)')).toBeNull()
})

it('a new part is not named after a file of another size', () => {
  const part = { id: 'p', label: 'Maui PIECE 1-740k', copyStates: ['printed'], variants: [{ estGrams: 10, estMinutes: 10, sectionQty: 1 }] } as any
  const [g] = guessSort([{ label: 'Maui PIECE 1-740k', qty: 1, estGrams: 90, estMinutes: 90 }], 'Maui_1-450k_0.6n_1h.bgcode', [part])
  expect(g.choice).toMatchObject({ kind: 'new', label: expect.stringContaining('1-740k') })
})

// @vitest-environment jsdom
/**
 * The spool log (CG, 10 Dec 2026): log a spool by the number on its tape,
 * and see what is still to add -- a skipped number, or a material printed
 * with no open spool on record.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeCtx } from '../lib/fixtures'
import type { MaterialRow, MaterialRunAt, SpoolRow } from '../lib/data.types'

let spools: SpoolRow[] = []
let runs: MaterialRunAt[] = []
const openSpool = vi.fn(async () => 'new')
const setSpoolEmptied = vi.fn(async () => {})

vi.mock('../lib/data', async () => {
  const types = await import('../lib/data.types')
  return {
    ...types,
    listSpools: vi.fn(async () => spools),
    listMaterialRuns: vi.fn(async () => runs),
    openSpool,
    setSpoolEmptied,
    updateSpool: vi.fn(),
    getSpoolPhoto: vi.fn(async () => null),
  }
})

const materials = [
  { id: 'pla', name: 'PLA Galaxy Black', swatch: '#111', archived: false },
  { id: 'wood', name: 'Wood PLA Cherry', swatch: '#a52', archived: false },
] as unknown as MaterialRow[]

const spool = (number: number, materialId = 'pla'): SpoolRow => ({
  id: `s${number}`, number, materialId, materialName: materialId === 'pla' ? 'PLA Galaxy Black' : 'Wood PLA Cherry',
  swatch: '#111', openedOn: '2026-12-10', emptiedOn: null, note: null, hasPhoto: false, createdAt: '2026-12-10T08:00:00',
})

async function renderLog() {
  const { default: SpoolLog } = await import('./SpoolLog')
  render(<SpoolLog ctx={makeCtx()} materials={materials} />)
  await waitFor(() => expect(screen.getByTestId('spool-log')).toBeTruthy())
}

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  spools = []
  runs = []
})

describe('Opened spools', () => {
  it('starts at #1 and logs a spool by its tape number', async () => {
    await renderLog()
    fireEvent.click(screen.getByRole('button', { name: 'Open a spool (#1)' }))
    expect((screen.getByLabelText('Number on the tape') as HTMLInputElement).value).toBe('1')
    fireEvent.change(screen.getByLabelText('Material and color'), { target: { value: 'wood' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log this spool' }))
    await waitFor(() => expect(openSpool).toHaveBeenCalled())
    expect(openSpool).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ number: 1, materialId: 'wood', note: null }))
  })

  it('names a skipped number and a material printed with no open spool', async () => {
    spools = [spool(3), spool(1)]
    runs = [{ materialId: 'wood', at: '2026-12-11T10:00:00' }]
    await renderLog()
    const flags = await screen.findByTestId('spool-flags')
    expect(flags.textContent).toMatch(/Spool #2 is missing/)
    expect(flags.textContent).toMatch(/Wood PLA Cherry printed .* \(1 print\) with no open spool logged/)
    expect(screen.getByRole('button', { name: 'Open a spool (#4)' })).toBeTruthy()
  })

  it('marks a spool empty', async () => {
    spools = [spool(1)]
    await renderLog()
    fireEvent.click(await screen.findByRole('button', { name: 'Empty' }))
    await waitFor(() => expect(setSpoolEmptied).toHaveBeenCalledWith(expect.any(String), 's1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)))
  })
})

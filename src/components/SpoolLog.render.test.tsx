// @vitest-environment jsdom
/**
 * The spool log inside Materials (CG, 10 Dec 2026): "I opened a spool" under
 * + add stock, and "Spools still to add" above the table.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SpoolRow } from '../lib/data.types'
import { spoolFlags } from '../lib/spools'

const openSpool = vi.fn(async () => 'new')
const recordMaterialPurchase = vi.fn()

vi.mock('../lib/data', async () => {
  const types = await import('../lib/data.types')
  return {
    ...types,
    openSpool,
    recordMaterialPurchase,
    recordStockCount: vi.fn(),
    listSpools: vi.fn(async () => []),
    listMaterialRuns: vi.fn(async () => []),
    updateSpool: vi.fn(),
    setSpoolEmptied: vi.fn(),
    getSpoolPhoto: vi.fn(async () => null),
  }
})

const material = { id: 'wood', name: 'Wood PLA Cherry', unit: 'g' as const, onHand: 800 }

const spool = (number: number, materialId = 'pla'): SpoolRow => ({
  id: `s${number}`, number, materialId, materialName: 'PLA', swatch: '#111',
  openedOn: '2026-12-10', emptiedOn: null, note: null, hasPhoto: false, createdAt: '2026-12-10T08:00:00',
})

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('spools inside Materials', () => {
  it('+ add stock logs an opened spool by its tape number, without touching on hand', async () => {
    const { default: AddStock } = await import('./AddStock')
    const onDone = vi.fn()
    render(<AddStock shopId="shop" actorId="me" material={material} spoolNext={4} initialMode="opened" onDone={onDone} />)
    expect((screen.getByLabelText('Number on the tape') as HTMLInputElement).value).toBe('4')
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'on Hatsa T2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log this spool' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(openSpool).toHaveBeenCalledWith('shop', expect.objectContaining({ number: 4, materialId: 'wood', note: 'on Hatsa T2' }))
    expect(recordMaterialPurchase).not.toHaveBeenCalled()
  })

  it('does not offer "I opened a spool" where no spool number is given', async () => {
    const { default: AddStock } = await import('./AddStock')
    render(<AddStock shopId="shop" actorId="me" material={material} onDone={vi.fn()} />)
    expect(screen.queryByRole('option', { name: 'I opened a spool' })).toBeNull()
  })

  it('names a skipped number and a material printed with no open spool', async () => {
    const { SpoolFlagsNote } = await import('./SpoolLog')
    const onLog = vi.fn()
    const flags = spoolFlags([spool(3), spool(1)], [{ materialId: 'wood', at: '2026-12-11T10:00:00' }])
    render(<SpoolFlagsNote flags={flags} nameOf={() => 'Wood PLA Cherry'} locale="en-US" onLog={onLog} />)
    const note = screen.getByTestId('spool-flags')
    expect(note.textContent).toMatch(/Spool #2 is missing/)
    expect(note.textContent).toMatch(/Wood PLA Cherry printed .* \(1 print\) with no open spool logged/)
    fireEvent.click(screen.getByRole('button', { name: 'Log a spool of it' }))
    expect(onLog).toHaveBeenCalledWith('wood')
  })
})

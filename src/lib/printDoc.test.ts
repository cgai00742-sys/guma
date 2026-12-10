import { afterEach, describe, expect, it, vi } from 'vitest'
import { printDoc } from './printDoc'

describe('Save as PDF (CG, 9 Dec: the button did nothing)', () => {
  const real = globalThis.window
  afterEach(() => {
    ;(globalThis as { window?: unknown }).window = real
  })

  it('opens the print dialog, and says so when the app refuses it rather than doing nothing', async () => {
    const print = vi.fn()
    ;(globalThis as { window?: unknown }).window = { print }
    const said: string[] = []
    await printDoc((m) => said.push(m))
    expect(print).toHaveBeenCalledOnce()
    expect(said).toEqual([])

    ;(globalThis as { window?: unknown }).window = { print: () => Promise.reject('webview.print not allowed') }
    await printDoc((m) => said.push(m))
    expect(said).toEqual(['Could not open the print dialog: webview.print not allowed'])
  })
})

describe('Save as PDF in the desktop app (CG, 10 Dec: it opened the print dialog on the Epson)', () => {
  const real = globalThis.window
  afterEach(() => {
    ;(globalThis as { window?: unknown }).window = real
  })

  it('writes the file through the app, says where, and says why when it cannot', async () => {
    const { savePdf, savesDirectly } = await import('./printDoc')
    const invoke = vi.fn(async () => '/Users/x/Downloads/GUMA-2026-0012 Quote v5.pdf')
    const print = vi.fn()
    ;(globalThis as { window?: unknown }).window = { print, __TAURI_INTERNALS__: { invoke } }
    expect(savesDirectly()).toBe(true)
    const said: [string, boolean][] = []
    await savePdf('GUMA-2026-0012 Quote v5', (m, ok) => said.push([m, ok]))
    expect(invoke).toHaveBeenCalledWith('save_pdf', { name: 'GUMA-2026-0012 Quote v5' })
    expect(print).not.toHaveBeenCalled()
    expect(said).toEqual([['Saved to Downloads as “GUMA-2026-0012 Quote v5.pdf” — opening it now.', true]])

    ;(globalThis as { window?: unknown }).window = { print, __TAURI_INTERNALS__: { invoke: () => Promise.reject('The window is not ready to print.') } }
    said.length = 0
    await savePdf('Q', (m, ok) => said.push([m, ok]))
    expect(said[0][1]).toBe(false)
    expect(said[0][0]).toContain('The window is not ready to print.')

    // A browser: the print dialog, where Save as PDF lives.
    ;(globalThis as { window?: unknown }).window = { print }
    expect(savesDirectly()).toBe(false)
    await savePdf('Q', () => {})
    expect(print).toHaveBeenCalledOnce()
  })
})

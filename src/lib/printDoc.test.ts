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

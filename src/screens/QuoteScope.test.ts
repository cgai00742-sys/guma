import { describe, expect, it } from 'vitest'
import { clientScope } from './QuoteDoc'

describe('Scope on a client quote (CG, 9 Dec, 32" Anson)', () => {
  it('never prints the status line a project started from Prints to check used to carry', () => {
    expect(clientScope('Started from Prints to check — printed before it was quoted. Quote it to move it on.')).toBeNull()
    expect(clientScope('')).toBeNull()
    expect(clientScope(null)).toBeNull()
    expect(clientScope('  Design and print of a 32-inch Anson model.  ')).toBe('Design and print of a 32-inch Anson model.')
  })
})

import { describe, expect, it } from 'vitest'
import { guessSellAs, sellAsChoices, setsFor } from './madeItems'

const island = (runId: string, label: string) => ({ runId, label })
const print = (run: string) => [island(run, 'Maui'), island(run, 'Kauai'), island(run, 'Oahu')]

describe('selling picked pieces as sets (Chach, 22 Dec 2026)', () => {
  it('guesses sets only for work called a set, with no piece twice in a print', () => {
    expect(guessSellAs('Hawai’i Set 1:740k', print('a'))).toBe('set')
    expect(guessSellAs('Hawai’i Set 1:740k', [...print('a'), ...print('b')])).toBe('set-per-print')
    expect(guessSellAs('Maui hang + magnet', print('a'))).toBe('pieces')
    expect(guessSellAs('Setup test', print('a'))).toBe('pieces')
    expect(guessSellAs('Keychain set', [island('a', 'Hex'), island('a', 'Hex')])).toBe('pieces')
    expect(guessSellAs('Hawai’i Set', [island('a', 'Maui')])).toBe('pieces')
  })

  it('groups them, and offers one per print only when there are several prints', () => {
    const two = [...print('a'), ...print('b')]
    expect(setsFor('pieces', two)).toEqual([])
    expect(setsFor('set', two)).toEqual([two])
    expect(setsFor('set-per-print', two)).toEqual([print('a'), print('b')])
    expect(sellAsChoices(print('a')).map((c) => c.as)).toEqual(['pieces', 'set'])
    expect(sellAsChoices(two).map((c) => c.says)).toEqual(['6 separate pieces', '1 set', '2 sets, one per print'])
  })
})

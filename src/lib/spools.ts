/**
 * The spool log's checks (0052_spools.sql). CG, 10 Dec 2026: "End of the
 * day I need to understand what has been added into our program and what
 * still needs to be added."
 *
 * Two things can be known without anyone counting anything:
 *
 *   - A SKIPPED NUMBER. Numbers are handed out in order (the next one is
 *     offered when a spool is logged), so 12 and 14 on record with no 13 is
 *     a spool that was taped and never logged.
 *   - PRINTED WITH NO OPEN SPOOL. A print recorded against a material on a
 *     day no spool of it was open on record means a spool is on the
 *     printer that Guma has never heard of. Only prints since the first
 *     spool was logged count, or every print from before the log would
 *     be flagged.
 */
import type { MaterialRunAt, SpoolInput, SpoolRow } from './data.types'
import { parseStored, toISODate } from './dates'

/** The number to write on the next spool's tape. */
export function nextSpoolNumber(spools: Pick<SpoolRow, 'number'>[]): number {
  return spools.reduce((m, s) => Math.max(m, s.number), 0) + 1
}

/** Numbers below the highest one logged that have no spool. */
export function skippedNumbers(spools: Pick<SpoolRow, 'number'>[]): number[] {
  const have = new Set(spools.map((s) => s.number))
  const top = nextSpoolNumber(spools) - 1
  const out: number[] = []
  for (let n = 1; n < top; n++) if (!have.has(n)) out.push(n)
  return out
}

/** Was a spool of this material open on this local day? */
function openOn(spools: SpoolRow[], materialId: string, day: string): boolean {
  return spools.some(
    (s) => s.materialId === materialId && s.openedOn <= day && (s.emptiedOn === null || s.emptiedOn >= day),
  )
}

export interface UnloggedMaterial {
  materialId: string
  prints: number
  /** Local days, oldest first. */
  days: string[]
}

/** Materials printed on a day no spool of them was open on record. */
export function printedWithoutSpool(spools: SpoolRow[], runs: MaterialRunAt[]): UnloggedMaterial[] {
  if (spools.length === 0) return []
  const since = spools.reduce((m, s) => (s.createdAt < m ? s.createdAt : m), spools[0].createdAt)
  const sinceMs = parseStored(since).getTime()
  const by = new Map<string, UnloggedMaterial>()
  for (const r of runs) {
    const at = parseStored(r.at)
    if (Number.isNaN(at.getTime()) || at.getTime() < sinceMs) continue
    const day = toISODate(at)
    if (openOn(spools, r.materialId, day)) continue
    const u = by.get(r.materialId) ?? { materialId: r.materialId, prints: 0, days: [] }
    u.prints += 1
    if (!u.days.includes(day)) u.days.push(day)
    by.set(r.materialId, u)
  }
  return [...by.values()].map((u) => ({ ...u, days: u.days.sort() }))
}

export interface SpoolFlags {
  skipped: number[]
  unlogged: UnloggedMaterial[]
  count: number
}

export function spoolFlags(spools: SpoolRow[], runs: MaterialRunAt[]): SpoolFlags {
  const skipped = skippedNumbers(spools)
  const unlogged = printedWithoutSpool(spools, runs)
  return { skipped, unlogged, count: skipped.length + unlogged.length }
}

/** "13", "13 and 15", "13, 15 and 16". */
export function listNumbers(ns: number[]): string {
  const s = ns.map((n) => `#${n}`)
  return s.length <= 1 ? (s[0] ?? '') : `${s.slice(0, -1).join(', ')} and ${s[s.length - 1]}`
}

/** What a spool needs before it is kept. Shared by both backends. */
export function validateSpool(input: SpoolInput): void {
  if (!Number.isInteger(input.number) || input.number <= 0) throw new Error('A spool needs a whole number greater than zero — the one written on its tape.')
  if (!input.materialId) throw new Error('Pick the material on the spool.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.openedOn)) throw new Error('Give the date the spool was opened.')
}

/** The database's "already taken" error, said the way a person would. */
export function spoolSaveError(e: unknown, n: number): Error {
  const msg = e instanceof Error ? e.message : String(e)
  if (/unique|duplicate/i.test(msg)) return new Error(`Spool #${n} is already logged. Check the tape, or edit #${n} if it was logged wrong.`)
  return e instanceof Error ? e : new Error(msg)
}

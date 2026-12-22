/**
 * What a print made, object by object, and what each piece cost (CG, 21 Oct
 * 2026). Pure, so the arithmetic is tested once and both backends and the
 * screen agree.
 *
 * A print run is a batch that produces units -- the pattern maker inventory
 * tools use (Katana, Craftybase). Each unit carries its share of the run's
 * cost, by grams: the file's grams for an object that came off, what it
 * weighed for one that failed. The shares add up to the run, so nothing is
 * counted twice and nothing goes missing: a failed object's share is lost to
 * failures, a good one's goes with it to the shelf or into an assembly.
 */
import type { MaterialRef, PrinterRef } from './pricing'
import type { MadeItemInput, PartRow, PrintRunInput, ShopContext, SliceImportRow, MadeItemRow } from './data.types'

/** What one recorded print cost -- the same arithmetic as job_actuals
 *  (0033): material at the spool's cost, electricity when the machine has a
 *  wattage and the shop a $/kWh (else the machine rate), and wear. */
export function runCost(
  run: { hours: number | null; unitsUsed: number | null; materialId: string | null; printerId: string | null },
  materials: MaterialRef[],
  printers: PrinterRef[],
  kwhRate: number | null,
): number {
  const h = Math.max(0, Number(run.hours) || 0)
  const g = Math.max(0, Number(run.unitsUsed) || 0)
  const m = materials.find((x) => x.id === run.materialId)
  const p = printers.find((x) => x.id === run.printerId)
  const material = m ? g * m.costPerUnit : 0
  const machine = !p ? 0 : p.watts && p.watts > 0 && kwhRate && kwhRate > 0 ? h * (p.watts / 1000) * kwhRate : h * p.ratePerHour
  const wear = p ? h * p.wearPerHour : 0
  return round6(material + machine + wear)
}

export interface PlateObject {
  /** The slice_sections row, or null for an object with no file. */
  sectionId: string | null
  label: string
  /** One copy's grams, from the file. Null when the file did not say. */
  grams: number | null
}

/** Every copy of every object on a plate, one line each. */
export function plateObjects(
  sections: { id: string; label: string; qty: number; estGrams: number | null }[],
  plateGrams: number | null,
): PlateObject[] {
  const out: PlateObject[] = []
  const copies = sections.reduce((a, s) => a + Math.max(1, s.qty || 1), 0)
  for (const s of sections) {
    const q = Math.max(1, s.qty || 1)
    const each = s.estGrams != null ? s.estGrams / q : plateGrams != null && copies ? plateGrams / copies : null
    for (let i = 0; i < q; i++) out.push({ sectionId: s.id, label: s.label, grams: each })
  }
  return out
}

export interface ObjectResult extends PlateObject {
  failed: boolean
  /** What a failed object weighed. Null: not weighed -- the file's share. */
  weighed: number | null
}

/** Each object's share of the run's cost, in the order given. */
export function splitCost(objects: ObjectResult[], total: number): { grams: number | null; unitCost: number }[] {
  const basis = objects.map((o) => (o.failed && o.weighed != null ? Math.max(0, o.weighed) : (o.grams ?? 0)))
  const sum = basis.reduce((a, b) => a + b, 0)
  return objects.map((o, i) => ({
    grams: o.failed && o.weighed != null ? o.weighed : o.grams,
    unitCost: round6(objects.length === 0 ? 0 : sum > 0 ? (total * basis[i]) / sum : total / objects.length),
  }))
}

/** What a print with these results takes off the spool: what came off at the
 *  file's grams, what failed at what it weighed. Purge is in the file's
 *  per-object grams already (lib/sliceImport.ts scales sections to the
 *  plate's total). */
export function gramsUsed(objects: ObjectResult[]): number {
  return Math.round(
    objects.reduce((a, o) => a + (o.failed && o.weighed != null ? Math.max(0, o.weighed) : (o.grams ?? 0)), 0) * 10,
  ) / 10
}

export interface Need {
  label: string
  qty: number
}

/** What an assembly has against what it needs, line by line, matched by
 *  name (ignoring case and spacing). Extras -- in it, not on the list -- are
 *  reported so nothing in it goes uncounted. */
export function assemblyStatus(needs: Need[], items: { label: string }[]) {
  // "M-RS850-Keel-Section.stl (Instance 2)" is a Keel Section: the slicer's
  // instance number and file extension say which copy, not which piece
  // (CG, 24 Nov: two keel sections into one RS850 assembly).
  const key = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/\s*\((instance\s*)?\d+\)$/, '')
      .replace(/\.(stl|3mf|obj|step|stp)$/, '')
      .replace(/\s+/g, ' ')
  const have = new Map<string, number>()
  for (const it of items) have.set(key(it.label), (have.get(key(it.label)) ?? 0) + 1)
  const lines = needs.map((n) => {
    const got = Math.min(n.qty, have.get(key(n.label)) ?? 0)
    have.set(key(n.label), (have.get(key(n.label)) ?? 0) - got)
    return { label: n.label, qty: n.qty, have: got, missing: Math.max(0, n.qty - got) }
  })
  const extras = [...have.entries()].filter(([, n]) => n > 0).map(([k, n]) => ({ label: items.find((i) => key(i.label) === k)!.label, n }))
  const missing = lines.reduce((a, l) => a + l.missing, 0)
  return { lines, extras, missing, complete: needs.length > 0 && missing === 0 }
}

export function parseNeeds(text: string | null | undefined): Need[] {
  try {
    const v = JSON.parse(text || '[]') as unknown
    if (!Array.isArray(v)) return []
    return v
      .filter((x): x is Need => !!x && typeof x.label === 'string' && Number(x.qty) > 0)
      .map((x) => ({ label: x.label.trim(), qty: Math.floor(Number(x.qty)) }))
      .filter((x) => x.label)
  } catch {
    return []
  }
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6

/** The objects of a plate on a project, named as their parts are. Moved
 *  here from the project screen so the Prusa Connect sync records a print
 *  exactly as the screen does. */
export function objectsOf(slice: SliceImportRow, parts: PartRow[]): PlateObject[] {
  return plateObjects(
    slice.sections.map((sec) => ({
      id: sec.id,
      label: parts.find((p) => p.id === sec.partId)?.label ?? sec.label,
      qty: sec.qty,
      estGrams: sec.estGrams,
    })),
    slice.estGrams,
  )
}

/**
 * What one recorded print made, ready to write: every object with its share
 * of the print's cost. A whole plate that failed fails every object, each at
 * its share of what came off the spool.
 */
export function madeFromPrint(
  ctx: Pick<ShopContext, 'materials' | 'printers' | 'shop'>,
  run: PrintRunInput,
  objects: PlateObject[],
  results: ObjectResult[] | null,
): MadeItemInput[] {
  if (!objects.length) return []
  const total = runCost(run, ctx.materials, ctx.printers, ctx.shop.electricity_rate_kwh == null ? null : Number(ctx.shop.electricity_rate_kwh))
  let rs: ObjectResult[]
  // A stopped print can still have some objects come off fine (CG, 24 Nov:
  // the Print Inbox asks object by object); when it says so, use that.
  const told = results && results.length === objects.length ? results : null
  if (run.outcome === 'success') rs = told ?? objects.map((o) => ({ ...o, failed: false, weighed: null }))
  else if (told && told.some((r) => !r.failed)) rs = told
  else {
    const g = objects.reduce((a, o) => a + (o.grams ?? 0), 0)
    rs = objects.map((o) => ({ ...o, failed: true, weighed: g > 0 && o.grams != null ? (Number(run.unitsUsed) || 0) * (o.grams / g) : null }))
  }
  const split = splitCost(rs, total)
  return rs.map((r, i) => ({
    sectionId: r.sectionId,
    label: r.label,
    grams: split[i].grams == null ? null : Math.round(split[i].grams! * 10) / 10,
    unitCost: split[i].unitCost,
    failed: r.failed,
    note: r.failed ? run.failureReason ?? null : null,
  }))
}


/** How picked pieces go on the Shelf: each its own unit, all of them one
 *  set, or the pieces of each print a set of their own. */
export type SellAs = 'pieces' | 'set' | 'set-per-print'

type Picked = Pick<MadeItemRow, 'runId' | 'label'>

function byRun<T extends Picked>(items: T[]): T[][] {
  const by = new Map<string, T[]>()
  for (const i of items) by.set(i.runId ?? '', [...(by.get(i.runId ?? '') ?? []), i])
  return [...by.values()]
}

/** The sets the picked pieces make; none when they sell one by one. */
export function setsFor<T extends Picked>(as: SellAs, items: T[]): T[][] {
  if (as === 'pieces' || items.length < 2) return []
  return as === 'set' ? [items] : byRun(items)
}

export function sellAsChoices(items: Picked[]): { as: SellAs; says: string }[] {
  const prints = byRun(items).length
  return [
    { as: 'pieces', says: `${items.length} separate pieces` },
    { as: 'set', says: '1 set' },
    ...(prints > 1 ? [{ as: 'set-per-print' as const, says: `${prints} sets, one per print` }] : []),
  ]
}

/** Guma's guess: sets, when the project is called one and no print made two
 *  of the same piece. Any other work sells piece by piece. */
export function guessSellAs(title: string, items: Picked[]): SellAs {
  const prints = byRun(items)
  const whole = prints.every((p) => p.length > 1 && new Set(p.map((i) => i.label)).size === p.length)
  if (!/\bsets?\b/i.test(title) || !whole) return 'pieces'
  return prints.length > 1 ? 'set-per-print' : 'set'
}

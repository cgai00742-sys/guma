/**
 * Families and colors on the Shelf (CG, 19 Dec 2026).
 *
 * Series › family (Maui) › product (one size or version) › batches, each in
 * one color from the shop's shared list. Everything here is pure: the screens
 * and both backends lean on it, and the tests read it directly.
 */
import type { BatchRow, MadeStatus, MakingItem, ShopColor } from './data.types'

/**
 * Etsy's own color names, the values its "Primary color" property and its
 * color filter in search take. A shop color is filed under one of them, so
 * "Lagoon teal" still turns up when a buyer filters on Blue.
 */
export const ETSY_COLORS = [
  'Beige', 'Black', 'Blue', 'Bronze', 'Brown', 'Clear', 'Copper', 'Gold', 'Gray', 'Green',
  'Orange', 'Pink', 'Purple', 'Rainbow', 'Red', 'Rose gold', 'Silver', 'White', 'Yellow',
] as const

/** A swatch for each Etsy color, used when a new color is named after one. */
const SWATCH: Record<string, string> = {
  beige: '#d8c3a5', black: '#1b1b1b', blue: '#2f7fd6', bronze: '#9c6b30', brown: '#7a4b2a',
  clear: '#e8f1f5', copper: '#b87333', gold: '#d4af37', gray: '#8a8f98', green: '#3fa66a',
  orange: '#f28c28', pink: '#f29ab8', purple: '#7d5ba6', rainbow: '#c86dd7', red: '#d64545',
  'rose gold': '#d9a09a', silver: '#c0c4c8', white: '#f5f5f2', yellow: '#f2d03b',
}

/**
 * What a new color most likely is, from its name: "Ocean blue" is Etsy's
 * Blue with the Blue swatch. The Etsy color that ends last in the name wins, so
 * "Blue green" files under Green; nothing found leaves both empty.
 */
export function colorGuess(name: string): { hex: string | null; etsyColor: string | null } {
  const words = name.toLowerCase().replace(/grey/g, 'gray').replace(/[^a-z ]+/g, ' ')
  let best: { at: number; key: string } | null = null
  for (const key of Object.keys(SWATCH)) {
    const i = ` ${words} `.lastIndexOf(` ${key} `)
    // Where the word ENDS decides, so "Rose gold" is Rose gold, not Gold.
    const at = i < 0 ? -1 : i + key.length
    if (at >= 0 && (!best || at > best.at || (at === best.at && key.length > best.key.length))) best = { at, key }
  }
  if (!best) return { hex: null, etsyColor: null }
  const etsy = ETSY_COLORS.find((c) => c.toLowerCase() === best!.key) ?? null
  return { hex: SWATCH[best.key], etsyColor: etsy }
}

/** A color name as stored: trimmed, single-spaced, at most 40 characters. */
export function cleanColorName(name: string | null | undefined): string | null {
  const t = (name ?? '').replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, 40) : null
}

/** '#2F7FD6' or '2f7fd6' as '#2f7fd6'; anything else is no swatch. */
export function cleanHex(hex: string | null | undefined): string | null {
  const t = (hex ?? '').trim().toLowerCase().replace(/^#?/, '#')
  return /^#[0-9a-f]{6}$/.test(t) ? t : null
}

/** One of Etsy's names, matched loosely, or null. */
export function cleanEtsyColor(c: string | null | undefined): string | null {
  const t = (c ?? '').trim().toLowerCase().replace('grey', 'gray')
  return ETSY_COLORS.find((x) => x.toLowerCase() === t) ?? null
}

/**
 * A scale written the one way: "1:465k". Takes what the slicer files and
 * people actually write -- "1-465k", "1:465K", "1:465,000", "1:465000".
 * Anything that is not a 1:N ratio is kept as typed (trimmed).
 */
export function cleanScale(scale: string | null | undefined): string | null {
  const t = (scale ?? '').trim()
  if (!t) return null
  const m = /^1\s*[:\-/]\s*([\d.,]+)\s*([kKmM]?)$/.exec(t)
  if (!m) return t.slice(0, 30)
  let n = Number(m[1].replace(/,/g, ''))
  if (!Number.isFinite(n) || n <= 0) return t.slice(0, 30)
  if (m[2]) n *= m[2].toLowerCase() === 'k' ? 1e3 : 1e6
  if (n >= 1e6 && n % 1e5 === 0) return `1:${trimNum(n / 1e6)}M`
  if (n >= 1e3 && n % 100 === 0) return `1:${trimNum(n / 1e3)}k`
  return `1:${trimNum(n)}`
}

const SCALE = /(?<![\d.])1\s*(?::\s*[\d.,]*\d\s*[km]?|-\s*\d[\d.]*\s*[km])(?![a-z0-9])/i

/** The scale written inside a name: "Maui PIECE 1-740k" -> "1:740k". A dash
 *  needs its k or M, so "Plate 1-2" is not a scale. */
export function scaleIn(text: string): string | null {
  const m = SCALE.exec(text)
  return m ? cleanScale(m[0]) : null
}

/** The same name with its scale changed, or taken out ("") . */
export function withScale(text: string, scale: string): string {
  return text.replace(SCALE, scale)
}

/** Two names that each give a scale, and not the same one. */
export function scalesClash(a: string | null, b: string | null): boolean {
  return !!a && !!b && a !== b
}

/** How many pieces make one: a whole number above 1, or null for one each. */
export function cleanSetOf(n: number | null | undefined): number | null {
  const v = Math.floor(Number(n ?? 1))
  return Number.isFinite(v) && v > 1 ? v : null
}

/** A piece as either database hands it over, for the In-house page. A piece
 *  in a finished set that was kept is kept; in one on the Shelf it is done,
 *  because the set's own batch counts it. */
export function makingItem(r: {
  id: string
  job_id: string
  run_id: string | null
  label: string
  unit_cost: number
  status: MadeStatus
  asm_status: 'open' | 'done' | null
  asm_batch: string | null
  product_id: string | null
  color_id: string | null
  printed_on: string | null
}): MakingItem {
  return {
    id: r.id,
    jobId: r.job_id,
    runId: r.run_id,
    label: r.label,
    unitCost: Number(r.unit_cost),
    status: r.status !== 'assembled' ? r.status : r.asm_status !== 'done' ? 'set' : r.asm_batch ? 'done' : 'kept',
    productId: r.product_id,
    colorId: r.color_id,
    printedOn: r.printed_on ? String(r.printed_on).slice(0, 10) : null,
  }
}

function trimNum(n: number): string {
  return String(Math.round(n * 10) / 10)
}

/** The bigger the N in 1:N, the smaller the piece; non-ratios sort last. */
export function scaleOrder(scale: string | null | undefined): number {
  const c = cleanScale(scale)
  const m = c ? /^1:([\d.]+)([kM]?)$/.exec(c) : null
  if (!m) return Number.POSITIVE_INFINITY
  return Number(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'M' ? 1e6 : 1)
}

/**
 * The standard Shelf name (CG, 19 Dec 2026, "standardize the naming of the
 * items on the shelf based on the scale"): Island – Format · Scale, the same
 * order the slicer files use (Maui_HANG-MAGNET_2MM_1-465k).
 */
export function standardName(family: string, format: string, scale?: string | null): string {
  const f = family.trim()
  const what = format.trim()
  const s = cleanScale(scale)
  return [f && what ? `${f} – ${what}` : f || what, s].filter(Boolean).join(' · ')
}

/**
 * The name to show inside its family: "Maui – Hang + magnet · 1:465k" reads
 * "Hang + magnet · 1:465k" under Maui. A name that does not start with the
 * family's is shown whole -- guessing at the rest would mangle it.
 */
export function shortName(name: string, family: string | null | undefined): string {
  if (!family) return name
  const f = family.trim().toLowerCase()
  const n = name.trim()
  if (!f || !n.toLowerCase().startsWith(f)) return n
  // Only strip a whole family name followed by a separator, so "Maui Nui – …"
  // inside the Maui family keeps its own name instead of showing "Nui – …".
  const m = n.slice(f.length).match(/^\s*[–—\-:,·]\s*(.+)$/)
  return m ? m[1].trim() : n
}

/** Pieces left per color across a product's batches, in list order, none-yet last. */
export interface ColorStock {
  colorId: string | null
  made: number
  left: number
  reserved: number
}

export function colorStock(batches: Pick<BatchRow, 'color_id' | 'units_made' | 'units_left' | 'units_reserved'>[], colors: Pick<ShopColor, 'id'>[]): ColorStock[] {
  const by = new Map<string | null, ColorStock>()
  for (const b of batches) {
    const k = b.color_id ?? null
    const c = by.get(k) ?? { colorId: k, made: 0, left: 0, reserved: 0 }
    c.made += Number(b.units_made) || 0
    c.left += Number(b.units_left) || 0
    c.reserved += Number(b.units_reserved ?? 0) || 0
    by.set(k, c)
  }
  const rank = new Map(colors.map((c, i) => [c.id, i]))
  return [...by.values()].sort((a, b) => {
    const r = (id: string | null) => (id === null ? 2e9 : rank.get(id) ?? 1e9)
    return r(a.colorId) - r(b.colorId)
  })
}

/**
 * The family a project's pieces most likely belong to, from its title and
 * series: "Maui BathyTopo" in BathyTopo is Maui. The series' name is taken
 * off wherever it sits in the title; what is left, if anything, is the family.
 */
export function familyNameFrom(jobTitle: string, seriesName: string | null): string {
  let t = jobTitle.trim()
  if (seriesName) {
    const s = seriesName.trim()
    if (s) t = t.replace(new RegExp(`\\s*\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b\\s*`, 'i'), ' ').trim()
  }
  t = t.replace(/^[\s–—\-:,·]+|[\s–—\-:,·]+$/g, '').trim()
  return t || jobTitle.trim()
}

export interface FamilySuggestion {
  /** The family's name, and its id when one by that name already exists. */
  name: string
  familyId: string | null
  seriesId: string | null
  /** The project the products were made in. */
  jobId: string
  jobTitle: string
  productIds: string[]
}

/**
 * Products not in a family yet, grouped by the project they were made in
 * (their design project). One suggestion per project; a family that already
 * has the same name is reused rather than duplicated.
 */
export function suggestFamilies(
  products: { id: string; family_id?: string | null; design_job_id: string | null; archived: number }[],
  jobs: { jobId: string; title: string; seriesId: string | null }[],
  series: { id: string; name: string }[],
  families: { id: string; name: string; series_id: string | null; archived: number }[],
): FamilySuggestion[] {
  const out = new Map<string, FamilySuggestion>()
  for (const p of products) {
    if (p.archived || p.family_id || !p.design_job_id) continue
    const job = jobs.find((j) => j.jobId === p.design_job_id)
    if (!job) continue
    const sName = series.find((s) => s.id === job.seriesId)?.name ?? null
    const name = familyNameFrom(job.title, sName)
    const existing = families.find((f) => !f.archived && f.name.trim().toLowerCase() === name.toLowerCase())
    const key = existing?.id ?? `job:${job.jobId}`
    const s = out.get(key) ?? {
      name: existing?.name ?? name,
      familyId: existing?.id ?? null,
      seriesId: existing?.series_id ?? job.seriesId,
      jobId: job.jobId,
      jobTitle: job.title,
      productIds: [],
    }
    s.productIds.push(p.id)
    out.set(key, s)
  }
  return [...out.values()].sort((a, b) => b.productIds.length - a.productIds.length || a.name.localeCompare(b.name))
}

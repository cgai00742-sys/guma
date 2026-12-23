/**
 * In-house work, laid out like the Shelf (Chach, 23 Dec 2026: "the projects
 * section needs to be organized like the shelf where we have families like
 * all the pieces printed for the island of Maui, then we have different
 * sizes, colors, layouts ... grouped together based on if it was a duplicate
 * print of the same size or color or layout").
 *
 * Series › family (Maui) › line (one size and layout: a product) › colors. In-house
 * shows what was made and still needs a place; the Shelf shows what is for
 * sale. Both read the same families and lines, so they cannot disagree.
 *
 * A family has no stages. Where it stands is worked out from its pieces.
 * One-off builds stay projects, with their stages and checklist.
 */
import type * as Local from './data.local'
import type { JobListRow, MakingData, MakingItem, ProductFamily, ProductRow, ShopColor } from './data.types'
import { familyNameFrom, scaleIn, scaleOrder, shortName, standardName, cleanScale, cleanSetOf } from './families'

/** Pieces of one line in one color, wherever they are. Counted in what the
 *  line sells as: a set of 8 pieces is 1. */
export interface MakingColor {
  colorId: string | null
  made: number
  left: number
}

export interface MakingLine {
  product: ProductRow
  /** Its name inside its family: "Hang + magnet · 1:465k". */
  name: string
  setOf: number
  /** Every piece of it, newest print first. */
  items: MakingItem[]
  made: number
  /** On the Shelf and not sold, given away or held. */
  left: number
  kept: number
  /** Pieces made and not placed yet: not on the Shelf, not kept. */
  waiting: MakingItem[]
  /** How many whole ones those pieces make. */
  waitingUnits: number
  keptItems: MakingItem[]
  /** Prints of it that failed or were stopped, and what they cost. */
  failedPrints: number
  failedCost: number
  colors: MakingColor[]
}

export interface MakingFamily {
  /** Null: the lines that are in no family. */
  family: ProductFamily | null
  lines: MakingLine[]
  made: number
  left: number
  waitingUnits: number
  failedPrints: number
  status: { text: string; tone: 'warn' | 'ok' | 'none' }
}

export interface MakingView {
  sections: { seriesId: string | null; seriesName: string | null; families: MakingFamily[] }[]
  /** Lines in no family. */
  loose: MakingFamily | null
  /** One-off builds: they keep their stages. */
  builds: JobListRow[]
  /** Projects not decided yet, and family projects with pieces in no line. */
  toSort: { job: JobListRow; pieces: PieceGroup[]; decided: boolean }[]
}

/** The same piece printed any number of times on one project. */
export interface PieceGroup {
  label: string
  items: MakingItem[]
  good: number
  failed: number
}

const setOf = (p: Pick<ProductRow, 'set_of'>) => cleanSetOf(p.set_of) ?? 1

/**
 * The whole sets some pieces make, and what is left over. With as many
 * different pieces as a set needs, each set takes one of each (eight
 * islands); with fewer, each set takes the same number of every one.
 * Pieces from different projects never make one set: a set is finished on
 * the project its pieces came from.
 */
export function wholeSets(items: MakingItem[], n: number): { sets: MakingItem[][]; rest: MakingItem[] } {
  if (n <= 1) return { sets: items.map((i) => [i]), rest: [] }
  const sets: MakingItem[][] = []
  const rest: MakingItem[] = []
  // One color to a set, too: a blue set and a green one are two things.
  for (const group of groupBy(items, (i) => `${i.jobId}|${i.colorId ?? ''}`).values()) {
    const byLabel = [...groupBy(group, (i) => i.label.trim().toLowerCase()).values()]
    for (;;) {
      const have = byLabel.filter((l) => l.length > 0).sort((a, b) => b.length - a.length)
      if (have.length === 0) break
      const kinds = byLabel.length
      const each = kinds >= n ? 1 : n / kinds
      const from = kinds >= n ? have.slice(0, n) : have
      if (!Number.isInteger(each) || from.length * each !== n || from.some((l) => l.length < each)) break
      sets.push(from.flatMap((l) => l.splice(0, each)))
    }
    rest.push(...byLabel.flat())
  }
  return { sets, rest }
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const r of rows) {
    const k = key(r)
    const l = out.get(k)
    if (l) l.push(r)
    else out.set(k, [r])
  }
  return out
}

function lineOf(product: ProductRow, family: ProductFamily | null, items: MakingItem[], colors: Pick<ShopColor, 'id'>[]): MakingLine {
  const n = setOf(product)
  const waiting = items.filter((i) => i.status === 'made' || i.status === 'set')
  const keptItems = items.filter((i) => i.status === 'kept')
  const failed = items.filter((i) => i.status === 'failed')
  const waitingSets = wholeSets(waiting.filter((i) => i.status === 'made'), n).sets
  // A kept set was finished as a set, so its pieces divide evenly.
  const keptUnits = (l: MakingItem[]) => Math.ceil(l.length / n)
  const by = new Map<string | null, MakingColor>()
  const add = (colorId: string | null, made: number, left: number) => {
    const c = by.get(colorId) ?? { colorId, made: 0, left: 0 }
    c.made += made
    c.left += left
    by.set(colorId, c)
  }
  for (const b of product.batches) add(b.color_id ?? null, Number(b.units_made) || 0, Number(b.units_left) || 0)
  for (const s of waitingSets) add(s[0].colorId, 1, 0)
  for (const [, l] of groupBy(keptItems, (i) => i.colorId ?? '')) add(l[0].colorId, keptUnits(l), 0)
  const rank = new Map(colors.map((c, i) => [c.id, i]))
  const at = (id: string | null) => (id === null ? 2e9 : (rank.get(id) ?? 1e9))
  const list = [...by.values()].filter((c) => c.made > 0).sort((a, b) => at(a.colorId) - at(b.colorId))
  return {
    product,
    name: shortName(product.name, family?.name),
    setOf: n,
    items,
    made: list.reduce((t, c) => t + c.made, 0),
    left: list.reduce((t, c) => t + c.left, 0),
    kept: [...groupBy(keptItems, (i) => i.colorId ?? '').values()].reduce((t, l) => t + keptUnits(l), 0),
    waiting,
    waitingUnits: waitingSets.length,
    keptItems,
    failedPrints: new Set(failed.map((i) => i.runId ?? i.id)).size,
    failedCost: failed.reduce((t, i) => t + i.unitCost, 0),
    colors: list,
  }
}

function familyOf(family: ProductFamily | null, lines: MakingLine[], lost: Set<string>): MakingFamily {
  const sorted = [...lines].sort((a, b) => scaleOrder(a.product.scale) - scaleOrder(b.product.scale) || a.name.localeCompare(b.name))
  const sum = (f: (l: MakingLine) => number) => lines.reduce((t, l) => t + f(l), 0)
  const made = sum((l) => l.made)
  const waitingUnits = sum((l) => l.waitingUnits)
  const loosePieces = sum((l) => l.waiting.length) > 0 && waitingUnits === 0
  const failedPrints = sum((l) => l.failedPrints) + lost.size
  const status: MakingFamily['status'] =
    waitingUnits > 0
      ? { text: `${waitingUnits} not placed yet`, tone: 'warn' }
      : loosePieces
        ? { text: 'Set not complete yet', tone: 'warn' }
        : made > 0
          ? { text: 'All placed', tone: 'ok' }
          : failedPrints > 0
            ? { text: 'No good one yet', tone: 'warn' }
            : { text: 'Nothing made yet', tone: 'none' }
  return { family, lines: sorted, made, left: sum((l) => l.left), waitingUnits, failedPrints, status }
}

/** The pieces of a project that are in no line, one row per piece name. */
export function pieceGroups(items: MakingItem[]): PieceGroup[] {
  return [...groupBy(items, (i) => i.label.trim().toLowerCase()).values()].map((l) => ({
    label: l[0].label.trim(),
    items: l,
    good: l.filter((i) => i.status !== 'failed').length,
    failed: l.filter((i) => i.status === 'failed').length,
  }))
}

export function buildMaking(input: {
  data: MakingData
  /** listShelf(shop, true): lines with nothing on the Shelf too. */
  products: ProductRow[]
  families: ProductFamily[]
  colors: Pick<ShopColor, 'id'>[]
  jobs: JobListRow[]
  series: { id: string; name: string }[]
}): MakingView {
  const families = input.families.filter((f) => !f.archived)
  const famIds = new Set(families.map((f) => f.id))
  const known = new Set(input.products.map((p) => p.id))
  const items = input.data.items.map((i) => (i.productId && known.has(i.productId) ? i : { ...i, productId: null }))
  const jobs = input.jobs.filter((j) => j.facts.kind === 'inhouse')
  const builds = jobs.filter((j) => j.facts.byFamily === false)
  const buildIds = new Set(builds.map((j) => j.jobId))
  const byProduct = groupBy(items.filter((i) => i.productId), (i) => i.productId!)

  // Every line of a family shows, sold out or never made. A product in no
  // family shows only when something of it was made here or put on the Shelf,
  // and a build's own products stay with the build.
  const lines = input.products
    .filter((p) => !p.archived)
    .filter((p) => (p.family_id && famIds.has(p.family_id)) || byProduct.has(p.id) || p.batches.length > 0 || p.making_only)
    .filter((p) => p.family_id || !madeOnlyBy(p, byProduct.get(p.id) ?? [], buildIds))

  // A stopped print that left no pieces is counted on the family whose
  // project it is on.
  const homeOf = new Map(families.filter((f) => f.job_id).map((f) => [f.job_id!, f.id]))
  const lost = new Map<string, Set<string>>()
  const lose = (jobId: string, runId: string) => {
    const f = homeOf.get(jobId)
    if (f) lost.set(f, (lost.get(f) ?? new Set()).add(runId))
  }
  for (const r of input.data.lostRuns) lose(r.jobId, r.runId)
  for (const i of items) if (i.status === 'failed' && !i.productId) lose(i.jobId, i.runId ?? i.id)

  const view = (f: ProductFamily) =>
    familyOf(
      f,
      lines.filter((p) => p.family_id === f.id).map((p) => lineOf(p, f, byProduct.get(p.id) ?? [], input.colors)),
      lost.get(f.id) ?? new Set(),
    )
  const seriesName = new Map(input.series.map((s) => [s.id, s.name]))
  const sections = [...groupBy(families, (f) => (f.series_id && seriesName.has(f.series_id) ? f.series_id : '')).entries()]
    .map(([id, fs]) => ({ seriesId: id || null, seriesName: id ? seriesName.get(id)! : null, families: fs.map(view) }))
    .sort((a, b) => Number(a.seriesId === null) - Number(b.seriesId === null) || (a.seriesName ?? '').localeCompare(b.seriesName ?? ''))
  const looseLines = lines.filter((p) => !p.family_id || !famIds.has(p.family_id)).map((p) => lineOf(p, null, byProduct.get(p.id) ?? [], input.colors))

  const unsorted = groupBy(items.filter((i) => !i.productId), (i) => i.jobId)
  const toSort = jobs
    .filter((j) => !buildIds.has(j.jobId) && !j.facts.archivedAt)
    .map((job) => ({ job, pieces: pieceGroups(unsorted.get(job.jobId) ?? []), decided: job.facts.byFamily === true }))
    // Once a project is sorted, only a good piece asks again: a failed one
    // is counted on its family without a line.
    .filter((x) => !x.decided || x.pieces.some((p) => p.good > 0))
  return { sections, loose: looseLines.length ? familyOf(null, looseLines, new Set()) : null, builds, toSort }
}

function madeOnlyBy(p: ProductRow, items: MakingItem[], builds: Set<string>): boolean {
  const from = [...p.batches.map((b) => b.job_id), ...items.map((i) => i.jobId)]
  return from.length > 0 && from.every((j) => !!j && builds.has(j))
}

/* ---- guessing, offered and never filled in ---------------------------- */

/** Words of a name, without okinas, accents or the separators files use. */
function words(t: string): string[] {
  return t
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u02bb\u2018\u2019'`]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

const has = (all: string[], some: string[]) => some.length > 0 && some.every((w) => all.includes(w))

/** The scales a line goes by: its field and the one in its name, which do
 *  not always agree. */
function scalesOf(p: Pick<ProductRow, 'name' | 'scale'>): string[] {
  return [cleanScale(p.scale), scaleIn(p.name)].filter((x): x is string => !!x)
}

/**
 * The line a piece most likely belongs to: its family is named on the piece
 * (or, failing that, on its project), its scale is not another one, and its
 * layout words match best. Null when none fits or two fit equally.
 */
export function guessLine(label: string, jobTitle: string, products: ProductRow[], families: ProductFamily[]): string | null {
  const mine = words(label)
  const title = words(jobTitle)
  // A piece that gives no scale takes its project's.
  const scale = scaleIn(label.replace(/_/g, ' ')) ?? scaleIn(jobTitle)
  const live = families.filter((f) => !f.archived)
  const named = live.filter((f) => has(mine, words(f.name)))
  const onTitle = live.filter((f) => has(title, words(f.name)))
  // The longest name wins, so "Maui Nui" is not taken for Maui.
  const longest = (l: ProductFamily[]) => l.filter((f) => words(f.name).length === Math.max(...l.map((x) => words(x.name).length)))
  const pool = named.length ? longest(named) : longest(onTitle)
  const scored = products
    .filter((p) => !p.archived && pool.some((f) => f.id === p.family_id))
    .map((p) => {
      const theirs = scalesOf(p)
      if (scale && theirs.length && !theirs.includes(scale)) return null
      const fam = pool.find((f) => f.id === p.family_id)!
      const layout = words(shortName(p.name, fam.name)).filter((w) => !/^\d/.test(w))
      const hit = layout.filter((w) => mine.includes(w)).length
      return { id: p.id, score: (scale && theirs.includes(scale) ? 2 : 0) + hit - 0.5 * (layout.length - hit) }
    })
    .filter((x): x is { id: string; score: number } => !!x && x.score > 0)
    .sort((a, b) => b.score - a.score)
  if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return null
  return scored[0].id
}

/** Words that say how a piece is laid out, not what it is of. */
const LAYOUT = /^(hang|magnet|plate|piece|top|stand|frame|base|project)$/

/** What comes before the layout in a piece's name, or '' when nothing does. */
function leadingName(text: string): string {
  const parts = text.split(/\s+/).filter(Boolean)
  const at = parts.findIndex((w) => words(w).some((x) => LAYOUT.test(x)))
  return at > 0 ? parts.slice(0, at).join(' ') : ''
}

/** What a new line for this piece would be called, to edit before saving. */
export function newLineFrom(label: string, jobTitle: string, seriesName: string | null, families: ProductFamily[]): { familyId: string | null; familyName: string; layout: string; scale: string } {
  const text = label.replace(/_/g, ' ')
  const mine = words(text)
  const fam = families
    .filter((f) => !f.archived && (has(mine, words(f.name)) || has(words(jobTitle), words(f.name))))
    .sort((a, b) => Number(has(mine, words(b.name))) - Number(has(mine, words(a.name))) || b.name.length - a.name.length)[0]
  const fromTitle = familyNameFrom(jobTitle.replace(/\s*1[:-][\d.]+[kKmM]?\s*/g, ' ').trim(), seriesName)
  // A plate of several islands names each on its piece, not on the project:
  // "Oahu_HANG-MAGNET_1-465k" on Archipelago is Oahu, not Archipelago.
  const lead = has(mine, words(fromTitle)) ? '' : leadingName(text)
  const familyName = fam?.name ?? (lead || fromTitle)
  const drop = new Set(words(familyName))
  const scale = scaleIn(text) ?? scaleIn(jobTitle) ?? ''
  const layout = text
    .replace(/(?<![\d.])1\s*[:-]\s*[\d.,]+\s*[km]?(?![a-z0-9])/gi, ' ')
    .split(/\s+/)
    .filter((w) => w && !words(w).some((x) => drop.has(x)) && !/^piece$/i.test(w))
    .join(' ')
    .replace(/^[\s–—\-:,·]+|[\s–—\-:,·]+$/g, '')
    .toLowerCase()
  return { familyId: fam?.id ?? null, familyName, layout: layout ? layout[0].toUpperCase() + layout.slice(1) : '', scale }
}

/* ---- doing it --------------------------------------------------------- */

export type MakingApi = Pick<
  typeof Local,
  | 'listFamilies'
  | 'listJobs'
  | 'saveFamily'
  | 'saveProduct'
  | 'updateProduct'
  | 'createInHouseJob'
  | 'setJobByFamily'
  | 'fileItems'
  | 'placeItems'
  | 'saveAssembly'
  | 'finishAssembly'
  | 'deleteAssembly'
  | 'setBatchColor'
>

/** The project a family's new prints are recorded on, started when it has
 *  none: a print needs a project behind it for its plates and its cost. */
export async function familyHome(shopId: string, api: Pick<MakingApi, 'listFamilies' | 'listJobs' | 'saveFamily' | 'createInHouseJob' | 'setJobByFamily'>, familyId: string): Promise<string> {
  const f = (await api.listFamilies(shopId)).find((x) => x.id === familyId)
  if (!f) throw new Error('That family no longer exists.')
  if (f.job_id && (await api.listJobs(shopId)).some((j) => j.jobId === f.job_id)) return f.job_id
  const jobId = await api.createInHouseJob(shopId, { title: f.name, brief: `Every print of ${f.name}, whatever its size, color or layout.`, seriesId: f.series_id })
  await api.setJobByFamily(shopId, jobId, true)
  await api.saveFamily(shopId, familyId, { jobId })
  return jobId
}

/** A family by name, started if there is none by it, with the project its
 *  prints go on. */
export async function startFamily(shopId: string, api: Parameters<typeof familyHome>[1], name: string, seriesId: string | null): Promise<{ familyId: string; jobId: string }> {
  const want = name.replace(/\s+/g, ' ').trim()
  const have = (await api.listFamilies(shopId)).find((f) => !f.archived && f.name.toLowerCase() === want.toLowerCase())
  const familyId = have?.id ?? (await api.saveFamily(shopId, null, { name: want, seriesId }))
  return { familyId, jobId: await familyHome(shopId, api, familyId) }
}

/** A new size or layout in a family. It is not on the Shelf until something
 *  of it is put there. */
export async function addLine(
  shopId: string,
  api: Pick<MakingApi, 'saveProduct' | 'updateProduct'>,
  /** Null: an odd print that belongs to no family. */
  family: Pick<ProductFamily, 'id' | 'name'> | null,
  line: { layout: string; scale?: string | null; setOf?: number | null },
): Promise<string> {
  const layout = line.layout.trim()
  if (!layout && !cleanScale(line.scale)) throw new Error('Say its size or its layout.')
  const id = await api.saveProduct(shopId, { name: standardName(family?.name ?? '', layout, line.scale), makingOnly: true, setOf: line.setOf ?? null })
  await api.updateProduct(shopId, id, { ...(family ? { familyId: family.id } : {}), scale: line.scale ?? null })
  return id
}

/**
 * Place pieces of one line: on the Shelf, or kept. Goes project by project,
 * because a batch and a set each belong to the project they were made on.
 * A line sold as a set goes one whole set at a time; pieces that do not
 * complete one stay where they are and are counted in `over`.
 */
export async function placeLine(
  shopId: string,
  api: Pick<MakingApi, 'fileItems' | 'placeItems' | 'saveAssembly' | 'finishAssembly' | 'deleteAssembly' | 'setBatchColor'>,
  product: Pick<ProductRow, 'id' | 'name' | 'set_of'>,
  items: MakingItem[],
  to: { kind: 'shelf'; madeOn: string; colorId: string | null } | { kind: 'kept'; colorId: string | null },
): Promise<{ units: number; over: number }> {
  if (!items.length) return { units: 0, over: 0 }
  await api.fileItems(shopId, items.map((i) => i.id), { productId: product.id, colorId: to.colorId })
  const colored = items.map((i) => ({ ...i, colorId: to.colorId }))
  const n = setOf(product)
  if (n > 1) {
    const { sets, rest } = wholeSets(colored, n)
    for (const s of sets) {
      const asm = await api.saveAssembly(shopId, s[0].jobId, {
        name: product.name,
        needs: [...groupBy(s, (i) => i.label)].map(([label, l]) => ({ label, qty: l.length })),
      })
      try {
        await api.placeItems(shopId, s[0].jobId, s.map((i) => i.id), { kind: 'assembly', assemblyId: asm })
        const done = await api.finishAssembly(shopId, asm, to.kind === 'shelf' ? { kind: 'shelf', productId: product.id, madeOn: to.madeOn } : { kind: 'kept' })
        if (done.batchId && to.colorId) await api.setBatchColor(shopId, done.batchId, to.colorId)
      } catch (e) {
        // A set that could not be finished is taken apart again, so its
        // pieces are not left in an assembly nobody opened.
        await api.deleteAssembly(shopId, asm).catch(() => {})
        throw e
      }
    }
    return { units: sets.length, over: rest.length }
  }
  for (const [jobId, l] of groupBy(colored, (i) => i.jobId))
    await api.placeItems(
      shopId,
      jobId,
      l.map((i) => i.id),
      to.kind === 'shelf' ? { kind: 'shelf', productId: product.id, madeOn: to.madeOn, colorId: to.colorId } : { kind: 'kept' },
    )
  return { units: items.length, over: 0 }
}

/** Where one piece name of a project goes. */
export interface SortChoice {
  items: MakingItem[]
  /** A line that exists, or one to start. No family name: in no family. */
  productId?: string | null
  newLine?: { familyId: string | null; familyName: string; layout: string; scale: string; setOf: number | null } | null
  colorId: string | null
}

/**
 * File a project's pieces under their families, as the person said. The
 * project itself stays as it is, with its prints, dates and costs; it is
 * only read by family from now on. When everything it made is one family
 * and that family has no project yet, new prints of it keep going here.
 */
export async function sortProject(
  shopId: string,
  api: MakingApi,
  job: Pick<JobListRow, 'jobId'>,
  choices: SortChoice[],
  /** The families the rest of its pieces are already in. */
  already: (string | null)[],
  products: ProductRow[],
  seriesId: string | null,
): Promise<void> {
  const inFamilies = new Set<string | null>(already)
  const families = await api.listFamilies(shopId)
  const started = new Map<string, string>()
  for (const c of choices) {
    if (!c.items.length) continue
    let productId = c.productId ?? null
    if (productId) inFamilies.add(products.find((p) => p.id === productId)?.family_id ?? null)
    else if (c.newLine) {
      const nl = c.newLine
      const same = (f: ProductFamily) => !f.archived && f.name.trim().toLowerCase() === nl.familyName.trim().toLowerCase()
      const named = nl.familyName.trim() !== ''
      let fam = named ? (families.find((f) => f.id === nl.familyId) ?? families.find(same) ?? null) : null
      if (named && !fam) {
        const id = await api.saveFamily(shopId, null, { name: nl.familyName, seriesId })
        fam = { id, name: nl.familyName.trim(), series_id: seriesId, sort: 0, archived: 0, job_id: null }
        families.push(fam)
      }
      inFamilies.add(fam?.id ?? null)
      // Two pieces said to be the same new line share it.
      const name = standardName(fam?.name ?? '', nl.layout, nl.scale)
      const key = `${fam?.id ?? ''}|${name.toLowerCase()}`
      productId =
        started.get(key) ??
        products.find((p) => !p.archived && (p.family_id ?? null) === (fam?.id ?? null) && p.name.trim().toLowerCase() === name.toLowerCase())?.id ??
        (await addLine(shopId, api, fam, nl))
      started.set(key, productId)
    }
    if (!productId) throw new Error(`Say where ${c.items[0].label} goes.`)
    await api.fileItems(shopId, c.items.map((i) => i.id), { productId, colorId: c.colorId })
  }
  await api.setJobByFamily(shopId, job.jobId, true)
  const [only] = [...inFamilies]
  const fam = inFamilies.size === 1 && only ? families.find((f) => f.id === only) : null
  if (fam && !fam.job_id) await api.saveFamily(shopId, fam.id, { jobId: job.jobId })
}

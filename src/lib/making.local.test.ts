/// <reference types="node" />
/**
 * In-house work by family (Chach, 23 Dec 2026), against a real SQLite
 * database: what counts, what waits, and what sorting may not touch.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addLine, buildMaking, familyHome, guessLine, newLineFrom, placeLine, sortProject, wholeSets } from './making'

const here = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = join(here, '../../src-tauri/migrations')
const MIGRATION_SQL = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
  .join('\n')

function freshDb() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(MIGRATION_SQL)
  return {
    sqlite,
    path: 'sqlite:guma.db',
    async execute(sql: string, params: unknown[] = []) {
      const info = sqlite.prepare(sql).run(...(params as never[]))
      return { rowsAffected: Number(info.changes), lastInsertId: Number(info.lastInsertRowid) }
    },
    async select(sql: string, params: unknown[] = []) {
      return sqlite.prepare(sql).all(...(params as never[]))
    },
  }
}

let currentDb: ReturnType<typeof freshDb>
vi.mock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => currentDb } }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))

const SHOP = 'shop-1'

beforeEach(() => {
  currentDb = freshDb()
  currentDb.sqlite.exec(`
    insert into shops (id, name, slug, currency, locale) values ('${SHOP}', 'Test', 'test', 'USD', 'en-US');
    insert into profiles (id, shop_id, full_name, role) values ('actor-1', '${SHOP}', 'CG', 'owner');
    insert into printers (id, shop_id, name, model, tech, rate_hourly, wear_hourly) values ('pr', '${SHOP}', 'XL', 'XL', 'fdm', 1, 0);
    insert into series (id, shop_id, name) values ('bathy', '${SHOP}', 'BathyTopo');
    insert into shop_colors (id, shop_id, name) values ('blue', '${SHOP}', 'Blue'), ('green', '${SHOP}', 'Green');
  `)
  vi.resetModules()
})

const api = () => import('./data.local')

/** A print on a project and the pieces it made, as recording one writes them. */
function print(jobId: string, run: string, pieces: [id: string, label: string, status?: string][], outcome = 'success') {
  currentDb.sqlite.prepare("insert into print_runs (id, shop_id, job_id, printer_id, started_at, outcome) values (?, ?, ?, 'pr', '2026-12-20', ?)").run(run, SHOP, jobId, outcome)
  for (const [id, label, status] of pieces)
    currentDb.sqlite.prepare('insert into made_items (id, shop_id, job_id, run_id, label, unit_cost, status) values (?, ?, ?, ?, ?, 2, ?)').run(id, SHOP, jobId, run, label, status ?? 'made')
}

async function view() {
  const d = await api()
  const [data, products, families, colors, jobs, series] = await Promise.all([
    d.listMaking(SHOP), d.listShelf(SHOP, true), d.listFamilies(SHOP), d.listColors(SHOP), d.listJobs(SHOP), d.listSeries(SHOP),
  ])
  return buildMaking({ data, products, families, colors, jobs, series })
}

async function maui() {
  const d = await api()
  const fam = await d.saveFamily(SHOP, null, { name: 'Maui', seriesId: 'bathy' })
  const line = await addLine(SHOP, d, { id: fam, name: 'Maui' }, { layout: 'Hang + magnet', scale: '1-465k' })
  const home = await familyHome(SHOP, d, fam)
  return { d, fam, line, home }
}

describe('a family in the making', () => {
  it('has one project behind it, made once, with no stages', async () => {
    const { d, fam, home } = await maui()
    expect(await familyHome(SHOP, d, fam)).toBe(home)
    const jobs = await d.listJobs(SHOP)
    expect(jobs).toHaveLength(1)
    expect(jobs[0].facts).toMatchObject({ kind: 'inhouse', byFamily: true, seriesId: 'bathy' })
  })

  it('a new line stays off the Shelf until something is put there', async () => {
    const { d, line, home } = await maui()
    expect(await d.listShelf(SHOP)).toEqual([])
    print(home, 'r1', [['a', 'Maui 1-465k']])
    const [product] = await d.listShelf(SHOP, true)
    expect(product).toMatchObject({ id: line, name: 'Maui – Hang + magnet · 1:465k', scale: '1:465k', making_only: 1 })
    const items = (await d.listMaking(SHOP)).items
    await placeLine(SHOP, d, product, items, { kind: 'shelf', madeOn: '2026-12-20', colorId: 'blue' })
    expect((await d.listShelf(SHOP)).map((p) => p.id)).toEqual([line])
  })

  it('the same print again raises the count; a new color is its own', async () => {
    const { d, line, home } = await maui()
    print(home, 'r1', [['a', 'Maui']])
    print(home, 'r2', [['b', 'Maui']])
    print(home, 'r3', [['c', 'Maui']])
    print(home, 'r4', [['x', 'Maui', 'failed']], 'failed')
    await d.fileItems(SHOP, ['a', 'b'], { productId: line, colorId: 'blue' })
    await d.fileItems(SHOP, ['c'], { productId: line, colorId: 'green' })
    await d.fileItems(SHOP, ['x'], { productId: line })
    const f = (await view()).sections[0].families[0]
    expect(f.lines).toHaveLength(1)
    expect(f.lines[0].colors).toEqual([{ colorId: 'blue', made: 2, left: 0 }, { colorId: 'green', made: 1, left: 0 }])
    expect(f.lines[0]).toMatchObject({ made: 3, waitingUnits: 3, failedPrints: 1, failedCost: 2 })
    expect(f.status.text).toBe('3 not placed yet')
  })

  it('made does not change when pieces are placed, and the family is then done', async () => {
    const { d, line, home } = await maui()
    print(home, 'r1', [['a', 'Maui'], ['b', 'Maui'], ['g', 'Maui']])
    await d.fileItems(SHOP, ['a', 'b', 'g'], { productId: line, colorId: 'blue' })
    const [product] = await d.listShelf(SHOP, true)
    const items = (await d.listMaking(SHOP)).items
    await placeLine(SHOP, d, product, items.filter((i) => i.id !== 'g'), { kind: 'shelf', madeOn: '2026-12-20', colorId: 'blue' })
    await placeLine(SHOP, d, product, items.filter((i) => i.id === 'g'), { kind: 'kept', colorId: 'blue' })
    const f = (await view()).sections[0].families[0]
    expect(f).toMatchObject({ made: 3, left: 2, waitingUnits: 0, status: { text: 'All placed', tone: 'ok' } })
    expect(f.lines[0].kept).toBe(1)
  })

  it('a stopped print that left nothing counts on its family and blocks nothing', async () => {
    const { home } = await maui()
    print(home, 'r1', [], 'cancelled')
    const f = (await view()).sections[0].families[0]
    expect(f).toMatchObject({ failedPrints: 1, status: { text: 'No good one yet' } })
  })
})

describe('a full island set', () => {
  it('goes on the Shelf as one set at the cost of its pieces, and leftovers wait', async () => {
    const d = await api()
    const fam = await d.saveFamily(SHOP, null, { name: 'Hawaiʻi Set' })
    const line = await addLine(SHOP, d, { id: fam, name: 'Hawaiʻi Set' }, { layout: '', scale: '1:900k', setOf: 3 })
    const home = await familyHome(SHOP, d, fam)
    print(home, 'r1', [['a1', 'Maui'], ['b1', 'Oahu'], ['c1', 'Kauai'], ['a2', 'Maui'], ['b2', 'Oahu']])
    await d.fileItems(SHOP, ['a1', 'b1', 'c1', 'a2', 'b2'], { productId: line, colorId: 'blue' })
    expect((await view()).sections[0].families[0]).toMatchObject({ made: 1, waitingUnits: 1 })
    const [product] = await d.listShelf(SHOP, true)
    const res = await placeLine(SHOP, d, product, (await d.listMaking(SHOP)).items, { kind: 'shelf', madeOn: '2026-12-20', colorId: 'blue' })
    expect(res).toEqual({ units: 1, over: 2 })
    const [onShelf] = await d.listShelf(SHOP)
    expect(onShelf.batches).toMatchObject([{ units_made: 1, unit_cost: 6, color_id: 'blue' }])
    expect((await view()).sections[0].families[0]).toMatchObject({ made: 1, left: 1, status: { text: 'Set not complete yet' } })
  })
})

describe('sorting what is already there', () => {
  it('waits to be asked, files as said, and leaves the project and its costs alone', async () => {
    const d = await api()
    const job = await d.createInHouseJob(SHOP, { title: 'Maui BathyTopo', seriesId: 'bathy' })
    print(job, 'r1', [['a', 'Maui_PIECE_1-465k'], ['b', 'Maui_PIECE_1-465k', 'kept'], ['x', 'Maui_PIECE_1-465k', 'failed']])
    let v = await view()
    expect(v.toSort).toMatchObject([{ decided: false, pieces: [{ label: 'Maui_PIECE_1-465k', good: 2, failed: 1 }] }])
    const jobs = await d.listJobs(SHOP)
    await sortProject(SHOP, d, jobs[0], [{ items: v.toSort[0].pieces[0].items, newLine: { familyId: null, familyName: 'Maui', layout: 'Magnet', scale: '1:465k', setOf: null }, colorId: 'blue' }], [], [], 'bathy')
    v = await view()
    expect(v.toSort).toEqual([])
    expect(v.sections[0]).toMatchObject({ seriesName: 'BathyTopo', families: [{ made: 2, waitingUnits: 1, failedPrints: 1 }] })
    expect((await d.listFamilies(SHOP))[0].job_id).toBe(job)
    const after = await d.listJobs(SHOP)
    expect(after[0]).toMatchObject({ phase: jobs[0].phase, title: 'Maui BathyTopo' })
    expect(currentDb.sqlite.prepare('select sum(unit_cost) c, count(*) n from made_items').get()).toMatchObject({ c: 6, n: 3 })
  })

  it('a one-off build stays a project, with its own products left out of the families', async () => {
    const d = await api()
    const job = await d.createInHouseJob(SHOP, { title: 'RS850' })
    print(job, 'r1', [['a', 'Fin']])
    await d.setJobByFamily(SHOP, job, false)
    await d.placeItems(SHOP, job, ['a'], { kind: 'shelf', productId: null, name: 'RS850', madeOn: '2026-12-20' })
    const v = await view()
    expect(v.builds.map((b) => b.title)).toEqual(['RS850'])
    expect(v.toSort).toEqual([])
    expect(v.loose).toBeNull()
  })

  it('never touches client work', async () => {
    const d = await api()
    const job = await d.createInHouseJob(SHOP, { title: 'Theirs' })
    print(job, 'r1', [['a', 'Bracket']])
    currentDb.sqlite.exec(`update jobs set kind = 'client'`)
    expect((await d.listMaking(SHOP)).items).toEqual([])
    await expect(d.setJobByFamily(SHOP, job, true)).rejects.toThrow(/own work/)
    await expect(d.fileItems(SHOP, ['a'], { colorId: 'blue' })).rejects.toThrow(/own work/)
  })

  it('a piece on the Shelf is changed there', async () => {
    const { d, line, home } = await maui()
    print(home, 'r1', [['a', 'Maui']])
    await d.placeItems(SHOP, home, ['a'], { kind: 'shelf', productId: line, madeOn: '2026-12-20' })
    await expect(d.fileItems(SHOP, ['a'], { colorId: 'blue' })).rejects.toThrow(/on the Shelf/)
  })
})

describe('a database the app has not brought up to date yet', () => {
  it('still answers the reads Claude uses', async () => {
    currentDb.sqlite.exec(`
      drop index idx_made_items_product;
      alter table made_items drop column product_id;
      alter table made_items drop column color_id;
      alter table products drop column making_only;
      alter table products drop column set_of;
      alter table jobs drop column by_family;
      alter table product_families drop column job_id;`)
    const d = await api()
    const job = await d.createInHouseJob(SHOP, { title: 'Maui' })
    const fam = await d.saveFamily(SHOP, null, { name: 'Maui' })
    const p = await d.saveProduct(SHOP, { name: 'Maui – Magnet' })
    await d.updateProduct(SHOP, p, { familyId: fam })
    expect(await d.listShelf(SHOP)).toHaveLength(1)
    expect((await d.listFamilies(SHOP))[0].job_id).toBeNull()
    expect((await d.listJobs(SHOP))[0].facts.byFamily).toBeUndefined()
    expect((await d.loadProjectDetail(SHOP, job)).facts.byFamily).toBeUndefined()
  })
})

describe('guessing the line', () => {
  const fams = [
    { id: 'maui', name: 'Maui', series_id: null, sort: 0, archived: 0 },
    { id: 'oahu', name: 'Oʻahu', series_id: null, sort: 0, archived: 0 },
  ]
  const p = (id: string, name: string, family_id: string, scale: string | null) =>
    ({ id, name, family_id, scale, archived: 0, design_job_id: null, design_cost: null, design_hours: null, batches: [] })
  const products = [
    p('hang', 'Maui – Hang + magnet · 1:465k', 'maui', '1:465k'),
    p('mag', 'Maui – Magnet · 1:352k', 'maui', '1:415k'),
    p('oahu465', 'Oʻahu – Hang + magnet · 1:465k', 'oahu', '1:465k'),
  ]

  it('reads the island, layout and scale off the piece', () => {
    expect(guessLine('Maui_HANG-MAGNET_2MM_1-465k', 'Archipelago', products, fams)).toBe('hang')
    expect(guessLine('Oahu_HANG-MAGNET_1-465k', 'Archipelago', products, fams)).toBe('oahu465')
  })
  it('takes the scale in the name when the field disagrees', () => {
    expect(guessLine('Maui PIECE 1-352k', 'Maui BathyTopo', products, fams)).toBe('mag')
  })
  it('says nothing for another scale or an unknown piece', () => {
    expect(guessLine('Maui PIECE 1-740k', 'Maui BathyTopo', products, fams)).toBeNull()
    expect(guessLine('Whale tail', 'Not for sale', products, fams)).toBeNull()
  })
  it('takes the island off the piece when the project names none', () => {
    expect(newLineFrom('Molokai_HANG-MAGNET_1-465k', 'Archipelago', 'BathyTopo', fams)).toMatchObject({ familyId: null, familyName: 'Molokai', layout: 'Hang-magnet', scale: '1:465k' })
    expect(newLineFrom('Fridge apron', 'Chamoru', null, fams)).toMatchObject({ familyName: 'Chamoru', layout: 'Fridge apron' })
  })
  it('proposes a new line from the piece name', () => {
    expect(newLineFrom('Maui_HANG-MAGNET_1-740k', 'Maui BathyTopo', 'BathyTopo', fams)).toEqual({ familyId: 'maui', familyName: 'Maui', layout: 'Hang-magnet', scale: '1:740k' })
  })
})

describe('whole sets', () => {
  const it8 = (labels: string[], jobId = 'j') => labels.map((label, i) => ({ id: `${label}${i}`, jobId, runId: null, label, unitCost: 1, status: 'made' as const, productId: 'p', colorId: null, printedOn: null }))
  it('needs one of each, not just enough pieces', () => {
    expect(wholeSets(it8(['A', 'B', 'C']), 3).sets).toHaveLength(1)
    expect(wholeSets(it8(['A', 'A', 'B']), 3).sets).toHaveLength(0)
    expect(wholeSets(it8(['A', 'A', 'B', 'B', 'C', 'C']), 3).sets).toHaveLength(2)
    expect(wholeSets(it8(['A', 'A', 'A', 'A']), 2).sets).toHaveLength(2)
  })
})

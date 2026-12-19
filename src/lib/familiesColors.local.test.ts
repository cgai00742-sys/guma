/// <reference types="node" />
/**
 * Families and the shared color list on the Shelf, against a real SQLite
 * database (CG, 17 Dec 2026: "the Maui hang + magnet has 3 pieces but 2 are
 * blue and 1 is green"; 19 Dec: one Maui holding every size and color).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
// The quote-build tests below go through the DISPATCHER (./data) rather than
// data.local directly, because saveQuote is what a screen calls. Without
// this the dispatcher decides it is not in Tauri, loads data.supabase and
// tries to reach the network -- which fails as "fetch failed", naming
// nothing useful.
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))

const SHOP = 'shop-1'
const ACTOR = 'actor-1'

beforeEach(() => {
  currentDb = freshDb()
  currentDb.sqlite.exec(`
    insert into shops (id, name, slug, currency, locale) values ('${SHOP}', 'Test', 'test', 'USD', 'en-US');
    insert into profiles (id, shop_id, full_name, role) values ('${ACTOR}', '${SHOP}', 'CG', 'owner');
    insert into products (id, shop_id, name) values ('maui', '${SHOP}', 'Maui BathyTopo');
    insert into batches (id, shop_id, product_id, units_made, unit_cost, made_on, note) values ('b1', '${SHOP}', 'maui', 3, 2.07, '2026-10-27', '3 x Maui HANG-MAGNET');
    insert into channels (id, shop_id, name, fee_pct, fee_flat) values ('etsy', '${SHOP}', 'Etsy', 10, 0);
  `)
  vi.resetModules()
})


const row = (id: string) =>
  currentDb.sqlite.prepare('select b.units_made, b.unit_cost, b.made_on, b.note, b.color_id, s.units_left from batches b join batch_stock s on s.batch_id = b.id where b.id = ?').get(id)

describe('the shared color list', () => {
  it('a new color takes the swatch and Etsy color its name says', async () => {
    const { saveColor, listColors } = await import('./data.local')
    await saveColor(SHOP, null, { name: '  Ocean   blue ' })
    const [c] = await listColors(SHOP)
    expect(c).toMatchObject({ name: 'Ocean blue', hex: '#2f7fd6', etsy_color: 'Blue', archived: 0 })
  })

  it('refuses a second Blue in any case, and renames in one place', async () => {
    const { saveColor, listColors } = await import('./data.local')
    const id = await saveColor(SHOP, null, { name: 'Blue' })
    await expect(saveColor(SHOP, null, { name: 'blue' })).rejects.toThrow(/already/)
    await saveColor(SHOP, id, { name: 'Pacific blue', hex: '#1A5FB4', etsyColor: 'blue' })
    expect((await listColors(SHOP))[0]).toMatchObject({ name: 'Pacific blue', hex: '#1a5fb4', etsy_color: 'Blue' })
  })

  it('a color named after nothing Etsy knows has no guess', async () => {
    const { saveColor, listColors } = await import('./data.local')
    await saveColor(SHOP, null, { name: 'Lagoon' })
    expect((await listColors(SHOP))[0]).toMatchObject({ hex: null, etsy_color: null })
  })
})

describe('telling pieces apart by color', () => {
  it('colors a whole untouched batch in place', async () => {
    const { saveColor, recolorPieces, listShelf } = await import('./data.local')
    const blue = await saveColor(SHOP, null, { name: 'Blue' })
    expect(await recolorPieces(SHOP, 'b1', 3, blue)).toBe('b1')
    expect((await listShelf(SHOP))[0].batches[0].color_id).toBe(blue)
  })

  it('moves 1 of 3 into green, same cost and day, so stock at cost does not move', async () => {
    const { saveColor, recolorPieces, setBatchColor, listShelf } = await import('./data.local')
    const blue = await saveColor(SHOP, null, { name: 'Blue' })
    const green = await saveColor(SHOP, null, { name: 'Green' })
    await setBatchColor(SHOP, 'b1', blue)
    const id = await recolorPieces(SHOP, 'b1', 1, green)
    expect(row('b1')).toMatchObject({ units_made: 2, units_left: 2, color_id: blue, unit_cost: 2.07 })
    expect(row(id)).toMatchObject({ units_made: 1, units_left: 1, color_id: green, unit_cost: 2.07, made_on: '2026-10-27', note: '3 x Maui HANG-MAGNET' })
    expect((await listShelf(SHOP))[0].batches.map((b) => b.color_id).sort()).toEqual([blue, green].sort())
  })

  it('a sale then picks the green one, and the blue ones stay', async () => {
    const { saveColor, recolorPieces, recordSale } = await import('./data.local')
    const green = await saveColor(SHOP, null, { name: 'Green' })
    const g = await recolorPieces(SHOP, 'b1', 1, green)
    await recordSale(SHOP, { batchId: g, channelId: null, units: 1, unitPrice: 7, soldOn: '2026-12-17', kind: 'donation' })
    expect(row(g)).toMatchObject({ units_left: 0 })
    expect(row('b1')).toMatchObject({ units_left: 2 })
  })

  it('only free pieces can change: a sold one keeps its sale and its color', async () => {
    const { saveColor, recolorPieces, recordSale } = await import('./data.local')
    const green = await saveColor(SHOP, null, { name: 'Green' })
    await recordSale(SHOP, { batchId: 'b1', channelId: null, units: 2, unitPrice: 7, soldOn: '2026-12-01' })
    await expect(recolorPieces(SHOP, 'b1', 2, green)).rejects.toThrow(/Only 1/)
    await expect(recolorPieces(SHOP, 'b1', 0, green)).rejects.toThrow(/at least one/)
    // The 1 left moves out on its own; the 2 sold keep the batch.
    const id = await recolorPieces(SHOP, 'b1', 1, green)
    expect(id).not.toBe('b1')
    expect(row('b1')).toMatchObject({ units_made: 2, color_id: null })
  })

  it('refuses a color from another shop', async () => {
    const { recolorPieces } = await import('./data.local')
    await expect(recolorPieces(SHOP, 'b1', 1, 'nope')).rejects.toThrow(/not in this shop/)
  })

  it('the project pieces on the shelf follow the split', async () => {
    currentDb.sqlite.exec(`
      insert into clients (id, shop_id, name) values ('c1', '${SHOP}', 'Shop');
      insert into jobs (id, shop_id, ref, client_id, title) values ('j1', '${SHOP}', 'J-1', 'c1', 'Maui');
      insert into made_items (id, shop_id, job_id, label, unit_cost, status, batch_id, created_at) values
        ('m1', '${SHOP}', 'j1', 'Maui HANG', 2.07, 'shelved', 'b1', '2026-10-28T01:00:00Z'),
        ('m2', '${SHOP}', 'j1', 'Maui HANG', 2.07, 'shelved', 'b1', '2026-10-28T02:00:00Z'),
        ('m3', '${SHOP}', 'j1', 'Maui HANG', 2.07, 'shelved', 'b1', '2026-10-28T03:00:00Z');
    `)
    const { saveColor, recolorPieces } = await import('./data.local')
    const green = await saveColor(SHOP, null, { name: 'Green' })
    const id = await recolorPieces(SHOP, 'b1', 1, green)
    const where = currentDb.sqlite.prepare('select id, batch_id from made_items order by id').all()
    expect(where).toEqual([
      { id: 'm1', batch_id: 'b1' },
      { id: 'm2', batch_id: 'b1' },
      { id: 'm3', batch_id: id },
    ])
  })
})

describe('families', () => {
  it('a product follows its family into the family\'s series, and out again', async () => {
    currentDb.sqlite.exec(`insert into series (id, shop_id, name) values ('s1', '${SHOP}', 'BathyTopo'), ('s2', '${SHOP}', 'Other')`)
    const { saveFamily, updateProduct, listShelf, listFamilies } = await import('./data.local')
    const maui = await saveFamily(SHOP, null, { name: 'Maui', seriesId: 's1' })
    await updateProduct(SHOP, 'maui', { familyId: maui, scale: '1-465K' })
    const p = () => currentDb.sqlite.prepare("select family_id, series_id, scale from products where id = 'maui'").get()
    expect(p()).toEqual({ family_id: maui, series_id: 's1', scale: '1:465k' })
    await saveFamily(SHOP, maui, { seriesId: 's2' })
    expect(p()).toMatchObject({ series_id: 's2' })
    expect((await listShelf(SHOP))[0]).toMatchObject({ family_id: maui, scale: '1:465k' })
    await expect(saveFamily(SHOP, null, { name: ' maui ' })).rejects.toThrow(/already a family/)
    expect((await listFamilies(SHOP)).map((f) => f.name)).toEqual(['Maui'])
  })

  it('taking a family away leaves its products on the Shelf', async () => {
    const { saveFamily, updateProduct, deleteFamily, listShelf } = await import('./data.local')
    const maui = await saveFamily(SHOP, null, { name: 'Maui' })
    await updateProduct(SHOP, 'maui', { familyId: maui })
    await deleteFamily(SHOP, maui)
    const shelf = await listShelf(SHOP)
    expect(shelf).toHaveLength(1)
    expect(shelf[0].family_id).toBeNull()
  })

  it('pieces put on the shelf from a project land in their color and a new product in its family', async () => {
    currentDb.sqlite.exec(`
      insert into clients (id, shop_id, name) values ('c1', '${SHOP}', 'Shop');
      insert into jobs (id, shop_id, ref, client_id, title) values ('j1', '${SHOP}', 'J-1', 'c1', 'Kauai BathyTopo');
      insert into made_items (id, shop_id, job_id, label, unit_cost, status) values
        ('k1', '${SHOP}', 'j1', 'Kauai HANG', 2, 'made'),
        ('k2', '${SHOP}', 'j1', 'Kauai HANG', 2, 'made');
    `)
    const { saveColor, saveFamily, placeItems, listShelf } = await import('./data.local')
    const blue = await saveColor(SHOP, null, { name: 'Blue' })
    const kauai = await saveFamily(SHOP, null, { name: 'Kauai' })
    const { batchId } = await placeItems(SHOP, 'j1', ['k1', 'k2'], { kind: 'shelf', productId: null, name: 'Kauai – Hang + magnet · 1:465k', madeOn: '2026-12-19', colorId: blue, familyId: kauai })
    const p = (await listShelf(SHOP)).find((x) => x.name.startsWith('Kauai'))!
    expect(p.family_id).toBe(kauai)
    expect(p.batches).toHaveLength(1)
    expect(p.batches[0]).toMatchObject({ id: batchId, color_id: blue, units_made: 2 })
  })
})

describe('migration 0057 turns typed labels into colors', () => {
  it('one color per label whatever its case, batches and Etsy choices pointed at it', () => {
    const db = new DatabaseSync(':memory:')
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    const before = files.filter((f) => f < '0057')
    for (const f of before) db.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
    db.exec(`
      insert into shops (id, name, slug, currency, locale) values ('s', 'T', 't', 'USD', 'en-US');
      insert into products (id, shop_id, name) values ('p', 's', 'Maui');
      insert into batches (id, shop_id, product_id, units_made, unit_cost, made_on, label) values
        ('a', 's', 'p', 2, 1, '2026-10-27', 'Blue'), ('b', 's', 'p', 1, 1, '2026-10-27', ' blue '),
        ('c', 's', 'p', 1, 1, '2026-10-27', 'Seafoam'), ('d', 's', 'p', 1, 1, '2026-10-27', null);
      insert into product_lines (id, shop_id, name) values ('l', 's', 'Maui');
      insert into product_line_members (id, shop_id, line_id, product_id, batch_label, axis1_value, sku) values ('m', 's', 'l', 'p', 'Blue', 'Blue', 'MAUI-BLU');
    `)
    for (const f of files.filter((f) => f >= '0057')) db.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
    const colors = db.prepare('select id, name, hex, etsy_color from shop_colors order by name').all() as { id: string; name: string; hex: string | null; etsy_color: string | null }[]
    expect(colors.map((c) => [c.name, c.hex, c.etsy_color])).toEqual([['Blue', '#2f7fd6', 'Blue'], ['Seafoam', null, null]])
    const blue = colors[0].id
    expect(db.prepare('select id, color_id, label from batches order by id').all()).toEqual([
      { id: 'a', color_id: blue, label: null },
      { id: 'b', color_id: blue, label: null },
      { id: 'c', color_id: colors[1].id, label: null },
      { id: 'd', color_id: null, label: null },
    ])
    expect(db.prepare('select color_id from product_line_members').get()).toEqual({ color_id: blue })
  })
})

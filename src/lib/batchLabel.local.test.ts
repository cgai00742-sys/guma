/// <reference types="node" />
/**
 * Which piece left: a colour or version on a Shelf batch, and splitting off
 * the pieces that differ, against a real SQLite database (CG, 17 Dec 2026:
 * "the Maui hang + magnet has 3 pieces but 2 are blue and 1 is green").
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
  currentDb.sqlite.prepare('select b.units_made, b.unit_cost, b.made_on, b.note, b.label, s.units_left from batches b join batch_stock s on s.batch_id = b.id where b.id = ?').get(id)

describe('telling pieces apart on the Shelf', () => {
  it('names a batch by colour, trims it, and clears it when blank', async () => {
    const { setBatchLabel, listShelf } = await import('./data.local')
    await setBatchLabel(SHOP, 'b1', '  Blue ')
    expect((await listShelf(SHOP))[0].batches[0].label).toBe('Blue')
    await setBatchLabel(SHOP, 'b1', '   ')
    expect(row('b1')).toMatchObject({ label: null })
  })

  it('splits 1 green off 3, same cost and day, so stock at cost does not move', async () => {
    const { splitBatch, listShelf } = await import('./data.local')
    const id = await splitBatch(SHOP, 'b1', 1, 'Green', 'Blue')
    expect(row('b1')).toMatchObject({ units_made: 2, units_left: 2, label: 'Blue', unit_cost: 2.07 })
    expect(row(id)).toMatchObject({ units_made: 1, units_left: 1, label: 'Green', unit_cost: 2.07, made_on: '2026-10-27', note: '3 x Maui HANG-MAGNET' })
    const labels = (await listShelf(SHOP))[0].batches.map((b) => b.label).sort()
    expect(labels).toEqual(['Blue', 'Green'])
  })

  it('a sale then picks the green one, and the blue ones stay', async () => {
    const { splitBatch, recordSale } = await import('./data.local')
    const green = await splitBatch(SHOP, 'b1', 1, 'Green', 'Blue')
    await recordSale(SHOP, { batchId: green, channelId: null, units: 1, unitPrice: 7, soldOn: '2026-12-17', kind: 'donation' })
    expect(row(green)).toMatchObject({ units_left: 0 })
    expect(row('b1')).toMatchObject({ units_left: 2 })
  })

  it('only free pieces can move: a sold or held one keeps its sale', async () => {
    const { splitBatch, recordSale } = await import('./data.local')
    await recordSale(SHOP, { batchId: 'b1', channelId: null, units: 2, unitPrice: 7, soldOn: '2026-12-01' })
    await expect(splitBatch(SHOP, 'b1', 2, 'Green')).rejects.toThrow(/Only 1/)
    await expect(splitBatch(SHOP, 'b1', 1, '  ')).rejects.toThrow(/colour or version/)
    await expect(splitBatch(SHOP, 'b1', 3, 'Green')).rejects.toThrow()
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
    const { splitBatch } = await import('./data.local')
    const id = await splitBatch(SHOP, 'b1', 1, 'Green')
    const where = currentDb.sqlite.prepare('select id, batch_id from made_items order by id').all()
    expect(where).toEqual([
      { id: 'm1', batch_id: 'b1' },
      { id: 'm2', batch_id: 'b1' },
      { id: 'm3', batch_id: id },
    ])
  })
})

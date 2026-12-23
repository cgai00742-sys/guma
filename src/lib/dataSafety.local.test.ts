/// <reference types="node" />
/**
 * Bugs found going through the whole program (CG, 23 Dec 2026): each one lost
 * something, or counted it twice, without saying so.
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
const JOB = 'job-1'
const ACTOR = 'actor-1'

function seed(db: ReturnType<typeof freshDb>) {
  db.sqlite.exec(`
    insert into shops (id, name, slug, currency, locale) values ('${SHOP}', 'Test', 'test', 'USD', 'en-US');
    insert into profiles (id, shop_id, full_name, role) values ('${ACTOR}', '${SHOP}', 'CG', 'owner');
    insert into clients (id, shop_id, name) values ('client-1', '${SHOP}', 'Guma');
    insert into jobs (id, shop_id, ref, client_id, title, kind) values ('${JOB}', '${SHOP}', 'J-001', 'client-1', 'Maui magnets', 'inhouse');
    insert into printers (id, shop_id, name, model, tech, rate_hourly, wear_hourly) values ('p1', '${SHOP}', 'Hatsa', 'XL', 'fdm', 1, 1);
    insert into print_runs (id, shop_id, job_id, printer_id, started_at, units_used, outcome)
      values ('r1', '${SHOP}', '${JOB}', 'p1', '2026-10-26', 27, 'success'),
             ('r2', '${SHOP}', '${JOB}', 'p1', '2026-10-27', 27, 'success');
    insert into products (id, shop_id, name) values ('prod', '${SHOP}', 'Maui hang magnet');
  `)
}

beforeEach(() => {
  currentDb = freshDb()
  seed(currentDb)
  vi.resetModules()
})

const one = (sql: string, ...p: unknown[]) => currentDb.sqlite.prepare(sql).get(...(p as never[])) as any
const shelf = (id = 'b1', units = 4, label: string | null = 'Outer island') =>
  currentDb.sqlite
    .prepare(`insert into batches (id, shop_id, product_id, job_id, units_made, unit_cost, made_on, label) values (?, ?, 'prod', ?, ?, 2, '2026-10-27', ?)`)
    .run(id, SHOP, JOB, units, label)
const sale = (batchId: string, units: number) => ({ batchId, channelId: null, units, unitPrice: 7, soldOn: '2026-11-01' })

describe('nothing is lost in silence', () => {
  it('unticking a gate item that was once skipped does not clear it again', async () => {
    const data = await import('./data.local')
    currentDb.sqlite.exec(`insert into job_gates (job_id, phase, item_key, checked, skipped) values ('${JOB}', 'review', 'made', 0, 'no time')`)
    await data.setGateItem(SHOP, JOB, ACTOR, 'review' as never, 'made', true, null)
    await data.setGateItem(SHOP, JOB, ACTOR, 'review' as never, 'made', false, null)
    expect(one("select checked, skipped from job_gates where item_key = 'made'")).toEqual({ checked: 0, skipped: null })
  })

  it('a client named on Shelf sales is not deleted, and names stay filled in and unique', async () => {
    const data = await import('./data.local')
    currentDb.sqlite.exec(`insert into clients (id, shop_id, name) values ('c2', '${SHOP}', 'Ana'), ('c3', '${SHOP}', 'Ben')`)
    shelf()
    await data.recordSale(SHOP, sale('b1', 1) as never)
    currentDb.sqlite.exec("update sales set client_id = 'c2'")
    await expect(data.deleteClient(SHOP, 'c2')).rejects.toThrow(/Shelf is in this person's name/)
    await expect(data.updateClientRecord(SHOP, 'c3', { name: ' ana ' } as never)).rejects.toThrow(/already have a client/)
    await expect(data.updateClientRecord(SHOP, 'c3', { name: '  ' } as never)).rejects.toThrow(/needs a name/)
    await data.updateClientRecord(SHOP, 'c3', { name: ' Benny ' } as never)
    expect(one("select name from clients where id = 'c3'").name).toBe('Benny')
    // Two already sharing a name can still be edited, or neither could be fixed.
    currentDb.sqlite.exec("update clients set name = 'Ana' where id = 'c3'")
    await data.updateClientRecord(SHOP, 'c3', { name: 'Ana', email: 'a@example.com' } as never)
    expect(one("select email from clients where id = 'c3'").email).toBe('a@example.com')
  })

  it('a product still on Etsy is not deleted from under its listing', async () => {
    const data = await import('./data.local')
    currentDb.sqlite.exec("update products set etsy_listing_id = '99', etsy_state = 'active' where id = 'prod'")
    await expect(data.deleteProduct(SHOP, 'prod')).rejects.toThrow(/would stay on Etsy/)
    currentDb.sqlite.exec("update products set etsy_state = 'none' where id = 'prod'")
    await data.deleteProduct(SHOP, 'prod')
    expect(one("select count(*) n from products where id = 'prod'").n).toBe(0)
  })

  it('a bad entry in a photo list leaves the old list alone', async () => {
    const data = await import('./data.local')
    await data.setProductMedia(SHOP, 'prod', [{ kind: 'photo', path: '/a.jpg' }])
    await expect(data.setProductMedia(SHOP, 'prod', [{ kind: 'photo', path: '/b.jpg' }, { kind: 'sound' as never, path: '/c' }])).rejects.toThrow(/must be photo/)
    expect(one('select path from product_media').path).toBe('/a.jpg')
  })
})

describe('counts stay true', () => {
  it('sells and shelves whole pieces only', async () => {
    const data = await import('./data.local')
    shelf()
    await expect(data.recordSale(SHOP, sale('b1', 1.5) as never)).rejects.toThrow(/whole pieces/)
    await expect(data.saveBatch(SHOP, { productId: 'prod', unitsMade: 2.5, unitCost: 1, madeOn: '2026-11-01' })).rejects.toThrow(/whole pieces/)
  })

  it('pieces moved to a color keep their version label', async () => {
    const data = await import('./data.local')
    shelf()
    currentDb.sqlite.exec(`insert into shop_colors (id, shop_id, name) values ('blue', '${SHOP}', 'Ocean test blue')`)
    const id = await data.recolorPieces(SHOP, 'b1', 1, 'blue')
    expect(id).not.toBe('b1')
    expect(one('select label, units_made from batches where id = ?', id)).toEqual({ label: 'Outer island', units_made: 1 })
  })

  it('two holds of one spool add up instead of the last one winning', async () => {
    const { mergeHolds } = await import('./data.types')
    expect(mergeHolds([{ materialId: 'm', units: 100 }, { materialId: 'm', units: 50 }, { materialId: 'n', units: 0 }, { materialId: 'n', units: NaN }])).toEqual([{ materialId: 'm', units: 150 }])
  })
})

/// <reference types="node" />
/**
 * Product lines through the MCP tools, against a real database and a fake
 * Etsy (CG, 19 Dec 2026).
 */
import { runTool } from './args'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { ShopContext } from '../data.types'

const here = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = join(here, '../../../src-tauri/migrations')
const MIGRATION_SQL = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
  .join('\n')

function freshDb() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(MIGRATION_SQL)
  return {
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

/** A shop in Berlin: euros, 19% MwSt., one printer, one material. */
const SHOP = {
  name: 'Werkstatt Drei',
  currency: 'EUR',
  locale: 'de-DE',
  paper: 'a4',
  tax_label: 'MwSt.',
  tax_pct: 19,
  state: '',
  quote_valid_days: 30,
  lead_days: 10,
  electricity_rate_kwh: 0.32,
}
const RATES = {
  design_hourly: 85,
  finishing_hourly: 55,
  rush_pct: 35,
  minimum_order: 85,
  deposit_pct: 50,
  deposit_when: 'design',
  deposit_waive_below: 150,
  material_markup: 2,
  revisions_incl: 2,
  revision_hourly: 85,
}

interface Kit {
  ctx: ShopContext
  call: (name: string, args?: Record<string, unknown>) => Promise<any>
  tool: (name: string) => any
  local: typeof import('../data.local')
  materialId: string
  printerId: string
  reload: () => Promise<void>
}

async function setup(): Promise<Kit> {
  currentDb = freshDb()
  vi.resetModules()
  const local = await import('../data.local')
  const { toolsFor } = await import('./tools')

  await local.setupShop({
    shop: SHOP,
    rates: RATES,
    printer: { name: 'Prusa XL', model: 'XL 5T', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.095 }],
    fullName: 'Anke Roth',
  })

  const kit: Kit = {
    ctx: await local.loadShopContext(),
    local,
    materialId: '',
    printerId: '',
    tool: (name) => toolsFor('write').find((t) => t.name === name),
    call: async (name, args = {}) => {
      const t = toolsFor('write').find((x) => x.name === name)
      if (!t) throw new Error(`no tool ${name}`)
      return runTool(t, args, kit.ctx)
    },
    reload: async () => {
      kit.ctx = await local.loadShopContext()
    },
  }
  kit.materialId = kit.ctx.materials[0]!.id
  kit.printerId = kit.ctx.printers[0]!.id
  return kit
}

/** The worked example from pricing.test.ts, in euros. */
const dir = mkdtempSync(join(tmpdir(), 'guma-lines-'))
const png = (name: string, w: number, h: number) => {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b)
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  const p = join(dir, name)
  writeFileSync(p, b)
  return p
}
const GREEN = png('maui-green.png', 3000, 2000)
const BLUE = png('maui-blue.png', 3000, 2000)

/** A fake Etsy holding one active listing (the Maui single listing), with state. */
async function lineKit() {
  const k = await setup()
  const { setEtsyDepsForTests } = await import('./tools')
  const calls: { method: string; url: string; body: unknown }[] = []
  const secrets = new Map<string, string>([
    ['api_key', JSON.stringify({ keystring: 'ks1234567890', shared_secret: 'ss0987654321' })],
    ['tokens', JSON.stringify({ access_token: '9.accessAAAAAAAA', refresh_token: '9.refreshBBBBBBB', expires_at: Date.now() + 3_600_000, refresh_expires_at: Date.now() + 80 * 86_400_000 })],
  ])
  const etsy = {
    images: [{ listing_image_id: 901, rank: 1 }, { listing_image_id: 902, rank: 2 }],
    inventory: { products: [{ sku: '', property_values: [] as any[], offerings: [{ price: { amount: 1000, divisor: 100 }, quantity: 2, is_enabled: true }] }], price_on_property: [], quantity_on_property: [], sku_on_property: [] } as any,
    nextValue: 7000,
  }
  setEtsyDepsForTests({
    secrets: { get: async (n) => secrets.get(n) ?? null, set: async (n, v) => void secrets.set(n, v), remove: async (n) => void secrets.delete(n) },
    fetch: (async (url: string, init: RequestInit) => {
      const u = new URL(url)
      const method = init.method ?? 'GET'
      calls.push({ method, url: u.pathname, body: init.body })
      const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
      const L = '/v3/application/listings/4643681547'
      if (method === 'GET' && u.pathname === L)
        return ok({ listing_id: 4643681547, state: 'active', title: 'Maui relief magnet', description: 'old', tags: ['maui'], taxonomy_id: 1075, shipping_profile_id: 11, return_policy_id: 33, who_made: 'i_did', when_made: '2020_2026', is_supply: false, images: etsy.images })
      if (method === 'GET' && u.pathname === `${L}/inventory`) return ok(etsy.inventory)
      if (method === 'GET' && u.pathname === `${L}/images`) return ok({ results: etsy.images })
      if (method === 'PUT' && u.pathname === `${L}/inventory`) {
        const body = JSON.parse(String(init.body))
        // Etsy gives each new value an id.
        for (const p of body.products) for (const v of p.property_values) if (!v.value_ids.length) v.value_ids = [etsy.nextValue++]
        etsy.inventory = { ...body, products: body.products.map((p: any) => ({ ...p, offerings: p.offerings.map((o: any) => ({ ...o, price: { amount: Math.round(o.price * 100), divisor: 100 } })) })) }
        return ok(etsy.inventory)
      }
      if (method === 'PATCH') return ok({ listing_id: 4643681547, state: 'active' })
      if (method === 'POST' && u.pathname.endsWith('/variation-images')) return ok({ count: 1 })
      if (method === 'POST' && u.pathname.endsWith('/images')) {
        const id = 950 + etsy.images.length
        etsy.images.push({ listing_image_id: id, rank: etsy.images.length + 1 })
        return ok({ listing_image_id: id }, 201)
      }
      if (method === 'DELETE' && /\/images\/\d+$/.test(u.pathname)) {
        const id = Number(u.pathname.split('/').pop())
        etsy.images = etsy.images.filter((i) => i.listing_image_id !== id)
        return new Response(null, { status: 204 })
      }
      return ok({ error: `fake Etsy has no ${method} ${u.pathname}` }, 404)
    }) as unknown as typeof fetch,
  })
  await k.local.saveEtsyConnection(k.ctx.shop.id, { etsy_shop_id: '42', etsy_shop_name: 'OceaniaArtCreations', etsy_user_id: '9', shipping_profiles: [{ id: '11', title: 'Default', kind: 'manual' }] })
  await k.local.saveListingTexts(k.ctx.shop.id, { pacioos_ack: 'PacIOOS acknowledgement for this test.' })
  const { mergeTexts, requiredBlocks, withBlocks } = await import('../listing')
  const texts = mergeTexts((await k.local.loadListingTexts(k.ctx.shop.id)) as never)
  const made = await k.call('guma_product_upsert', {
    name: 'Maui – hang + magnet, 1:465k',
    listing_title: 'Maui relief magnet',
    tags: ['maui'],
    has_magnets: true,
    etsy_taxonomy_id: '1075',
    etsy_shipping_profile_id: '11',
    etsy_readiness_state_id: '22',
    etsy_return_policy_id: '33',
    photos: [GREEN, BLUE],
  })
  const id = made.id as string
  await k.call('guma_product_upsert', { product_id: id, description_md: withBlocks('A map of Maui.', requiredBlocks({ has_magnets: true, uses_copernicus: false }, texts)) })
  await k.local.saveBatch(k.ctx.shop.id, { productId: id, unitsMade: 2, unitCost: 2.07, madeOn: '2026-12-01', label: 'Blue' } as never)
  await k.local.saveBatch(k.ctx.shop.id, { productId: id, unitsMade: 1, unitCost: 2.07, madeOn: '2026-12-01', label: 'Green' } as never)
  await k.local.setProductEtsy(k.ctx.shop.id, id, { price: 10, etsy_listing_id: '4643681547', etsy_state: 'active' })
  return { k, id, calls, etsy, done: () => setEtsyDepsForTests(null) }
}

/** Make the Maui single listing into Maui's own line, Color only for now (one size). */
async function mauiLine(k: Kit, productId: string) {
  const line = await k.call('guma_line_upsert', { from_product_id: productId, name: 'Maui – hang + magnet', scale: '1:465k', format: 'hang + magnet', axis2_name: '', photo_axis: 1 })
  await k.call('guma_line_add_member', { line_id: line.id, product_id: productId, batch_label: 'Green', axis1_value: 'Forest green', photo_path: GREEN })
  await k.call('guma_line_add_member', { line_id: line.id, product_id: productId, batch_label: 'Blue', axis1_value: 'Ocean blue', photo_path: BLUE })
  return line.id as string
}

describe('product lines on Etsy (CG, 19 Dec 2026)', () => {
  it('turns the Maui listing into a line that keeps listing 4643681547, with stock per Shelf label', async () => {
    const { k, id, calls, done } = await lineKit()
    try {
      const lineId = await mauiLine(k, id)
      const view = await k.call('guma_line_get', { line_id: lineId })
      expect(view.etsy_listing_id).toBe('4643681547')
      expect(view.etsy_state).toBe('active')
      expect((await k.local.loadProductListing(k.ctx.shop.id, id)).etsy_listing_id).toBeNull()
      expect(view.members.map((m: any) => [m.axis1_value, m.sku, m.units_left, m.price])).toEqual([['Forest green', 'MAUI-GRE', 1, 10], ['Ocean blue', 'MAUI-BLU', 2, 10]])
      expect(view.media.filter((m: any) => m.kind === 'photo').map((m: any) => m.path)).toEqual([GREEN, BLUE])
      expect(view.required_blocks.map((b: any) => b.label)).toContain('Magnet safety warning')
      expect(view.problems).toEqual([])
      expect(calls).toEqual([])
    } finally {
      done()
    }
  })

  it('the dry run shows the listing and every offering before and after, and only reads Etsy', async () => {
    const { k, id, calls, done } = await lineKit()
    try {
      const lineId = await mauiLine(k, id)
      const r = await k.call('guma_etsy_line_sync', { line_id: lineId, dry_run: true })
      expect(r.state).toMatch(/^active \(unchanged/)
      expect(r.conflict).toEqual([])
      expect(r.inventory.request.body.products.map((p: any) => [p.sku, p.offerings[0].quantity, p.offerings[0].is_enabled])).toEqual([
        ['MAUI-GRE', 1, true],
        ['MAUI-BLU', 2, true],
      ])
      expect(r.inventory.replaced).toEqual([{ sku: '', choice: '', price: 10, quantity: 2, enabled: true }])
      expect(r.photos.adopt_existing).toEqual([{ path: GREEN, image_id: '901' }, { path: BLUE, image_id: '902' }])
      expect(r.photos.upload).toEqual([])
      expect(r.variation_images.links).toEqual([{ value: 'Forest green', photo: GREEN }, { value: 'Ocean blue', photo: BLUE }])
      expect(calls.every((c) => c.method === 'GET')).toBe(true)
    } finally {
      done()
    }
  })

  it('syncs: inventory by PUT, photos linked to colors, never a state; then notices an edit made on Etsy', async () => {
    const { k, id, calls, etsy, done } = await lineKit()
    try {
      const lineId = await mauiLine(k, id)
      const r = await k.call('guma_etsy_line_sync', { line_id: lineId })
      expect(r.photos.adopted).toHaveLength(2)
      expect(r.photos.uploaded).toEqual([])
      const put = calls.find((c) => c.method === 'PUT')!
      expect(JSON.parse(String(put.body)).sku_on_property).toEqual([513])
      const vi = JSON.parse(String(calls.find((c) => c.url.endsWith('/variation-images'))!.body))
      expect(vi.variation_images).toEqual([
        { property_id: 513, value_id: 7000, image_id: 901 },
        { property_id: 513, value_id: 7001, image_id: 902 },
      ])
      for (const c of calls.filter((x) => x.method === 'PATCH')) expect(new URLSearchParams(String(c.body)).get('state')).toBeNull()
      // A sale on Etsy moves a quantity: not a conflict.
      etsy.inventory.products[0].offerings[0].quantity = 0
      const again = await k.call('guma_etsy_line_sync', { line_id: lineId, dry_run: true })
      expect(again.conflict).toEqual([])
      expect(again.warnings[0]).toMatch(/Etsy shows 0, the Shelf 1/)
      // Someone changes a price on Etsy: refused, unless forced.
      etsy.inventory.products[1].offerings[0].price = { amount: 1500, divisor: 100 }
      calls.length = 0
      await expect(k.call('guma_etsy_line_sync', { line_id: lineId })).rejects.toThrow(/changed on Etsy.*\n- Price changed on Etsy for Ocean blue: 10 → 15/)
      expect(calls.some((c) => c.method === 'PUT')).toBe(false)
      await k.call('guma_etsy_line_sync', { line_id: lineId, force_inventory: true })
      expect(calls.some((c) => c.method === 'PUT')).toBe(true)
    } finally {
      done()
    }
  })

  it('update_draft refuses a product in a line, and a listing with variations, before sending anything', async () => {
    const { k, id, calls, done } = await lineKit()
    try {
      // A listing with variations Guma did not make, on a product in no line.
      const { etsy } = { etsy: null as any }
      void etsy
      await expect(k.call('guma_etsy_update_draft', { product_id: id, dry_run: true })).resolves.toBeTruthy()
      const lineId = await mauiLine(k, id)
      calls.length = 0
      await expect(k.call('guma_etsy_update_draft', { product_id: id })).rejects.toThrow(/belongs to the product line .*guma_etsy_line_sync/)
      await expect(k.call('guma_etsy_create_draft', { product_id: id, dry_run: true })).rejects.toThrow(/guma_etsy_line_sync/)
      expect(calls).toEqual([])
      void lineId
    } finally {
      done()
    }
  })

  it('update_draft refuses a single listing whose Etsy inventory has variations', async () => {
    const { k, id, calls, etsy, done } = await lineKit()
    try {
      etsy.inventory = { products: [
        { sku: 'A', property_values: [{ property_id: 513, value_ids: [1], values: ['Maui'] }], offerings: [{ price: { amount: 1000, divisor: 100 }, quantity: 1, is_enabled: true }] },
        { sku: 'B', property_values: [{ property_id: 513, value_ids: [2], values: ['Oʻahu'] }], offerings: [{ price: { amount: 1000, divisor: 100 }, quantity: 1, is_enabled: true }] },
      ] }
      await expect(k.call('guma_etsy_update_draft', { product_id: id })).rejects.toThrow(/has variations.*wipe them.*guma_etsy_line_sync/)
      expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
    } finally {
      done()
    }
  })

  it('a line sync refuses variations Guma never made', async () => {
    const { k, id, etsy, done } = await lineKit()
    try {
      const lineId = await mauiLine(k, id)
      etsy.inventory.products[0].property_values = [{ property_id: 513, value_ids: [5], values: ['Sunset orange'] }]
      const dry = await k.call('guma_etsy_line_sync', { line_id: lineId, dry_run: true })
      expect(dry.conflict[0]).toMatch(/variations on Etsy that Guma did not make/)
      await expect(k.call('guma_etsy_line_sync', { line_id: lineId })).rejects.toThrow(/force_inventory: true/)
    } finally {
      done()
    }
  })

  it('refuses a sync while a member has no price, and names it', async () => {
    const { k, id, done } = await lineKit()
    try {
      const lineId = await mauiLine(k, id)
      const sand = await k.call('guma_product_upsert', { name: 'Maui – hang + magnet, sand', has_magnets: true })
      await k.call('guma_line_add_member', { line_id: lineId, product_id: sand.id, axis1_value: 'Sand' })
      await expect(k.call('guma_etsy_line_sync', { line_id: lineId, dry_run: true })).rejects.toThrow(/Sand .* has no price/)
      const table = await k.call('guma_line_price', { line_id: lineId })
      expect(table.find((r: any) => r.choice === 'Sand').problem).toMatch(/No price/)
      expect(table.find((r: any) => r.choice === 'Forest green').problem).toMatch(/grams_per_unit/)
    } finally {
      done()
    }
  })

  it('removes images only with confirm, never the last, and logs each', async () => {
    const { k, id, calls, etsy, done } = await lineKit()
    try {
      const lineId = await mauiLine(k, id)
      await expect(k.call('guma_etsy_remove_images', { line_id: lineId, listing_image_ids: ['901'], confirm: false })).rejects.toThrow(/needs confirm: true/)
      await expect(k.call('guma_etsy_remove_images', { line_id: lineId, listing_image_ids: ['901', '902'], confirm: true })).rejects.toThrow(/every image/)
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
      const r = await k.call('guma_etsy_remove_images', { line_id: lineId, listing_image_ids: ['901'], confirm: true })
      expect(r.removed).toEqual(['901'])
      expect(etsy.images.map((i) => i.listing_image_id)).toEqual([902])
      const log = await k.local.listLineEvents(k.ctx.shop.id, lineId)
      expect(log.filter((e) => e.tool === 'guma_etsy_remove_images').map((e) => e.result)).toEqual(['ok', 'refused', 'refused'])
    } finally {
      done()
    }
  })
})

describe('families and colors through the tools (CG, 19 Dec 2026)', () => {
  it('groups a product, colors its pieces, and a line choice takes its stock from that color', async () => {
    const k = await setup()
    const shop = k.ctx.shop.id
    const sid = await k.local.createSeries(shop, { name: 'BathyTopo' })
    const pid = await k.local.saveProduct(shop, { name: 'Maui – Hang + magnet · 1:465k' })
    const bid = await k.local.saveBatch(shop, { productId: pid, unitsMade: 3, unitCost: 2.07, madeOn: '2026-10-27' })

    const g = await k.call('guma_product_family', { product_id: pid, family: 'Maui', series_id: sid, scale: '1-465K' })
    expect(g).toMatchObject({ family: 'Maui', scale: '1:465k' })
    // Same family by any case: no second Maui.
    await k.call('guma_product_family', { product_id: pid, family: 'maui' })
    expect(await k.local.listFamilies(shop)).toHaveLength(1)

    const r = await k.call('guma_set_piece_color', { batch_id: bid, units: 1, color: 'Forest green' })
    expect(r).toMatchObject({ color: 'Forest green', color_added_to_list: true })
    await k.call('guma_set_piece_color', { batch_id: bid, units: 2, color: 'Ocean blue' })

    const shelf = await k.call('guma_shelf_families')
    expect(shelf.families).toHaveLength(1)
    expect(shelf.families[0]).toMatchObject({ name: 'Maui', series: 'BathyTopo' })
    expect(shelf.families[0].sizes[0]).toMatchObject({ shown_as: 'Hang + magnet · 1:465k', scale: '1:465k' })
    expect(shelf.families[0].sizes[0].left_by_color).toEqual([
      { color: 'Forest green', left: 1, made: 1 },
      { color: 'Ocean blue', left: 2, made: 2 },
    ])
    expect(shelf.colors.map((c: any) => [c.name, c.etsy_color])).toEqual([['Forest green', 'Green'], ['Ocean blue', 'Blue']])
    expect(shelf.not_in_a_family).toEqual([])

    const line = await k.call('guma_line_upsert', { name: 'Maui – hang + magnet', axis2_name: '' })
    await k.call('guma_line_add_member', { line_id: line.id, product_id: pid, color: 'ocean blue', axis1_value: 'Ocean blue' })
    await expect(k.call('guma_line_add_member', { line_id: line.id, product_id: pid, color: 'Teal', axis1_value: 'Teal' })).rejects.toThrow(/not in the color list/)
    const view = await k.call('guma_line_get', { line_id: line.id })
    expect(view.members.map((m: any) => [m.axis1_value, m.units_left])).toEqual([['Ocean blue', 2]])

    const list = await k.call('guma_products_list')
    expect(list[0]).toMatchObject({ family: 'Maui', scale: '1:465k' })
  })

  it('changing a member keeps what was not named, and an unknown member is refused (23 Dec 2026)', async () => {
    const { k, id, done } = await lineKit()
    try {
      const made = await mauiLine(k, id)
      const lineId = made
      const before = (await k.local.loadProductLine(k.ctx.shop.id, lineId)).members.find((m: any) => m.axis1_value === 'Ocean blue')!
      await k.call('guma_line_add_member', { line_id: lineId, member_id: before.id, product_id: id, axis1_value: 'Blue' })
      const after = (await k.local.loadProductLine(k.ctx.shop.id, lineId)).members.find((m: any) => m.id === before.id)!
      expect(after).toMatchObject({ axis1_value: 'Blue', batch_label: before.batch_label, photo_path: before.photo_path, sku: before.sku })
      await expect(k.call('guma_line_add_member', { line_id: lineId, member_id: 'nope', product_id: id, axis1_value: 'X' })).rejects.toThrow(/No member nope/)
    } finally {
      done()
    }
  })
})

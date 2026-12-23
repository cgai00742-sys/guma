/// <reference types="node" />
/**
 * The MCP tool surface, against a real database.
 *
 * Two things are being tested here, and the second matters more than the
 * first.
 *
 * One: the tools work — a model can read the shop, price a job with the
 * shop's own engine, and turn an enquiry into a correctly priced draft.
 *
 * Two: the boundary holds. Guma's rule is that a model may read the mess but
 * may never produce a number that lands on a document someone signs. That is
 * enforced structurally — there is no tool that accepts a price, records a
 * payment, or moves a quote to accepted — and structure erodes unless
 * something fails when it does. `writeRefusals` is the list; every entry gets
 * a test.
 */
import { runTool } from './args'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
const JOB = (k: Kit) => ({
  asset_origin: 'model',
  design_hours: 6,
  quantity: 12,
  material_id: k.materialId,
  printer_id: k.printerId,
  material_per_part: 62,
  print_hours_per_part: 1.75,
  finishing_hours: 2,
})

beforeEach(() => vi.clearAllMocks())

describe('the boundary', () => {
  it('publishes no tool that can touch money, commit the shop, or delete', async () => {
    const { toolsFor } = await import('./tools')
    // Two named on purpose (CG, 19 Dec 2026): taking a member out of a line
    // touches nothing but Guma, and removing listing images needs confirm,
    // keeps the last image, and Etsy can restore an image by its id.
    const allowed = new Set(['guma_line_remove_member', 'guma_etsy_remove_images'])
    const names = toolsFor('write').map((t) => t.name).filter((n) => !allowed.has(n)).join(' ')
    // Not a spelling check — these are the verbs a model would reach for.
    for (const forbidden of [
      'payment',
      'pay',
      'quote_status',
      'accept',
      'rate',
      'markup',
      'deposit',
      'take_in',
      'delete',
      'remove',
      'publish',
      'activate',
    ]) {
      expect(names, `a tool named for "${forbidden}" appeared`).not.toContain(forbidden)
    }
  })

  it('has a stated reason for every refusal, so the list cannot be padded silently', async () => {
    const { writeRefusals } = await import('./tools')
    expect(writeRefusals.length).toBeGreaterThanOrEqual(5)
    for (const r of writeRefusals) {
      expect(r.what.length).toBeGreaterThan(10)
      expect(['money', 'agreeing to do work', 'irreversible', 'a person inspects the print', 'a person approves the listing']).toContain(r.why)
    }
  })

  it('accepts no price, total or amount as an input to anything', async () => {
    const { toolsFor } = await import('./tools')
    for (const t of toolsFor('write')) {
      const props = Object.keys((t.inputSchema as any).properties ?? {})
      for (const p of props) {
        // flat_each and discount_pct are the two deliberate exceptions: they
        // are quote INPUTS the shop agreed with the client, and they still go
        // through priceQuote rather than around it.
        if (p === 'flat_each' || p === 'discount_pct') continue
        expect(p, `${t.name}.${p} looks like a price`).not.toMatch(/price|total|amount|owed/)
      }
    }
  })

  it('drops every writing tool in read-only mode rather than listing one that fails', async () => {
    const { toolsFor } = await import('./tools')
    const read = toolsFor('read')
    expect(read.every((t) => !t.writes)).toBe(true)
    expect(read.map((t) => t.name)).not.toContain('guma_create_draft')
    expect(toolsFor('write').length).toBeGreaterThan(read.length)
  })

  it('describes every tool well enough for a model to choose it', async () => {
    const { toolsFor } = await import('./tools')
    for (const t of toolsFor('write')) {
      expect(t.name).toMatch(/^guma_[a-z_]+$/)
      expect(t.description.length, `${t.name} is under-described`).toBeGreaterThan(80)
      expect((t.inputSchema as any).type).toBe('object')
    }
  })
})

describe('guma_shop', () => {
  it('hands over the ids and rates every other tool depends on', async () => {
    const k = await setup()
    const out = await k.call('guma_shop')
    expect(out.shop.currency).toBe('EUR')
    expect(out.rates.designHourly).toBe(85)
    expect(out.materials[0].id).toBe(k.materialId)
    expect(out.printers[0].ratePerHour).toBe(9)
    expect(out.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('guma_price_quote', () => {
  it('returns the same figures the app computes, in the shop’s currency', async () => {
    const k = await setup()
    const q = await k.call('guma_price_quote', JOB(k))
    // 6 h × 85 design + 744 g × 0.19 material + 21 h × 9 machine
    // + 21 h × 3 wear + 2 h × 55 finishing = 1013.36, then 19% MwSt.
    expect(q.subtotal).toBeCloseTo(1013.36, 2)
    expect(q.total).toBeCloseTo(1205.9, 2)
    expect(q.total_shown).toContain('€')
    // German grouping and decimal comma, not 1,205.90.
    expect(q.total_shown).toContain('1.205,90')
  })

  it('shows the arithmetic behind each line, so nothing has to be taken on trust', async () => {
    const k = await setup()
    const q = await k.call('guma_price_quote', JOB(k))
    const material = q.lines.find((l: any) => l.label.startsWith('Material'))
    expect(material.basis).toContain('744 g')
    expect(material.basis).toContain('€')
    expect(material.basis).not.toContain('$')
  })

  it('applies the shop’s minimum without being asked, and says that it did', async () => {
    const k = await setup()
    const tiny = await k.call('guma_price_quote', {
      ...JOB(k),
      design_hours: 0,
      asset_origin: 'ready',
      quantity: 1,
      material_per_part: 5,
      print_hours_per_part: 0.2,
      finishing_hours: 0,
    })
    expect(tiny.minimum_applied).toBe(true)
    expect(tiny.subtotal).toBe(85)
  })

  it('writes nothing', async () => {
    const k = await setup()
    await k.call('guma_price_quote', JOB(k))
    expect(await k.local.listJobs(k.ctx.shop.id)).toHaveLength(0)
    expect(k.tool('guma_price_quote').writes).toBeFalsy()
  })

  it('refuses to report a margin as fact while a cost line is missing', async () => {
    const k = await setup()
    // No printer means no wattage; and this shop has entered no overhead and
    // no failure allowance, so three of six cost lines are unmeasured.
    const q = await k.call('guma_price_quote', { ...JOB(k), printer_id: undefined })
    expect(q.costs_incomplete).toBe(true)
    expect(q.note).toMatch(/understated|overstated/)
    const keys = q.missing_costs.map((m: any) => m.key)
    expect(keys).toContain('electricity')
    expect(keys).toContain('overhead')
    expect(keys).toContain('failure')
    // Every one names the control that fixes it, not just the gap.
    for (const m of q.missing_costs) expect(m.fix.length).toBeGreaterThan(20)
  })

  it('hands back the whole owner-only cost block, adding up', async () => {
    const k = await setup()
    const q = await k.call('guma_price_quote', JOB(k))
    const c = q.cost
    expect(c.total).toBeCloseTo(
      c.material + c.electricity + c.machine_wear + c.overhead + c.failure_allowance + c.own_hours,
      2,
    )
    expect(c.break_even).toBeCloseTo(c.total, 2)
    expect(c.per_piece).toBeCloseTo(c.total / 12, 2)
    expect(q.margin).toBeCloseTo(q.total - q.tax - c.total, 2)
  })
})

describe('guma_create_draft', () => {
  it('creates a draft that is priced but not on the board', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', {
      ...JOB(k),
      client_name: 'Hafen GmbH',
      title: 'Mast brackets',
      brief: 'Twelve stainless-look mast brackets, 6 mm bolt holes, matte finish.',
    })
    expect(made.state).toBe('draft')
    expect(made.ref).toMatch(/^GUMA-\d{4}-\d{4}$/)
    expect(made.next).toContain('person')

    const detail = await k.local.loadProjectDetail(k.ctx.shop.id, made.job_id)
    expect(detail.facts.takenInAt).toBeNull()
    expect(detail.brief).toContain('mast brackets')
    expect(detail.client.name).toBe('Hafen GmbH')
  })

  it('keeps drafts off guma_list_projects unless they are asked for', async () => {
    const k = await setup()
    await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'Mast brackets' })

    expect(await k.call('guma_list_projects')).toHaveLength(0)
    const withDrafts = await k.call('guma_list_projects', { include_drafts: true })
    expect(withDrafts).toHaveLength(1)
    expect(withDrafts[0].is_draft).toBe(true)
    // Not a number anyone has been given yet.
    expect(withDrafts[0].quoted_total).toBeNull()
  })

  it('reuses an existing client rather than making a second one', async () => {
    const k = await setup()
    await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'One' })
    await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'Two' })
    expect(await k.local.listClients(k.ctx.shop.id)).toHaveLength(1)
  })
})

describe('guma_project and the gate', () => {
  it('says which items are automatic and what clears each one', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', {
      ...JOB(k),
      client_name: 'Hafen GmbH',
      title: 'Mast brackets',
      brief: 'Twelve stainless-look mast brackets, 6 mm bolt holes, matte finish.',
    })
    const p = await k.call('guma_project', { job_id: made.job_id })
    expect(p.gate.total).toBeGreaterThan(0)
    const autos = p.gate.items.filter((i: any) => i.automatic)
    expect(autos.length).toBeGreaterThan(0)
    for (const a of autos.filter((i: any) => !i.satisfied)) {
      expect(a.clears_by, `${a.key} has no fix`).toBeTruthy()
    }
  })

  it('refuses to tick an automatic item, and says how it is really cleared', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'X' })
    const p = await k.call('guma_project', { job_id: made.job_id })
    const auto = p.gate.items.find((i: any) => i.automatic && !i.satisfied)

    await expect(
      k.call('guma_tick_gate', { job_id: made.job_id, phase: 'intake', item_key: auto.key, note: 'trust me' }),
    ).rejects.toThrow(/automatic/)
  })

  it('refuses a starred item ticked without saying what was done', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'X' })
    const { GATES } = await import('../gates')
    const starred = GATES.intake.find((i) => i.needsNote && !i.auto)
    if (!starred) return
    await expect(
      k.call('guma_tick_gate', { job_id: made.job_id, phase: 'intake', item_key: starred.key }),
    ).rejects.toThrow(/note/)
  })
})

describe('gates on the shop\'s own work (23 Dec 2026)', () => {
  it('knows the in-house items, and takes "Is this for sale?" only as an answer', async () => {
    const k = await setup()
    const jobId = (await k.call('guma_create_inhouse', { title: 'Kauai' })).job_id
    const tick = (note?: string) => k.call('guma_tick_gate', { job_id: jobId, phase: 'review', item_key: 'made', ...(note ? { note } : {}) })
    const saved = async () => (await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).gates.review?.made
    await expect(tick()).rejects.toThrow(/Ask them/)
    await expect(tick('looks great')).rejects.toThrow(/Ask them/)
    expect((await tick('for sale')).note).toMatch(/Shelf/)
    expect(await saved()).toMatchObject({ checked: false, note: 'For sale' })
    await tick('Not for sale')
    expect(await saved()).toMatchObject({ checked: true, note: 'Not for sale' })
    // A client-only item is not on this project.
    await expect(k.call('guma_tick_gate', { job_id: jobId, phase: 'intake', item_key: 'brief', note: 'x' })).rejects.toThrow(/No gate item/)
  })
})

describe('what a model sends is checked before anything runs (23 Dec 2026)', () => {
  it('names every problem at once and saves nothing', async () => {
    const k = await setup()
    const jobId = (await k.call('guma_create_inhouse', { title: 'Kauai' })).job_id
    const run = { job_id: jobId, printer_id: k.printerId, units: 10, hours: 1 }
    const e = await k.call('guma_log_run', { ...run, hours: '2 hours', when: '2026-02-30', printer: 'XL' }).catch((x) => x)
    expect(e.message).toMatch(/no "printer" here/)
    expect(e.message).toMatch(/hours must be a plain number/)
    expect(e.message).toMatch(/when must be a real date/)
    await expect(k.call('guma_log_run', { ...run, units: -5 })).rejects.toThrow(/at least 0/)
    await expect(k.call('guma_log_run', { ...run, material_id: 'nope' })).rejects.toThrow(/No material nope/)
    await expect(k.call('guma_log_run', { ...run, printer_id: 'nope' })).rejects.toThrow(/No printer nope/)
    await expect(k.call('guma_log_run', { job_id: jobId })).rejects.toThrow(/printer_id is missing/)
    await expect(k.call('guma_add_note', { job_id: jobId, note: ' ' })).rejects.toThrow(/note is blank/)
    await expect(k.call('guma_add_note', { job_id: 'gone', note: 'hello' })).rejects.toThrow(/nothing with one of the ids/)
    expect((await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).runs).toHaveLength(0)
    // Harmless differences in form are read, not refused.
    await k.call('guma_log_run', { ...run, hours: '2', material_id: '' })
    expect((await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).runs).toHaveLength(1)
  })

  it('"false" is no, and an unknown material is not priced as free', async () => {
    const k = await setup()
    const base = { ...JOB(k) }
    const plain = await k.call('guma_price_quote', base)
    expect((await k.call('guma_price_quote', { ...base, rush: 'false' })).total).toBe(plain.total)
    await expect(k.call('guma_price_quote', { ...base, material_id: 'nope' })).rejects.toThrow(/No material/)
    await expect(k.call('guma_list_projects', { phase: 'build' })).rejects.toThrow(/building/)
  })
})

describe('guma_advance_stage', () => {
  it('will not move a draft, because taking it in is a person’s decision', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'X' })
    await expect(k.call('guma_advance_stage', { job_id: made.job_id })).rejects.toThrow(/draft/)
  })

  it('will not move past an unmet gate, and quotes the gate’s own reason', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'X' })
    await k.local.takeProjectIn(k.ctx.shop.id, made.job_id, k.ctx.profile.id)
    await expect(k.call('guma_advance_stage', { job_id: made.job_id })).rejects.toThrow(/Cannot advance/)
  })

  it('moves it once the gate is genuinely clear', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', {
      ...JOB(k),
      client_name: 'Hafen GmbH',
      title: 'Mast brackets',
      brief: 'Twelve stainless-look mast brackets, 6 mm bolt holes, matte finish.',
      needed_by: '2026-12-01',
      contact: 'Ilse Braun',
    })
    await k.local.takeProjectIn(k.ctx.shop.id, made.job_id, k.ctx.profile.id)

    // Clear whatever manual items remain, honestly.
    const p = await k.call('guma_project', { job_id: made.job_id })
    for (const item of p.gate.items.filter((i: any) => !i.automatic && !i.satisfied)) {
      await k.call('guma_tick_gate', {
        job_id: made.job_id,
        phase: 'intake',
        item_key: item.key,
        note: 'Confirmed on the call.',
      })
    }
    const moved = await k.call('guma_advance_stage', { job_id: made.job_id })
    expect(moved.phase).toBe('approval')
    expect(moved.stage).toBe('Client approval')
  })

  it('takes the shop’s own work from Working straight to Made', async () => {
    const k = await setup()
    const { job_id } = await k.call('guma_create_inhouse', { title: 'Hawaiʻi Set' })
    await k.call('guma_log_work', { job_id, kind: 'design', hours: 1 })
    expect(await k.call('guma_project', { job_id })).toMatchObject({ stage: 'Working', gate: { next_stage: 'Made' } })
    expect(await k.call('guma_advance_stage', { job_id })).toMatchObject({ phase: 'review', stage: 'Made' })
  })
})

describe('logging what actually happened', () => {
  it('records a run and a note, and the project reflects both', async () => {
    const k = await setup()
    const made = await k.call('guma_create_draft', { ...JOB(k), client_name: 'Hafen GmbH', title: 'X' })
    await k.local.takeProjectIn(k.ctx.shop.id, made.job_id, k.ctx.profile.id)

    await k.call('guma_log_run', {
      job_id: made.job_id,
      printer_id: k.printerId,
      material_id: k.materialId,
      units: 744,
      hours: 21,
      outcome: 'success',
    })
    await k.call('guma_log_work', { job_id: made.job_id, kind: 'design', hours: 6 })
    await k.call('guma_add_note', { job_id: made.job_id, note: 'Client asked for a matte finish.' })

    const p = await k.call('guma_project', { job_id: made.job_id })
    expect(p.runs).toHaveLength(1)
    expect(p.work).toHaveLength(1)
    expect(p.events.some((e: any) => (e.body ?? '').includes('matte finish'))).toBe(true)
    expect(p.actuals.materialUnits).toBeCloseTo(744, 1)
  })
})

describe('Prusa Connect sync, through the Print Inbox (CG, 23-24 Nov)', () => {
  const SAMPLE = join(here, '../../../samples/maui-top_prusa-xl.bgcode')
  const REEF = join(here, '../../../samples/reef-buoy_prusa.gcode')
  /** A second file with only the Cap on it: the reprint. */
  function capOnly(): string {
    const dir = mkdtempSync(join(tmpdir(), 'guma-inbox-'))
    const path = join(dir, 'reef-buoy cap reprint.gcode')
    writeFileSync(
      path,
      readFileSync(REEF, 'utf8')
        .replace('; printing object Hull shell id:0 copy 0\n', '')
        .replace('; printing object Hull shell id:0 copy 1\n', '')
        .replace('total filament used [g] = 86.5', 'total filament used [g] = 12.5')
        .replace('filament used [g] = 86.5', 'filament used [g] = 12.5'),
    )
    return path
  }
  const add = (k: any, file: string, n: number, day: string, extra: Record<string, unknown> = {}) =>
    k.call('guma_inbox_add_print', { file_path: file, source_ref: `connect:hatsa:${n}`, ended_at: `${day}T12:00:00-10:00`, state: 'finished', minutes: 120, ...extra })

  it('keeps the file and suggests the project, but puts nothing on a project', async () => {
    const k = await setup()
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Reef buoy', brief: '', seriesId: null, neededBy: null })
    const r = await add(k, REEF, 1, '2026-11-20')
    expect(r).toMatchObject({ already_in_inbox: false, suggested_project: jobId })
    expect(r.why).toMatch(/reef buoy/i)
    expect((await add(k, REEF, 1, '2026-11-20')).already_in_inbox).toBe(true)
    expect((await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).runs).toHaveLength(0)
    const [row] = await k.call('guma_inbox_list', {})
    // Waiting for the person's inspection: the assistant cannot give it.
    // The guess is offered, not filled in: the project waits for the person.
    expect(row).toMatchObject({ status: 'new', missing: 'Pick the project it belongs to.', suggested_project: jobId, file_name: 'reef-buoy_prusa.gcode' })
    expect(row.decision.jobId ?? null).toBeNull()
    // Once a plate of it is on a project, the file itself is the reason.
    const { toolsFor } = await import('./tools')
    expect(toolsFor('write').map((t) => t.name).filter((n) => /approve|record_print|import_plate/.test(n))).toEqual([])
  })

  it('applies prints oldest first, so a failure found on inspection queues its reprint (the RS850 case)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Reef buoy', brief: '', seriesId: null, neededBy: null })
    const first = await add(k, REEF, 153, '2026-11-19')
    const again = await add(k, capOnly(), 155, '2026-11-20')
    expect(again.suggested_project).toBe(jobId)
    const asm = await k.local.saveAssembly(k.ctx.shop.id, jobId, { name: 'Buoy', needs: [] })
    await k.local.decideInbox(k.ctx.shop.id, first.inbox_id, { jobId, objects: { Cap: 'failed' }, reason: 'Quality: layer lines', assemblyId: asm, inspected: true })
    await k.local.decideInbox(k.ctx.shop.id, again.inbox_id, { jobId, assemblyId: asm, inspected: true })

    // The reprint alone, before the plate it may be reprinting: refused.
    const alone = await approveInbox(k.ctx, k.local, [again.inbox_id])
    expect(alone[0].ok).toBe(false)
    expect(alone[0].said).toMatch(/older print of the same piece/)
    // Approved newest-first on purpose: the Inbox puts them in date order.
    const res = await approveInbox(k.ctx, k.local, [again.inbox_id, first.inbox_id])
    expect(res.map((r) => r.ok)).toEqual([true, true])
    expect(res[0].said).toMatch(/did not come off: Cap/)

    const d = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d.runs).toHaveLength(2)
    const cap = d.parts.find((p) => p.label === 'Cap')!
    // The reprint filled the failed copy: printed, nothing still owed.
    expect(cap.status).not.toBe('reprint')
    expect(Number(cap.printedN) + Number(cap.passedN)).toBe(Number(cap.qty))
    const made = await k.local.listMadeItems(k.ctx.shop.id, jobId)
    expect(made.filter((m) => m.label === 'Cap').map((m) => m.status).sort()).toEqual(['assembled', 'failed'])
    expect((await k.local.listInbox(k.ctx.shop.id, 'new'))).toHaveLength(0)
  })

  it('a recording that fails half way leaves no print behind to count twice (23 Dec 2026)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Reef buoy', brief: '', seriesId: null, neededBy: null })
    const a = await add(k, REEF, 1, '2026-11-19')
    await k.local.decideInbox(k.ctx.shop.id, a.inbox_id, { jobId, inspected: true, place: { kind: 'shelf', productId: null, name: 'Buoy' } })
    const runs = async () => (await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).runs.length
    const broken = (over: object) => ({ ...k.local, ...over }) as any
    const boom = async () => {
      throw new Error('disk full')
    }
    for (const over of [{ placeItems: boom }, { setInboxStatus: boom }]) {
      const res = await approveInbox(k.ctx, broken(over), [a.inbox_id])
      expect(res[0]).toMatchObject({ ok: false })
      expect(res[0].said).toMatch(/disk full/)
      expect(await runs()).toBe(0)
      expect(await k.local.listMadeItems(k.ctx.shop.id, jobId)).toHaveLength(0)
    }
    expect((await approveInbox(k.ctx, k.local, [a.inbox_id]))[0].ok).toBe(true)
    expect(await runs()).toBe(1)
  })

  it('refuses to approve what is not decided, and stops before the prints after it', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Nothing alike', brief: '', seriesId: null, neededBy: null })
    const a = await add(k, REEF, 1, '2026-11-19')
    const b = await add(k, SAMPLE, 2, '2026-11-20', { job_id: jobId })
    expect(a.suggested_project).toBeNull()
    const res = await approveInbox(k.ctx, k.local, [a.inbox_id, b.inbox_id])
    expect(res).toHaveLength(1)
    expect(res[0]).toMatchObject({ ok: false })
    expect(res[0].said).toMatch(/Pick the project/)
    // Not inspected yet: refused before anything else.
    await k.local.decideInbox(k.ctx.shop.id, a.inbox_id, { jobId })
    expect((await approveInbox(k.ctx, k.local, [a.inbox_id]))[0].said).toMatch(/Say how it came off/)
    await k.local.decideInbox(k.ctx.shop.id, a.inbox_id, { jobId, objects: { Cap: 'failed' }, inspected: true })
    expect((await approveInbox(k.ctx, k.local, [a.inbox_id]))[0].said).toMatch(/Say why/)
  })

  it('sends recorded prints back to the Inbox, and a later sync adopts them instead of adding them twice', async () => {
    const k = await setup()
    const { approveInbox, sendBackToInbox, addPrinterLogPrint } = await import('../printInbox')
    const { recordConnectPrint, importPlateFile } = await import('../plateSync')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Reef buoy', brief: '', seriesId: null, neededBy: null })
    const asm = await k.local.saveAssembly(k.ctx.shop.id, jobId, { name: 'Buoy', needs: [] })
    // The first RS850 sync: straight onto the project, pieces placed.
    const bytes = readFileSync(REEF)
    const file = { name: 'reef-buoy_prusa.gcode', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), text: async () => bytes.toString('utf8') }
    const plate = await importPlateFile(k.ctx, jobId, file, null, k.local)
    const rec = await recordConnectPrint(k.ctx, jobId, plate.importId, { printedOn: '2026-11-19', minutes: 120, outcome: 'success', assemblyId: asm }, k.local)
    expect((await k.local.listMadeItems(k.ctx.shop.id, jobId)).every((m) => m.status === 'assembled')).toBe(true)

    expect(await sendBackToInbox(k.ctx, k.local, jobId, [rec.runId!])).toBe(1)
    const d = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d.runs).toHaveLength(0)
    expect(d.parts.every((p) => Number(p.printedN) === 0)).toBe(true)
    // What it made goes with it.
    expect(await k.local.listMadeItems(k.ctx.shop.id, jobId)).toHaveLength(0)
    const [row] = await k.local.listInbox(k.ctx.shop.id)
    expect(row).toMatchObject({ sourceRef: `run:${rec.runId}`, fileName: 'reef-buoy_prusa.gcode', minutes: 120 })
    expect(row.decision).toMatchObject({ jobId, place: { kind: 'assembly', assemblyId: asm } })
    expect(row.objects?.map((o) => o.label).sort()).toEqual(['Cap', 'Hull shell'])

    // Syncing the same Connect print later finds it rather than adding it.
    const adopted = await addPrinterLogPrint(k.ctx, k.local, file, {
      sourceRef: 'connect:hatsa:153', printerId: null, startedAt: null, endedAt: '2026-11-19T15:00:00-10:00', state: 'finished', minutes: 122, facts: { job: 153 },
    })
    expect(adopted).toMatchObject({ id: row.id, adopted: true })
    expect(await k.local.listInbox(k.ctx.shop.id, 'all')).toHaveLength(1)

    // And it goes back on, decided again, onto the same plate.
    expect((await approveInbox(k.ctx, k.local, [row.id]))[0].said).toMatch(/Say how it came off/)
    await k.local.decideInbox(k.ctx.shop.id, row.id, { ...row.decision, inspected: true })
    const r = await approveInbox(k.ctx, k.local, [row.id])
    expect(r[0].ok).toBe(true)
    const d2 = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d2.slices).toHaveLength(1)
    expect(d2.runs).toHaveLength(1)
    // Sent back once more: its own Inbox row comes back to "new".
    await sendBackToInbox(k.ctx, k.local, jobId, [r[0].runId!])
    const back = await k.local.listInbox(k.ctx.shop.id, 'new')
    expect(back.map((x) => x.id)).toEqual([row.id])
    expect(back[0].decision.inspected).toBe(false)
  })

  it('starts a client project from a waiting print without touching the client on file (CG, 25 Nov)', async () => {
    const k = await setup()
    const { startProject, clientNamed } = await import('../startProject')
    const { approveInbox } = await import('../printInbox')
    const anson = await k.local.createClient(k.ctx.shop.id, { name: 'Sakman Mario', kind: 'individual' as any, email: 'mario@example.com', phone: '808-555-0100' })
    await k.local.createClient(k.ctx.shop.id, { name: 'AxB Surf', kind: 'business' as any })

    // Picked by name in any case: the same client, details kept.
    const jobId = await startProject(k.ctx, k.local, { kind: 'client', title: 'Proa hull fittings', clientName: 'sakman mario' }, 'Prints to check')
    const clients = await k.local.listClients(k.ctx.shop.id)
    expect(clients.filter((c) => c.name.toLowerCase() === 'sakman mario')).toHaveLength(1)
    expect(clients.find((c) => c.id === anson)).toMatchObject({ email: 'mario@example.com', phone: '808-555-0100' })

    // On the board at Intake, with a draft quote that prices nothing.
    const d = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d).toMatchObject({ phase: 'intake', title: 'Proa hull fittings' })
    expect(d.client.name).toBe('Sakman Mario')
    expect(d.facts.kind).toBe('client')
    // How it started is on the record, never in the brief a quote prints as Scope.
    expect(d.brief ?? '').toBe('')
    expect(d.events.some((e) => (e.body ?? '').includes('printed before it was quoted'))).toBe(true)
    expect((await k.local.listJobs(k.ctx.shop.id)).some((j) => j.jobId === jobId)).toBe(true)
    const listed = await k.call('guma_list_projects', {})
    expect(listed.find((j: any) => j.job_id === jobId)?.quoted_total ?? null).toBeNull()

    // A name with _ is not a wildcard: "A_B Surf" is a new client, not AxB.
    await startProject(k.ctx, k.local, { kind: 'client', title: 'Fins', clientName: 'A_B Surf' }, 'Prints to check')
    expect((await k.local.listClients(k.ctx.shop.id)).map((c) => c.name).sort()).toEqual(['A_B Surf', 'AxB Surf', 'Sakman Mario'])
    expect(await clientNamed(k.ctx, k.local, 'a_b surf')).toMatchObject({ name: 'A_B Surf' })

    // No second project of the same name, of either kind.
    await expect(startProject(k.ctx, k.local, { kind: 'inhouse', title: ' proa HULL fittings ' }, 'x')).rejects.toThrow(/already have a project called “Proa hull fittings”/)
    await expect(startProject(k.ctx, k.local, { kind: 'client', title: 'New', clientName: '  ' }, 'x')).rejects.toThrow(/who the client is/)
    await expect(startProject(k.ctx, k.local, { kind: 'client', title: 'New', clientName: 'In-House' }, 'x')).rejects.toThrow(/your own work/)

    // And a waiting print goes onto it like any other.
    const r = await k.call('guma_inbox_add_print', { file_path: join(here, '../../../samples/reef-buoy_prusa.gcode'), source_ref: 'connect:h:9', ended_at: '2026-11-20T12:00:00-10:00', state: 'finished', minutes: 120 })
    await k.local.decideInbox(k.ctx.shop.id, r.inbox_id, { jobId, inspected: true })
    const res = await approveInbox(k.ctx, k.local, [r.inbox_id])
    expect(res[0]).toMatchObject({ ok: true })
    const d2 = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d2.runs).toHaveLength(1)
    expect(d2.parts.length).toBeGreaterThan(0)
  })

  it('approves a print stopped before it printed anything, as a note, and the next print behind it (CG, 6 Dec)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'RS850', brief: '', seriesId: null, neededBy: null })
    // Job 167: stopped after 8 seconds, no filament. Job 168: the same plate, 32 minutes in.
    const a = await k.call('guma_inbox_add_print', { file_path: SAMPLE, source_ref: 'connect:h:167', ended_at: '2026-11-26T13:36:40-10:00', state: 'stopped', minutes: 0 })
    const b = await k.call('guma_inbox_add_print', { file_path: SAMPLE, source_ref: 'connect:h:168', ended_at: '2026-11-26T14:09:53-10:00', state: 'stopped', minutes: 32, spools: [{ name: 'PETG', grams: 2.5 }] })
    const [ra] = (await k.local.listInbox(k.ctx.shop.id)).filter((r) => r.id === a.inbox_id)
    const allFailed = Object.fromEntries((ra.objects ?? []).map((o) => [o.label, 'failed' as const]))
    await k.local.decideInbox(k.ctx.shop.id, a.inbox_id, { jobId, inspected: true, objects: allFailed, reason: 'Cancelled' })
    await k.local.decideInbox(k.ctx.shop.id, b.inbox_id, { jobId, inspected: true, objects: allFailed, reason: 'Adhesion' })

    const res = await approveInbox(k.ctx, k.local, [a.inbox_id, b.inbox_id])
    expect(res.map((r) => r.ok)).toEqual([true, true])
    expect(res[0]).toMatchObject({ runId: null })
    expect(res[0].said).toMatch(/stopped before it printed anything/)
    const d = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    // Only the print that ran is a print; the 8-second one is a note.
    expect(d.runs).toHaveLength(1)
    expect(d.runs[0].outcome).toBe('cancelled')
    expect(await k.local.listInbox(k.ctx.shop.id, 'new')).toHaveLength(0)
  })

  it('approves a print stopped in seconds that only primed the nozzle, as a note (CG, 21 Dec)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Hawaii Set', brief: '', seriesId: null, neededBy: null })
    // Job 196: stopped after 28 seconds, 0.2 g measured. Both round to nothing.
    const a = await k.call('guma_inbox_add_print', { file_path: SAMPLE, source_ref: 'connect:h:196', ended_at: '2026-12-09T13:21:55-10:00', state: 'stopped', minutes: 0, spools: [{ name: 'PLA', grams: 0.2 }] })
    const [ra] = (await k.local.listInbox(k.ctx.shop.id)).filter((r) => r.id === a.inbox_id)
    const allFailed = Object.fromEntries((ra.objects ?? []).map((o) => [o.label, 'failed' as const]))
    await k.local.decideInbox(k.ctx.shop.id, a.inbox_id, { jobId, inspected: true, objects: allFailed, reason: 'Cancelled' })

    const res = await approveInbox(k.ctx, k.local, [a.inbox_id])
    expect(res[0]).toMatchObject({ ok: true, runId: null })
    const d = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d.runs).toHaveLength(0)
    // The note says what the printer measured rather than "no filament".
    expect(d.events.some((e) => /Cancelled\)\. .*0\.2 g of filament/.test(e.body ?? ''))).toBe(true)
    expect(await k.local.listInbox(k.ctx.shop.id, 'new')).toHaveLength(0)
  })

  it('asks which machine ran a print sliced for a printer the shop does not have, and the plate remembers it (CG, 6 Dec)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Guahan', brief: '', seriesId: null, neededBy: null })
    const dir = mkdtempSync(join(tmpdir(), 'guma-machine-'))
    const path = join(dir, 'guahan_MK3S.gcode')
    writeFileSync(path, readFileSync(REEF, 'utf8').replace(/; printer_model = XL/, '; printer_model = MK3S').replace(/; printer_settings_id = .*/, ''))
    const r = await k.call('guma_inbox_add_print', { file_path: path, source_ref: 'connect:h:178', ended_at: '2026-12-03T16:49:01-10:00', state: 'finished', minutes: 122 })
    await k.local.decideInbox(k.ctx.shop.id, r.inbox_id, { jobId, inspected: true })
    const first = await approveInbox(k.ctx, k.local, [r.inbox_id])
    expect(first[0]).toMatchObject({ ok: false, needsMachine: { model: 'Prusa MK3' } })

    const machine = k.ctx.printerRows[0].id
    await k.local.decideInbox(k.ctx.shop.id, r.inbox_id, { jobId, inspected: true, printerId: machine })
    const again = await approveInbox(k.ctx, k.local, [r.inbox_id])
    expect(again[0].ok).toBe(true)
    const d = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(d.runs).toHaveLength(1)
    expect(d.runs[0].printerId).toBe(machine)
  })

  it('keeps the printer camera photo with a print, and with the print once approved (CG, 25 Nov)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Maui', brief: '', seriesId: null, neededBy: null })
    const r = await k.call('guma_inbox_add_print', { file_path: SAMPLE, source_ref: 'connect:h:142', ended_at: '2026-11-12T19:22:00-10:00', state: 'finished', minutes: 71 })
    const dir = mkdtempSync(join(tmpdir(), 'guma-photo-'))
    // The smallest valid JPEG header is enough: Guma keeps bytes, it does not decode them.
    const jpg = join(dir, 'guma-snapshot-hatsa-142-last.jpg')
    writeFileSync(jpg, Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'))
    const added = await k.call('guma_inbox_add_photo', { source_ref: 'connect:h:142', file_path: jpg, taken_at: '2026-11-12T19:22:23-10:00' })
    expect(added).toMatchObject({ inbox_id: r.inbox_id, kind: 'camera_last' })
    // Again: replaces, never two of a kind.
    await k.call('guma_inbox_add_photo', { source_ref: 'connect:h:142', file_path: jpg })
    const pics = await k.local.inboxPictures(k.ctx.shop.id, r.inbox_id)
    expect(pics.photos).toHaveLength(1)
    expect(pics.photos[0].data).toMatch(/^data:image\/jpeg;base64,\/9j\//)
    // The plate picture comes from the kept file, no download.
    expect(pics.plate).toMatch(/^data:image\/png;base64,/)

    const txt = join(dir, 'notes.txt')
    writeFileSync(txt, 'hello')
    await expect(k.call('guma_inbox_add_photo', { source_ref: 'connect:h:142', file_path: txt })).rejects.toThrow(/jpg, .png or .webp/)
    await expect(k.call('guma_inbox_add_photo', { source_ref: 'connect:h:999', file_path: jpg })).rejects.toThrow(/No print/)

    await k.local.decideInbox(k.ctx.shop.id, r.inbox_id, { jobId, inspected: true })
    const res = await approveInbox(k.ctx, k.local, [r.inbox_id])
    expect(await k.local.runPhotoRefs(k.ctx.shop.id, jobId)).toEqual({ [res[0].runId!]: r.inbox_id })
  })

  it('keeps a photo with a print recorded before the Inbox, on its plate, without touching the print (CG, 27 Nov)', async () => {
    const k = await setup()
    const { addPrinterLogPrint, sendBackToInbox } = await import('../printInbox')
    const { recordConnectPrint, importPlateFile } = await import('../plateSync')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'RS850', brief: '', seriesId: null, neededBy: null })
    const asm = await k.local.saveAssembly(k.ctx.shop.id, jobId, { name: 'Boat', needs: [] })
    const bytes = readFileSync(REEF)
    const file = { name: 'reef-buoy_prusa.gcode', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), text: async () => bytes.toString('utf8') }
    const plate = await importPlateFile(k.ctx, jobId, file, null, k.local)
    const rec = await recordConnectPrint(k.ctx, jobId, plate.importId, { printedOn: '2026-11-22', minutes: 25, outcome: 'success', assemblyId: asm }, k.local)
    const before = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    const made = await k.local.listMadeItems(k.ctx.shop.id, jobId)

    const dir = mkdtempSync(join(tmpdir(), 'guma-photo-'))
    const jpg = join(dir, 'guma-snapshot-hatsa-161-last.jpg')
    writeFileSync(jpg, Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'))
    await expect(k.call('guma_inbox_add_photo', { print_id: rec.runId, file_path: jpg })).rejects.toThrow(/job_id/)
    const added = await k.call('guma_inbox_add_photo', { job_id: jobId, print_id: rec.runId, source_ref: 'connect:h:161', file_path: jpg, taken_at: '2026-11-22T13:47:00-10:00' })
    expect(added).toMatchObject({ made_a_record_for_it: true, kind: 'camera_last' })
    // On the plate now, and the print, its copies and its pieces untouched.
    expect(await k.local.runPhotoRefs(k.ctx.shop.id, jobId)).toEqual({ [rec.runId!]: added.inbox_id })
    const after = await k.local.loadProjectDetail(k.ctx.shop.id, jobId)
    expect(after.runs).toEqual(before.runs)
    expect(after.parts.map((p) => p.copyStates)).toEqual(before.parts.map((p) => p.copyStates))
    expect(await k.local.listMadeItems(k.ctx.shop.id, jobId)).toEqual(made)
    // Never waiting to be checked: it was approved when it was recorded.
    expect(await k.local.listInbox(k.ctx.shop.id, 'new')).toHaveLength(0)
    expect((await k.local.listInbox(k.ctx.shop.id, 'all'))[0]).toMatchObject({ status: 'approved', runId: rec.runId, sourceRef: 'connect:h:161' })

    // Again: the same record, the photo replaced.
    const again = await k.call('guma_inbox_add_photo', { job_id: jobId, print_id: rec.runId, file_path: jpg })
    expect(again).toMatchObject({ inbox_id: added.inbox_id, made_a_record_for_it: false })
    expect((await k.local.inboxPictures(k.ctx.shop.id, added.inbox_id)).photos).toHaveLength(1)

    // Syncing that printer job later finds it rather than adding it twice.
    const log = await addPrinterLogPrint(k.ctx, k.local, file, { sourceRef: 'connect:h:161', printerId: null, startedAt: null, endedAt: '2026-11-22T13:47:00-10:00', state: 'finished', minutes: 25, facts: {} } as any)
    expect(log.existed).toBe(true)
    expect(await k.local.listInbox(k.ctx.shop.id, 'all')).toHaveLength(1)

    // A job number already used by another print is refused.
    const rec2 = await recordConnectPrint(k.ctx, jobId, plate.importId, { printedOn: '2026-11-23', minutes: 25, outcome: 'success' }, k.local)
    await expect(k.call('guma_inbox_add_photo', { job_id: jobId, print_id: rec2.runId, source_ref: 'connect:h:161', file_path: jpg })).rejects.toThrow(/already a different print/)

    // Sent back to the Inbox later, the photo goes with it.
    await sendBackToInbox(k.ctx, k.local, jobId, [rec.runId!])
    const back = (await k.local.listInbox(k.ctx.shop.id, 'new'))[0]
    expect(back.id).toBe(added.inbox_id)
    expect((await k.local.inboxPictures(k.ctx.shop.id, back.id)).photos).toHaveLength(1)
  })

  it('sends the good pieces to the Shelf, and a second print of the same thing joins that product (CG, 25 Nov)', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Kauai BathyTopo', brief: '', seriesId: null, neededBy: null })
    const add = (n: number, day: string) =>
      k.call('guma_inbox_add_print', { file_path: REEF, source_ref: `connect:h:${n}`, ended_at: `${day}T16:05:00-10:00`, state: 'finished', minutes: 120 })
    const a = await add(144, '2026-11-13')
    const b = await add(145, '2026-11-15')
    const c = await add(146, '2026-11-15')
    // 144: a new product, named. Cap failed: it must not reach the Shelf.
    await k.local.decideInbox(k.ctx.shop.id, a.inbox_id, { jobId, inspected: true, objects: { Cap: 'failed' }, reason: 'Quality', place: { kind: 'shelf', productId: null, name: 'Kauai magnet' } })
    // 145: "a new product" again, same name in another case: joins it.
    await k.local.decideInbox(k.ctx.shop.id, b.inbox_id, { jobId, inspected: true, place: { kind: 'shelf', productId: null, name: ' kauai MAGNET ' } })
    // 146: kept.
    await k.local.decideInbox(k.ctx.shop.id, c.inbox_id, { jobId, inspected: true, place: { kind: 'kept' } })
    const res = await approveInbox(k.ctx, k.local, [a.inbox_id, b.inbox_id, c.inbox_id])
    expect(res.map((r) => r.ok)).toEqual([true, true, true])
    expect(res[0].said).toMatch(/put on the Shelf/)
    expect(res[2].said).toMatch(/kept, not for sale/)

    const shelf = (await k.local.listShelf(k.ctx.shop.id)).filter((p: any) => !p.archived)
    expect(shelf.map((p: any) => p.name)).toEqual(['Kauai magnet'])
    const made = await k.local.listMadeItems(k.ctx.shop.id, jobId)
    // 144: two hulls shelved, the cap failed. 145: all three shelved. 146: three kept.
    expect(made.filter((m) => m.status === 'shelved')).toHaveLength(5)
    expect(made.filter((m) => m.status === 'failed').map((m) => m.label)).toEqual(['Cap'])
    expect(made.filter((m) => m.status === 'kept')).toHaveLength(3)
    // Two batches of the one product, made on the days the prints ended.
    expect(new Set(made.filter((m) => m.status === 'shelved').map((m) => m.batchId)).size).toBe(2)
  })

  it('names a new product after the first good piece when left blank', async () => {
    const k = await setup()
    const { approveInbox } = await import('../printInbox')
    const jobId = await k.local.createInHouseJob(k.ctx.shop.id, { title: 'Buoys', brief: '', seriesId: null, neededBy: null })
    const r = await k.call('guma_inbox_add_print', { file_path: REEF, source_ref: 'connect:h:1', ended_at: '2026-11-13T16:05:00-10:00', state: 'finished', minutes: 120 })
    await k.local.decideInbox(k.ctx.shop.id, r.inbox_id, { jobId, inspected: true, objects: { 'Hull shell': 'failed' }, reason: 'warped', place: { kind: 'shelf', productId: null, name: '' } })
    expect((await approveInbox(k.ctx, k.local, [r.inbox_id]))[0].ok).toBe(true)
    expect((await k.local.listShelf(k.ctx.shop.id)).map((p: any) => p.name)).toEqual(['Cap'])
  })

  it('files a project in a series', async () => {
    const k = await setup()
    const sid = (await k.call('guma_create_series', { name: 'BathyTopo' })).series_id
    expect(await k.call('guma_create_series', { name: 'bathytopo' })).toEqual({ series_id: sid, already_existed: true })
    const jobId = (await k.call('guma_create_inhouse', { title: 'Kauai' })).job_id
    expect((await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).facts.kind).toBe('inhouse')
    expect(await k.call('guma_list_series')).toEqual([{ id: sid, name: 'BathyTopo', parent_id: null }])
    await k.call('guma_set_series', { job_id: jobId, series_id: sid })
    expect((await k.local.loadProjectDetail(k.ctx.shop.id, jobId)).facts.seriesId).toBe(sid)
  })
})

describe('the catalog and Etsy drafts (CG, 17 Dec 2026)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guma-etsy-'))
  const png = (name: string, w: number, h: number) => {
    const b = Buffer.alloc(33)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b)
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(h, 20)
    const p = join(dir, name)
    writeFileSync(p, b)
    return p
  }
  const HERO = png('hero.png', 3000, 2000)
  const SECOND = png('second.png', 2400, 2400)
  const SMALL = png('small.png', 800, 600)

  /** A fake Etsy: records every call, answers what a draft flow asks. */
  async function etsyKit() {
    const k = await setup()
    const { setEtsyDepsForTests } = await import('./tools')
    const calls: { method: string; url: string; body: unknown }[] = []
    const secrets = new Map<string, string>([
      ['api_key', JSON.stringify({ keystring: 'ks1234567890', shared_secret: 'ss0987654321' })],
      ['tokens', JSON.stringify({ access_token: '9.accessAAAAAAAA', refresh_token: '9.refreshBBBBBBB', expires_at: Date.now() + 3_600_000, refresh_expires_at: Date.now() + 80 * 86_400_000 })],
    ])
    let nextImage = 500
    setEtsyDepsForTests({
      secrets: { get: async (n) => secrets.get(n) ?? null, set: async (n, v) => void secrets.set(n, v), remove: async (n) => void secrets.delete(n) },
      fetch: (async (url: string, init: RequestInit) => {
        const u = new URL(url)
        calls.push({ method: init.method ?? 'GET', url: u.pathname, body: init.body })
        const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
        if (init.method === 'POST' && u.pathname === '/v3/application/shops/42/listings') return ok({ listing_id: 1700000001, state: 'draft' }, 201)
        if (u.pathname.endsWith('/images')) return ok({ listing_image_id: nextImage++ }, 201)
        if (u.pathname === '/v3/application/listings/1700000001')
          return ok({ listing_id: 1700000001, state: 'draft', title: 'Old title', description: 'old', tags: ['maui'], price: { amount: 700, divisor: 100 }, quantity: 3, taxonomy_id: 1234, shipping_profile_id: 11, return_policy_id: 33, readiness_state_id: 22, who_made: 'i_did', when_made: '2020_2026', is_supply: false, url: 'https://www.etsy.com/listing/1700000001', images: [{ listing_image_id: 500, rank: 1 }] })
        if (u.pathname === '/v3/application/listings/1700000001/inventory' && (init.method ?? 'GET') === 'GET')
          return ok({ products: [{ sku: '', property_values: [], offerings: [{ price: { amount: 700, divisor: 100 }, quantity: 3, is_enabled: true }] }], price_on_property: [], quantity_on_property: [], sku_on_property: [] })
        if (u.pathname === '/v3/application/users/me') return ok({ user_id: 9, shop_id: 42 })
        if (u.pathname === '/v3/application/shops/42') return ok({ shop_name: 'OceaniaArtCreations' })
        if (u.pathname === '/v3/application/shops/42/shipping-profiles')
          return ok({ results: [
            { shipping_profile_id: 11, title: 'Default', origin_country_iso: 'US', profile_type: 'manual' },
            { shipping_profile_id: 12, title: 'USPS calculated', origin_country_iso: 'US', profile_type: 'calculated' },
          ] })
        if (u.pathname === '/v3/application/shops/42/readiness-state-definitions') return ok({ results: [{ readiness_state_id: 22, readiness_state: 'made_to_order', min_processing_days: 1, max_processing_days: 3 }] })
        if (u.pathname === '/v3/application/shops/42/policies/return') return ok({ results: [{ return_policy_id: 33, accepts_returns: true, return_deadline: 14 }] })
        if (init.method === 'PUT' || init.method === 'PATCH') return ok({ listing_id: 1700000001, state: 'draft' })
        return ok({ error: `fake Etsy has no ${init.method} ${u.pathname}` }, 404)
      }) as unknown as typeof fetch,
    })
    await k.local.saveEtsyConnection(k.ctx.shop.id, {
      etsy_shop_id: '42',
      etsy_shop_name: 'OceaniaArtCreations',
      etsy_user_id: '9',
      shipping_profiles: [
        { id: '11', title: 'Default', kind: 'manual' },
        { id: '12', title: 'USPS calculated', kind: 'calculated' },
      ],
    })
    await k.local.saveListingTexts(k.ctx.shop.id, { pacioos_ack: 'PacIOOS acknowledgement for this test.' })
    const { mergeTexts, requiredBlocks, withBlocks } = await import('../listing')
    const texts = mergeTexts((await k.local.loadListingTexts(k.ctx.shop.id)) as never)
    const made = await k.call('guma_product_upsert', {
      name: 'Maui hang magnet',
      listing_title: 'Maui – hang + magnet, 1:465k',
      tags: ['maui', 'bathymetry', 'fridge magnet'],
      has_magnets: true,
      etsy_taxonomy_id: '1234',
      etsy_shipping_profile_id: '11',
      etsy_readiness_state_id: '22',
      etsy_return_policy_id: '33',
      photos: [HERO, SECOND],
    })
    const id = made.id as string
    await k.call('guma_product_upsert', { product_id: id, description_md: withBlocks('A map of Maui you can hang.', requiredBlocks({ has_magnets: true, uses_copernicus: false }, texts)) })
    await k.local.saveBatch(k.ctx.shop.id, { productId: id, unitsMade: 3, unitCost: 2.07, madeOn: '2026-12-01' })
    await k.local.setProductEtsy(k.ctx.shop.id, id, { price: 7 })
    return { k, id, calls, done: () => setEtsyDepsForTests(null) }
  }

  it('publishes only when the draft on Etsy is what was approved; a listing gone from Etsy frees the product (23 Dec 2026)', async () => {
    const { k, id, done } = await etsyKit()
    try {
      const shop = k.ctx.shop.id
      const { approvalHash } = await import('../listing')
      const { publish, getListing } = await import('../etsy/listings')
      const { EtsyError } = await import('../etsy/client')
      await k.local.setProductEtsy(shop, id, { etsy_listing_id: '1700000001', etsy_state: 'draft' })
      const p = await k.local.loadProductListing(shop, id)
      await k.local.approveProductForPublishing(shop, id, approvalHash(p))
      const listing: Record<string, unknown> = { listing_id: 1700000001, state: 'draft', title: p.listing_title, description: String(p.description_md).replace(/'/g, '&#39;'), tags: [...p.tags].reverse(), price: { amount: 500, divisor: 100 }, quantity: 3 }
      const sent: string[] = []
      const client = { request: async (m: string) => (m === 'GET' ? listing : (sent.push(m), { state: 'active' })) }
      const d = { client, data: k.local, shopId: shop } as any
      await expect(publish(d, id)).rejects.toThrow(/price: Etsy has \$5\.00, you approved \$7\.00/)
      expect(sent).toEqual([])
      listing.price = { amount: 700, divisor: 100 }
      expect((await publish(d, id)).state).toBe('active')
      expect(sent).toEqual(['PATCH'])

      const gone = { ...d, client: { request: async () => { throw new EtsyError(404, 'not found') } } }
      await expect(getListing(gone, id)).rejects.toThrow(/can have a new draft/)
      expect(await k.local.loadProductListing(shop, id)).toMatchObject({ etsy_listing_id: null, etsy_state: 'none' })
    } finally {
      done()
    }
  })

  it('refuses tags and titles Etsy would refuse, and files that do not exist, saving nothing', async () => {
    const k = await setup()
    await expect(k.call('guma_product_upsert', { name: 'X', tags: Array.from({ length: 14 }, (_, i) => `t${i}`) })).rejects.toThrow(/14 tags/)
    await expect(k.call('guma_product_upsert', { name: 'X', tags: ['twenty-one characters'] })).rejects.toThrow(/21 characters/)
    await expect(k.call('guma_product_upsert', { name: 'X', listing_title: 'y'.repeat(141) })).rejects.toThrow(/141 characters/)
    await expect(k.call('guma_product_upsert', { name: 'X', photos: [join(dir, 'nope.jpg')] })).rejects.toThrow(/not found/)
    expect(await k.call('guma_products_list')).toEqual([])
  })

  it('takes no price from a model', async () => {
    const t = (await import('./tools')).toolsFor('write').find((x) => x.name === 'guma_product_upsert')!
    expect(Object.keys((t.inputSchema as any).properties)).not.toContain('price')
    expect(Object.keys((t.inputSchema as any).properties)).not.toContain('shipping_cost')
  })

  it('dry_run returns the exact draft payload and sends nothing to Etsy', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      const r = await k.call('guma_etsy_create_draft', { product_id: id, dry_run: true })
      expect(r.dry_run).toBe(true)
      expect(r.request.path).toBe('/v3/application/shops/42/listings')
      expect(r.request.body).toMatchObject({ quantity: 3, price: 7, who_made: 'i_did', taxonomy_id: 1234, shipping_profile_id: 11, readiness_state_id: 22, return_policy_id: 33 })
      expect(r.then_uploads.photos_in_order.map((p: any) => p.path)).toEqual([HERO, SECOND])
      expect(calls).toEqual([])
      expect((await k.local.loadProductListing(k.ctx.shop.id, id)).etsy_listing_id).toBeNull()
    } finally {
      done()
    }
  })

  it('creates one draft, uploads photos hero first, logs every call, and refuses a second create', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      const r = await k.call('guma_etsy_create_draft', { product_id: id })
      expect(r.listing_id).toBe('1700000001')
      const create = calls.find((c) => c.url.endsWith('/shops/42/listings'))!
      const sent = new URLSearchParams(String(create.body))
      expect(sent.get('who_made')).toBe('i_did')
      expect(sent.get('state')).toBeNull()
      expect(sent.get('tags')).toBe('maui,bathymetry,fridge magnet')
      const ranks = calls.filter((c) => c.url.endsWith('/images')).map((c) => (c.body as FormData).get('rank'))
      expect(ranks).toEqual(['1', '2'])
      const p = await k.local.loadProductListing(k.ctx.shop.id, id)
      expect(p.etsy_listing_id).toBe('1700000001')
      expect(p.etsy_state).toBe('draft')
      const log = await k.local.listProductEvents(k.ctx.shop.id, id)
      expect(log.filter((e) => e.result === 'ok')).toHaveLength(3)
      expect(log.every((e) => e.tool === 'guma_etsy_create_draft')).toBe(true)
      await expect(k.call('guma_etsy_create_draft', { product_id: id })).rejects.toThrow(/already has Etsy listing 1700000001.*guma_etsy_update_draft/)
      expect(calls.filter((c) => c.url.endsWith('/shops/42/listings'))).toHaveLength(1)
    } finally {
      done()
    }
  })

  it('refuses a draft whose description lacks a required block, and says which, before calling Etsy', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      await k.call('guma_product_upsert', { product_id: id, description_md: 'Just a magnet.' })
      await expect(k.call('guma_etsy_create_draft', { product_id: id })).rejects.toThrow(/Magnet safety warning/)
      await k.call('guma_product_upsert', { product_id: id, photos: [SMALL] })
      expect(calls).toEqual([])
      expect((await k.local.listProductEvents(k.ctx.shop.id, id))[0]!.result).toBe('refused')
    } finally {
      done()
    }
  })

  it('updates a draft with a before/after diff: text by PATCH, price and quantity by the inventory call', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      await k.call('guma_etsy_create_draft', { product_id: id })
      calls.length = 0
      await k.call('guma_product_upsert', { product_id: id, listing_title: 'Maui hang magnet, 1:465k' })
      const r = await k.call('guma_etsy_update_draft', { product_id: id })
      expect(r.diff.find((c: any) => c.field === 'title')).toEqual({ field: 'title', before: 'Old title', after: 'Maui hang magnet, 1:465k' })
      expect(calls.some((c) => c.method === 'PATCH')).toBe(true)
      expect(calls.some((c) => c.method === 'PUT')).toBe(false) // price 7, quantity 3: unchanged
      const patch = new URLSearchParams(String(calls.find((c) => c.method === 'PATCH')!.body))
      expect(patch.get('state')).toBeNull()
    } finally {
      done()
    }
  })

  it('sends the parcel only with a calculated shipping profile, in g and mm, and shows it in the dry run (CG, 18 Dec 2026)', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      const manual = await k.call('guma_etsy_create_draft', { product_id: id, dry_run: true })
      expect(Object.keys(manual.request.body).filter((x) => x.startsWith('item_'))).toEqual([])
      await k.call('guma_product_upsert', { product_id: id, etsy_shipping_profile_id: '12', weight_packed_g: 140, package_mm: [180, 130, 40], size_mm: [161, 109, 22] })
      const r = await k.call('guma_etsy_create_draft', { product_id: id, dry_run: true })
      expect(r.request.body).toMatchObject({ shipping_profile_id: 12, item_weight: 140, item_weight_unit: 'g', item_length: 180, item_width: 130, item_height: 40, item_dimensions_unit: 'mm' })
      expect(calls).toEqual([])
      await k.call('guma_etsy_create_draft', { product_id: id })
      const sent = new URLSearchParams(String(calls.find((c) => c.url.endsWith('/shops/42/listings'))!.body))
      expect([sent.get('item_weight'), sent.get('item_weight_unit'), sent.get('item_length'), sent.get('item_dimensions_unit')]).toEqual(['140', 'g', '180', 'mm'])
    } finally {
      done()
    }
  })

  it('refuses a calculated-shipping draft missing the packed weight or any box side, naming each, before calling Etsy', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      await k.call('guma_product_upsert', { product_id: id, etsy_shipping_profile_id: '12', size_mm: [161, 109, 22] })
      const err = await k.call('guma_etsy_create_draft', { product_id: id, dry_run: true }).catch((e: Error) => e.message)
      expect(err).toMatch(/calculated shipping/)
      expect(err).toMatch(/weight_packed_g/)
      expect(err).toMatch(/package length.*package width.*package height/)
      await k.call('guma_product_upsert', { product_id: id, weight_packed_g: 140 })
      await expect(k.call('guma_etsy_create_draft', { product_id: id })).rejects.toThrow(/Missing: package length/)
      expect(calls).toEqual([])
      const view = await k.call('guma_product_get', { product_id: id })
      expect(view.shipping_profile_kind).toBe('calculated')
      expect(view.ready_for_etsy).toBe(false)
      await expect(k.call('guma_product_upsert', { product_id: id, package_mm: [180, 0, 40] })).rejects.toThrow(/package_mm/)
    } finally {
      done()
    }
  })

  it('reads the profiles again when the saved one does not say whether it is calculated', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      await k.local.saveEtsyConnection(k.ctx.shop.id, { shipping_profiles: [{ id: '11', title: 'Default' }, { id: '12', title: 'USPS' }] })
      await k.call('guma_product_upsert', { product_id: id, etsy_shipping_profile_id: '12' })
      expect((await k.call('guma_product_get', { product_id: id })).problems.join(' ')).toMatch(/does not know whether shipping profile 12/)
      await expect(k.call('guma_etsy_create_draft', { product_id: id, dry_run: true })).rejects.toThrow(/calculated shipping.*Missing/)
      expect(calls.map((c) => c.method)).toEqual(calls.map(() => 'GET'))
      expect(calls.some((c) => c.url.endsWith('/shipping-profiles'))).toBe(true)
      const conn = await k.local.loadEtsyConnection(k.ctx.shop.id)
      expect(conn!.shipping_profiles.find((x) => x.id === '12')!.kind).toBe('calculated')
    } finally {
      done()
    }
  })

  it('updates the parcel on a calculated-shipping draft through the listing PATCH', async () => {
    const { k, id, calls, done } = await etsyKit()
    try {
      await k.call('guma_product_upsert', { product_id: id, etsy_shipping_profile_id: '12', weight_packed_g: 140, package_mm: [180, 130, 40] })
      await k.call('guma_etsy_create_draft', { product_id: id })
      calls.length = 0
      const dry = await k.call('guma_etsy_update_draft', { product_id: id, dry_run: true })
      expect(dry.diff.find((c: any) => c.field === 'item_weight')).toEqual({ field: 'item_weight', before: null, after: 140 })
      expect(dry.requests[0].body).toMatchObject({ item_weight_unit: 'g', item_height: 40, item_dimensions_unit: 'mm' })
      await k.call('guma_etsy_update_draft', { product_id: id })
      const patch = new URLSearchParams(String(calls.find((c) => c.method === 'PATCH')!.body))
      expect([patch.get('item_weight'), patch.get('item_width'), patch.get('item_dimensions_unit')]).toEqual(['140', '130', 'mm'])
    } finally {
      done()
    }
  })

  it('reads a listing back and syncs its state', async () => {
    const { k, id, done } = await etsyKit()
    try {
      await k.call('guma_etsy_create_draft', { product_id: id })
      const r = await k.call('guma_etsy_get_listing', { product_id: id })
      expect(r).toMatchObject({ listing_id: '1700000001', state: 'draft', price: 7, url: 'https://www.etsy.com/listing/1700000001' })
    } finally {
      done()
    }
  })

  it('checks a typed price against the engine\'s cost of one piece and Etsy\'s cut, and stores the working as price_basis', async () => {
    const { k, id, done } = await etsyKit()
    try {
      await k.local.saveChannel(k.ctx.shop.id, { name: 'Etsy', feePct: 9.5, feeFlat: 0.45 })
      await k.call('guma_product_upsert', { product_id: id, material_id: k.materialId, printer_id: k.printerId, grams_per_unit: 15, print_hours_per_unit: 1.5, finishing_hours_per_unit: 0.25 })
      const r = await k.call('guma_product_price', { product_id: id })
      const { productMargin } = await import('../productPrice')
      const { toRateSet } = await import('../data.types')
      const same = productMargin({
        price: 7,
        inputs: { grams_per_unit: 15, print_hours_per_unit: 1.5, finishing_hours_per_unit: 0.25 },
        rates: toRateSet(k.ctx.rateCard, k.ctx.shop),
        material: k.ctx.materials[0]!,
        printer: k.ctx.printers[0]!,
        channel: { id: 'x', name: 'Etsy', feePct: 9.5, feeFlat: 0.45 },
      })
      expect(r.cost_per_piece).toBe(same.cost_per_piece)
      expect(r.fee).toBe(1.12) // 9.5% of 7 = 0.665, + 0.45
      expect(r.kept).toBe(5.88)
      expect(r.margin).toBe(Math.round((5.88 - r.cost_per_piece) * 100) / 100)
      expect(r.cost_lines.map((l: any) => l.label)).toContain('Your hands-on time')
      const p = await k.local.loadProductListing(k.ctx.shop.id, id)
      expect(p.price).toBe(7) // the person's price, untouched
      expect((p.price_basis as any).kept).toBe(5.88)
      expect((await k.local.listProductEvents(k.ctx.shop.id, id))[0]!.tool).toBe('guma_product_price')
    } finally {
      done()
    }
  })

  it('flags a price below cost rather than changing it', async () => {
    const { k, id, done } = await etsyKit()
    try {
      await k.call('guma_product_upsert', { product_id: id, material_id: k.materialId, printer_id: k.printerId, grams_per_unit: 200, print_hours_per_unit: 10, finishing_hours_per_unit: 1 })
      const r = await k.call('guma_product_price', { product_id: id })
      expect(r.below_cost).toBe(true)
      expect(r.note).toMatch(/below what one piece costs/)
      expect((await k.local.loadProductListing(k.ctx.shop.id, id)).price).toBe(7)
    } finally {
      done()
    }
  })

  it('shows the connection without any key or token', async () => {
    const { k, done } = await etsyKit()
    try {
      const s = await k.call('guma_etsy_status')
      expect(s).toMatchObject({ connected: true, shop_name: 'OceaniaArtCreations', shop_id: '42' })
      expect(JSON.stringify(s)).not.toMatch(/ks1234567890|ss0987654321|accessAAAAAAAA|refreshBBBBBBB/)
    } finally {
      done()
    }
  })
})

// @vitest-environment jsdom
/**
 * In-house by family, as a person uses it (Chach, 23 Dec 2026): the list of
 * what is already there is checked before anything is filed, a print cannot
 * be approved without its size and color, and placing a piece is what makes
 * the family done.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const { DatabaseSync } = (await import(/* @vite-ignore */ ['node', 'sqlite'].join(':'))) as {
  DatabaseSync: new (path: string) => any
}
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
    path: 'sqlite:guma.db',
    sqlite,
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
afterEach(cleanup)

const money = (n: number) => `$${n.toFixed(2)}`

async function shop() {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  await data.setupShop({
    shop: { name: 'Shop', currency: 'USD', locale: 'en-US', paper: 'letter', tax_label: 'Tax', tax_pct: 0, state: '', quote_valid_days: 30, lead_days: 10, electricity_rate_kwh: 0.32 },
    rates: { design_hourly: 85, finishing_hourly: 55, rush_pct: 35, minimum_order: 85, deposit_pct: 50, deposit_when: 'design', deposit_waive_below: 150, material_markup: 2, revisions_incl: 2, revision_hourly: 85 },
    printer: { name: 'Prusa XL', model: 'XL 5T', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.02 }],
    fullName: 'Anke Roth',
  } as never)
  const ctx = await data.loadShopContext()
  const blue = await data.saveColor(ctx.shop.id, null, { name: 'Blue' })
  const print = async (jobId: string, labels: string[], failed = false) => {
    const n = currentDb.sqlite.prepare('select count(*) n from print_runs').get().n
    currentDb.sqlite.prepare('insert into print_runs (id, shop_id, job_id, printer_id, started_at, outcome) values (?, ?, ?, ?, ?, ?)')
      .run(`run${n}`, ctx.shop.id, jobId, ctx.printers[0].id, '2026-12-20', failed ? 'failed' : 'success')
    await data.recordMadeItems(ctx.shop.id, jobId, `run${n}`, labels.map((label) => ({ sectionId: null, label, grams: 10, unitCost: 2, failed })))
  }
  const page = async () => {
    const { default: InHouse } = await import('./InHouse')
    render(<MemoryRouter><InHouse ctx={ctx} money={money} /></MemoryRouter>)
    return userEvent.setup()
  }
  return { data, ctx, blue, print, page }
}

it('sorts a project only when told, then places its pieces on the Shelf', async () => {
  const { data, ctx, print, page } = await shop()
  const job = await data.createInHouseJob(ctx.shop.id, { title: 'Maui BathyTopo' })
  await print(job, ['Maui_HANG-MAGNET_1-465k'])
  await print(job, ['Maui_HANG-MAGNET_1-465k'])
  await print(job, ['Maui_HANG-MAGNET_1-465k'], true)
  const before = JSON.stringify(currentDb.sqlite.prepare('select * from made_items order by id').all())
  const user = await page()

  await screen.findByText('1 project to sort.')
  await user.click(screen.getByRole('button', { name: 'Check the list' }))
  const card = within(await screen.findByTestId(`sort-${job}`))
  expect(card.getByText('2 good · 1 failed')).toBeDefined()
  expect((card.getByLabelText(/^Where Maui/) as HTMLSelectElement).value, 'a guess is offered, not filled in').toBe('')
  expect((card.getByRole('button', { name: 'Save these' }) as HTMLButtonElement).disabled).toBe(true)
  await user.click(card.getByRole('button', { name: 'use it' }))
  expect(JSON.stringify(currentDb.sqlite.prepare('select * from made_items order by id').all()), 'nothing is written before Save').toBe(before)
  await user.click(card.getByRole('button', { name: /Blue/ }))
  await user.click(card.getByRole('button', { name: 'Save these' }))

  const fam = await screen.findByRole('button', { name: /^▸?\s*Maui$/ })
  expect(within(fam.closest('tr')!).getByText('2 not placed yet')).toBeDefined()
  await user.click(fam)
  await user.click(await screen.findByRole('button', { name: /Hang-magnet/ }))
  await user.click(await screen.findByRole('button', { name: 'Put on the Shelf' }))
  await waitFor(() => expect(within(fam.closest('tr')!).getByText('✓ All placed')).toBeDefined())
  const [p] = await data.listShelf(ctx.shop.id)
  expect(p.batches).toMatchObject([{ units_made: 2, unit_cost: 2 }])
})

it('leaves a piece that only ever failed out of the guesses', async () => {
  const { data, ctx, print, page } = await shop()
  const job = await data.createInHouseJob(ctx.shop.id, { title: 'Archipelago' })
  await print(job, ['Oahu_HANG_1-465k', 'Molokai_HANG_1-465k'])
  await print(job, ['Whale magnet'], true)
  const user = await page()
  await user.click(await screen.findByRole('button', { name: 'Check the list' }))
  const card = within(await screen.findByTestId(`sort-${job}`))
  await user.click(card.getByRole('button', { name: 'Use the 2 guesses' }))
  expect((card.getByLabelText('Where Whale magnet goes') as HTMLSelectElement).value).toBe('')
  await user.click(card.getByRole('button', { name: 'Save these' }))
  await waitFor(async () => expect((await data.listFamilies(ctx.shop.id)).map((f) => f.name).sort()).toEqual(['Molokai', 'Oahu']))
})

it('keeps a one-off build as a project with its stage', async () => {
  const { data, ctx, page } = await shop()
  const job = await data.createInHouseJob(ctx.shop.id, { title: 'RS850' })
  const user = await page()
  await user.click(await screen.findByRole('button', { name: 'Check the list' }))
  await user.click(within(await screen.findByTestId(`sort-${job}`)).getByRole('button', { name: /one-off build/ }))
  const row = (await screen.findByRole('link', { name: 'RS850' })).closest('tr')!
  expect(within(row).getByText('Working')).toBeDefined()
  expect(screen.queryByText(/to sort/)).toBeNull()
})

it('approves a family print only with its size and color, and counts it there', async () => {
  const { data, ctx, blue } = await shop()
  const making = await import('../lib/making')
  const inbox = await import('../lib/printInbox')
  const s = ctx.shop.id
  const { familyId, jobId } = await making.startFamily(s, data, 'Maui', null)
  const line = await making.addLine(s, data, { id: familyId, name: 'Maui' }, { layout: 'Hang + magnet', scale: '1:465k' })
  const payload = {
    fileName: 'maui.gcode', kind: 'gcode', notes: [], printerModel: 'XL 5T', printerId: ctx.printers[0].id, materialId: ctx.materials[0].id, materialText: 'PLA', estMinutes: 60, estGrams: 20, layerHeightMm: 0.2, thumbnail: null, progress: null,
    sections: [{ label: 'Maui HANG 1-465k', qty: 1, estGrams: 20, estMinutes: 60, material: null }],
  }
  const fileId = await data.saveInboxFile(s, 'maui.gcode', 'abc', JSON.stringify(payload), JSON.stringify({ sections: payload.sections, estMinutes: 60, estGrams: 20, materialText: 'PLA' }))
  const decision = { jobId, inspected: true, objects: { 'Maui HANG 1-465k': 'good' as const } }
  const { id } = await data.addInboxItem(s, {
    sourceRef: 'connect:x:1', printerId: ctx.printers[0].id, fileId, fileName: 'maui.gcode', startedAt: null, endedAt: '2026-12-20T10:00:00-10:00',
    state: 'finished', minutes: 60, facts: {}, suggestedJobId: null, suggestReason: null, decision,
  })
  expect((await inbox.approveInbox(ctx, data, [id]))[0].said).toMatch(/which size and layout/)
  await data.decideInbox(s, id, { ...decision, lines: { 'Maui HANG 1-465k': line } })
  expect((await inbox.approveInbox(ctx, data, [id]))[0].said).toMatch(/Pick the color/)
  await data.decideInbox(s, id, { ...decision, lines: { 'Maui HANG 1-465k': line }, colorId: blue, place: { kind: 'shelf', productId: null } })
  expect((await inbox.approveInbox(ctx, data, [id]))[0]).toMatchObject({ ok: true, said: expect.any(String) })
  const [p] = await data.listShelf(s)
  expect(p).toMatchObject({ id: line, batches: [{ units_made: 1, color_id: blue }] })
})

it('asks for the size and color in Prints to check, offering a guess', async () => {
  const { data, ctx } = await shop()
  const making = await import('../lib/making')
  const s = ctx.shop.id
  const { familyId } = await making.startFamily(s, data, 'Maui', null)
  const line = await making.addLine(s, data, { id: familyId, name: 'Maui' }, { layout: 'Hang + magnet', scale: '1:465k' })
  const summary = JSON.stringify({ sections: [{ label: 'Maui HANG-MAGNET 1-465k', qty: 1, estGrams: 20 }], estMinutes: 60, estGrams: 20, materialText: 'PLA' })
  const fileId = await data.saveInboxFile(s, 'maui.gcode', 'abc', '{}', summary)
  const { id } = await data.addInboxItem(s, {
    sourceRef: 'connect:x:1', printerId: null, fileId, fileName: 'maui.gcode', startedAt: null, endedAt: '2026-12-20T10:00:00-10:00',
    state: 'finished', minutes: 60, facts: {}, suggestedJobId: null, suggestReason: null, decision: {},
  })
  const { PrintsToCheck } = await import('./PrintsToCheck')
  render(<MemoryRouter><PrintsToCheck ctx={ctx} /></MemoryRouter>)
  const user = userEvent.setup()
  const card = within(await screen.findByTestId(`inbox-${id}`))
  await waitFor(() => expect(card.getByRole('option', { name: 'Maui' })).toBeDefined())
  await user.selectOptions(card.getByLabelText('Project'), 'Maui')
  await user.click(await card.findByRole('button', { name: /all came off clean/i }))
  const size = (await card.findByLabelText(/^Size and layout of/)) as HTMLSelectElement
  expect(size.value).toBe('')
  const approve = card.getByRole('button', { name: 'Approve' }) as HTMLButtonElement
  expect(approve.disabled).toBe(true)
  await user.click(card.getByRole('button', { name: 'use it' }))
  await waitFor(() => expect((card.getByLabelText(/^Size and layout of/) as HTMLSelectElement).value).toBe(line))
  await user.click(card.getByRole('button', { name: /^Blue$/ }))
  await waitFor(() => expect(approve.disabled).toBe(false))
})

it('shows a family project with no stages, and gives them back when asked', async () => {
  const { data, ctx } = await shop()
  const making = await import('../lib/making')
  const { jobId } = await making.startFamily(ctx.shop.id, data, 'Maui', null)
  const { default: Project } = await import('../screens/Project')
  const { Routes, Route } = await import('react-router-dom')
  render(
    <MemoryRouter initialEntries={[`/project/${jobId}`]}>
      <Routes><Route path="/project/:jobId" element={<Project ctx={ctx} />} /></Routes>
    </MemoryRouter>,
  )
  const user = userEvent.setup()
  await screen.findByText('This goes by family, with no stages.')
  expect(screen.queryByRole('button', { name: /^move to/i })).toBeNull()
  expect(screen.queryByRole('region', { name: /where this project is/i })).toBeNull()
  await user.click(screen.getByRole('button', { name: /give it stages/ }))
  await screen.findByRole('region', { name: /where this project is/i })
})

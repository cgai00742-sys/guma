// @vitest-environment jsdom
/**
 * Prints to check names a print by its plate, not its file (CG, 22 Dec 2026:
 * a 3MF reused for its settings keeps the old name, so job 196 read 1-450k
 * over a 1:740k plate and was filed under a 1:900k project).
 */
import { beforeEach, expect, it, vi } from 'vitest'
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

const SHOP = {
  name: 'Werkstatt Drei', currency: 'EUR', locale: 'de-DE', paper: 'a4', tax_label: 'MwSt.',
  tax_pct: 19, state: '', quote_valid_days: 30, lead_days: 10, electricity_rate_kwh: 0.32,
}
const RATES = {
  design_hourly: 85, finishing_hourly: 55, rush_pct: 35, minimum_order: 85, deposit_pct: 50,
  deposit_when: 'design', deposit_waive_below: 150, material_markup: 2, revisions_incl: 2,
  revision_hourly: 85,
}

beforeEach(() => {
  cleanup()
  // jsdom has no showModal, and the list view opens its field guide the
  // first time; see Jobs.guide.render.test.tsx.
  const proto = window.HTMLDialogElement?.prototype
  if (proto) {
    proto.showModal = function (this: HTMLDialogElement) {
      this.open = true
    }
    proto.close = function (this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    }
  }
})


it('names the print by its plate, warns on the wrong size, and starts the right project', async () => {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  const shopId = await data.setupShop({
    shop: SHOP,
    rates: RATES,
    printer: { name: 'Prusa XL', model: 'XL 5T', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.095 }],
    fullName: 'Anke Roth',
  } as never)
  const ctx = await data.loadShopContext()
  const wrong = await data.createInHouseJob(shopId, { title: 'Hawai’i Set 1:900k' })
  const fileName = 'Hawaiʻi_PLATE-PROJECT_1-450k_0.6n_0.15mm_PLA_XLIS_7h46m.bgcode'
  const summary = JSON.stringify({ sections: [{ label: 'Hawaiʻi PLATE 1-740k', qty: 1, estGrams: 90 }], estMinutes: 466, estGrams: 90, materialText: 'PLA' })
  const fileId = await data.saveInboxFile(shopId, fileName, 'abc', '{}', summary)
  const add = (n: number, jobId: string | null) =>
    data.addInboxItem(shopId, {
      sourceRef: `connect:x:${n}`, printerId: null, fileId, fileName, startedAt: null, endedAt: `2026-12-09T1${n}:00:00-10:00`,
      state: 'finished', minutes: 466, facts: { job: n }, suggestedJobId: null, suggestReason: null, decision: { jobId },
    })
  const first = await add(1, wrong)
  const second = await add(2, null)

  const { PrintsToCheck } = await import('./PrintsToCheck')
  render(
    <MemoryRouter>
      <PrintsToCheck ctx={ctx} />
    </MemoryRouter>,
  )
  const user = userEvent.setup()
  const card = within(await screen.findByTestId(`inbox-${first.id}`))
  expect(card.getAllByText('Hawaiʻi PLATE 1:740k').length).toBeGreaterThan(0)
  expect(card.getByText(/the file name says 1:450k, the plate is 1:740k/)).toBeDefined()
  expect(card.getByText(/This plate is 1:740k, but Hawai’i Set 1:900k is 1:900k/)).toBeDefined()

  await user.click(card.getByRole('button', { name: 'Start Hawai’i Set 1:740k…' }))
  expect((card.getByLabelText('New project name') as HTMLInputElement).value).toBe('Hawai’i Set 1:740k')
  await user.click(card.getByRole('button', { name: 'Start it' }))

  // The first print moves there, and the other one like it is guessed there.
  await waitFor(() => expect(card.queryByText(/This plate is 1:740k, but/)).toBeNull())
  const other = within(screen.getByTestId(`inbox-${second.id}`))
  expect(await other.findByRole('button', { name: 'use Hawai’i Set 1:740k' })).toBeDefined()
  expect(screen.getByText(/1 other print looks like Hawai’i Set 1:740k/)).toBeDefined()
})

it('measures prints kept before Guma read sizes, and shows each piece\'s', async () => {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  const { packFile } = await import('../lib/sliceFile')
  const shopId = await data.setupShop({
    shop: SHOP,
    rates: RATES,
    printer: { name: 'Prusa XL', model: 'XL 5T', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.095 }],
    fullName: 'Anke Roth',
  } as never)
  const ctx = await data.loadShopContext()
  const fileName = 'maui-top_prusa-xl.bgcode'
  const sections = [{ label: 'Maui LAND STANDALONE 3x', qty: 1, estMinutes: 454, estGrams: 73, material: 'PLA' }]
  const file = await packFile(new Uint8Array(readFileSync(join(here, '../../samples', fileName))))
  const fileId = await data.saveInboxFile(shopId, fileName, 'abc', JSON.stringify({ file, fileName, sections }), JSON.stringify({ sections, estGrams: 73 }))
  const { id } = await data.addInboxItem(shopId, {
    sourceRef: 'connect:x:1', printerId: null, fileId, fileName, startedAt: null, endedAt: '2026-12-09T10:00:00-10:00',
    state: 'finished', minutes: 454, facts: { job: 1 }, suggestedJobId: null, suggestReason: null,
  })
  const { PrintsToCheck } = await import('./PrintsToCheck')
  render(
    <MemoryRouter>
      <PrintsToCheck ctx={ctx} />
    </MemoryRouter>,
  )
  const card = within(await screen.findByTestId(`inbox-${id}`))
  expect(await card.findByText(/^\d+ mm across$/)).toBeDefined()
  // Kept, so the file is not opened again next time.
  const [row] = await data.listInbox(shopId)
  expect(row.objects![0].sizes).toHaveLength(1)
  expect(row.estGrams).toBeNull()
})

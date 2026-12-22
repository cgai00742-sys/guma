// @vitest-environment jsdom
/**
 * A piece says its real size on its project, read once from the plate's
 * kept file (Chach, 22 Dec 2026) -- through the real Inbox, database and page.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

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


it('shows a piece\'s size where it was made and under its print, and reads the file once', async () => {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  const { addPrinterLogPrint, approveInbox } = await import('../lib/printInbox')
  const shopId = await data.setupShop({
    shop: SHOP,
    rates: RATES,
    printer: { name: 'Prusa XL', model: 'Prusa XL', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.095 }],
    fullName: 'Anke Roth',
  } as never)
  const ctx = await data.loadShopContext()
  const jobId = await data.createInHouseJob(shopId, { title: 'Maui' })
  const name = 'maui-top_prusa-xl.bgcode'
  const b = readFileSync(join(here, '../../samples', name))
  const file = { name, arrayBuffer: async () => new Uint8Array(b).buffer, text: async () => '' }
  const { id } = await addPrinterLogPrint(ctx, data, file, {
    sourceRef: 'connect:x:1', printerId: null, startedAt: null, endedAt: '2026-12-09T10:00:00-10:00', state: 'finished', minutes: 454, facts: { job: 1 },
  })
  await data.decideInbox(shopId, id, { jobId, inspected: true })
  expect(await approveInbox(ctx, data, [id])).toMatchObject([{ ok: true }])
  expect(Object.values(await data.sectionSizes(shopId, jobId))).toEqual([null])

  const { default: Project } = await import('./Project')
  const page = () =>
    render(
      <MemoryRouter initialEntries={[`/project/${jobId}`]}>
        <Routes>
          <Route path="/project/:jobId" element={<Project ctx={ctx} />} />
        </Routes>
      </MemoryRouter>,
    )
  page()
  const made = within(await screen.findByRole('region', { name: 'Made' }))
  expect(await made.findByText(/^\d+ mm across$/)).toBeDefined()
  const pieces = within(await screen.findByTestId(/^pieces-/))
  await userEvent.setup().click(pieces.getByRole('button', { name: /^Pieces of/ }))
  expect(pieces.getByText(/^\d+ mm across$/)).toBeDefined()
  expect(Object.values(await data.sectionSizes(shopId, jobId))[0]).toHaveLength(1)

  // Next time the size is there without the file.
  cleanup()
  currentDb.sqlite.exec('delete from slice_files')
  page()
  expect(await within(await screen.findByRole('region', { name: 'Made' })).findByText(/^\d+ mm across$/)).toBeDefined()
})

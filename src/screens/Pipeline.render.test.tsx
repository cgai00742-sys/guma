// @vitest-environment jsdom
/**
 * Dragging a card to another stage (Chach, 22 Dec 2026): back asks why and
 * keeps the answer, on with things open says what they are, and neither
 * moves the card until the person answers.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

// Unmounted before jsdom goes away, or React can still be working when it does.
afterEach(cleanup)

beforeEach(() => {
  cleanup()
  // jsdom has no showModal.
  const proto = window.HTMLDialogElement?.prototype
  if (proto) {
    proto.showModal = function (this: HTMLDialogElement) {
      this.open = true
    }
    proto.close = function (this: HTMLDialogElement) {
      this.open = false
      this.removeAttribute('open')
    }
  }
})

async function board(phase: 'design' | 'review') {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  await data.setupShop({
    shop: SHOP,
    rates: RATES,
    printer: { name: 'Prusa XL', model: 'XL 5T', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.095 }],
    fullName: 'Anke Roth',
  } as never)
  const ctx = await data.loadShopContext()
  const jobId = await data.createInHouseJob(ctx.shop.id, { title: 'Birthday map', brief: null })
  // Only client work is a board; the shop's own goes by family (23 Dec 2026).
  currentDb.sqlite.prepare("update jobs set kind = 'client' where id = ?").run(jobId)
  if (phase !== 'design') await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, phase)
  const { default: Pipeline } = await import('./Pipeline')
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route path="/projects" element={<Pipeline ctx={ctx} />} />
        <Route path="/project/:id" element={<div>the project page</div>} />
      </Routes>
    </MemoryRouter>,
  )
  const card = await screen.findByLabelText(/^Birthday map,/)
  const dropOn = (name: RegExp) => {
    fireEvent.dragStart(card, { dataTransfer: { setData() {}, effectAllowed: '' } })
    fireEvent.drop(screen.getByRole('heading', { level: 3, name }))
  }
  const phaseNow = () => (currentDb.sqlite.prepare('select phase from jobs where id = ?').get(jobId) as { phase: string }).phase
  return { dropOn, phaseNow, jobId, user: userEvent.setup() }
}

it('asks why before a card goes back, and keeps the reason', async () => {
  const { dropOn, phaseNow, jobId, user } = await board('review')
  dropOn(/^make/i)
  const dlg = await screen.findByRole('dialog', { name: /move back to in build/i })
  expect(phaseNow()).toBe('review')
  const go = within(dlg).getByRole('button', { name: /^move back$/i }) as HTMLButtonElement
  expect(go.disabled).toBe(true)
  await user.type(within(dlg).getByLabelText(/why is it going back/i), 'Moved by mistake')
  await user.click(go)
  await waitFor(() => expect(phaseNow()).toBe('building'))
  const notes = currentDb.sqlite.prepare('select * from job_events where job_id = ?').all(jobId)
  expect(JSON.stringify(notes)).toContain('Moved by mistake')
})

it('leaves the card where it was when the person changes their mind', async () => {
  const { dropOn, phaseNow, user } = await board('review')
  dropOn(/^make/i)
  const dlg = await screen.findByRole('dialog', { name: /move back to in build/i })
  await user.click(within(dlg).getByRole('button', { name: /leave it in review/i }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(phaseNow()).toBe('review')
})

it('says what is left before the next stage, and lets the person decide', async () => {
  const { dropOn, phaseNow, user } = await board('design')
  dropOn(/^make/i)
  const dlg = await screen.findByRole('dialog', { name: /left before scheduled/i })
  expect(within(dlg).getAllByRole('listitem').length).toBeGreaterThan(0)
  expect(phaseNow()).toBe('design')
  await user.click(within(dlg).getByRole('button', { name: /move it anyway/i }))
  await waitFor(() => expect(phaseNow()).toBe('scheduled'))
})

// @vitest-environment jsdom
/**
 * The closeout sheet's client copy (Chach, 23 Dec 2026: go from the first
 * question to the export). It dropped the costs and still printed the shop's
 * own notes, lessons and reasons for moving back.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render } from '@testing-library/react'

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


const event = (id: number, kind: string, body: string | null, fromPhase: string | null, toPhase: string | null) =>
  ({ id, kind, body, fromPhase, toPhase, at: `2026-12-0${id}T10:00:00Z`, actorName: null })

it('the client copy keeps the steps forward and leaves out what the shop wrote for itself', async () => {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  const shopId = await data.setupShop({
    shop: SHOP,
    rates: RATES,
    printer: { name: 'Prusa XL', model: 'Prusa XL', tech: 'fdm', rate_hourly: 9, wear_hourly: 3, watts: 350 },
    materials: [{ name: 'PLA', kind: 'PLA', swatch: '#5A6B7C', unit: 'g', cost_per_unit: 0.095 }],
    fullName: 'Anke Roth',
  } as never)
  const ctx = await data.loadShopContext()
  const own = await data.loadProjectDetail(shopId, await data.createInHouseJob(shopId, { title: 'Brackets' }))
  const detail = {
    ...own,
    phase: 'review',
    facts: { ...own.facts, kind: 'client' },
    events: [
      event(1, 'phase_change', null, 'scheduled', 'building'),
      event(2, 'note', 'They haggle, quote higher next time', null, null),
      event(3, 'phase_change', 'I sliced it wrong', 'building', 'scheduled'),
    ],
  } as never
  const { CloseoutDocument } = await import('./Closeout')

  const { container, rerender } = render(<CloseoutDocument ctx={ctx} detail={detail} showCosts={false} />)
  expect(container.textContent).toContain('Scheduled → In build')
  expect(container.textContent).not.toMatch(/haggle/)
  expect(container.textContent).not.toContain('In build → Scheduled')

  rerender(<CloseoutDocument ctx={ctx} detail={detail} showCosts />)
  expect(container.textContent).toMatch(/haggle/)
  expect(container.textContent).toContain('In build → Scheduled')
})

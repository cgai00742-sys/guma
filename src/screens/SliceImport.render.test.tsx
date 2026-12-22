// @vitest-environment jsdom
/**
 * Slicer import, walked the whole way through the screen, against a real
 * database. Nothing below the screen is mocked: @tauri-apps/plugin-sql is
 * node:sqlite, every migration is applied, and the file goes in through the
 * real <input type="file">.
 *
 * It is a render test rather than another unit test because of the two
 * NOT NULL crashes this project has already shipped. Both were payload
 * bugs -- a value the screen sent that the database refused -- and neither
 * was catchable by reading code or by any test that did not walk the screen
 * and look at what came out the other side. importSlice sends a payload
 * built from a parsed file, which is exactly that shape of risk.
 *
 * The other reason: "an estimate is not an actual" is a claim about what
 * the PROJECT shows after an import, not about a function's return value.
 * So it is asserted here, on the rendered screen.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

/** An hours-and-minutes field: the hours box carries the field's label, the minutes box says "(minutes)". */
const hoursBox = (scope: { getByLabelText: typeof screen.getByLabelText }, re: RegExp) =>
  scope.getByLabelText(re, { selector: 'input:not([aria-label$="(minutes)"])' }) as HTMLInputElement
const minutesBox = (scope: { getByLabelText: typeof screen.getByLabelText }, name: string) =>
  scope.getByLabelText(`${name} (minutes)`) as HTMLInputElement


const { DatabaseSync } = (await import(/* @vite-ignore */ ['node', 'sqlite'].join(':'))) as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void
    prepare(sql: string): {
      run(...p: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
      all(...p: unknown[]): unknown[]
      // node:sqlite has get() too; the other render tests do not declare it
      // because they do not use it. The assertions here read single rows.
      get(...p: unknown[]): unknown
    }
  }
}

const here = dirname(fileURLToPath(import.meta.url))
const MIGRATION_SQL = readdirSync(join(here, '../../src-tauri/migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(here, '../../src-tauri/migrations', f), 'utf8'))
  .join('\n')

function freshDb() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(MIGRATION_SQL)
  return {
    sqlite,
    path: 'sqlite:guma.db',
    async execute(sql: string, params: unknown[] = []) {
      const info = sqlite.prepare(sql).run(...params)
      return { rowsAffected: Number(info.changes), lastInsertId: Number(info.lastInsertRowid) }
    },
    async select(sql: string, params: unknown[] = []) {
      return sqlite.prepare(sql).all(...params)
    },
  }
}

// jsdom does not implement the compression streams. Safari has had both
// since 16.4 and the 3MF parser already depends on DecompressionStream in
// the real app, so borrowing Node's implementation here tests the same
// path rather than a stub.
{
  const web = (await import(/* @vite-ignore */ ['node', 'stream/web'].join(':'))) as {
    CompressionStream?: unknown
    DecompressionStream?: unknown
  }
  const g = globalThis as Record<string, unknown>
  if (!g.CompressionStream && web.CompressionStream) g.CompressionStream = web.CompressionStream
  if (!g.DecompressionStream && web.DecompressionStream) {
    g.DecompressionStream = web.DecompressionStream
  }
}

let currentDb: ReturnType<typeof freshDb>
vi.mock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => currentDb } }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))

/** A shop with one machine whose MODEL matches what the fixture file says,
 *  and one spool of the type it names, so the matcher has something to hit. */
async function seedShop(kind: 'client' | 'inhouse' = 'client') {
  currentDb = freshDb()
  vi.resetModules()
  const data = await import('../lib/data')
  await data.setupShop({
    shop: {
      name: 'Kahului Fab',
      currency: 'USD',
      locale: 'en-US',
      paper: 'letter',
      tax_label: 'GET',
      tax_pct: 4.712,
      state: 'HI',
      quote_valid_days: 30,
      lead_days: 10,
      electricity_rate_kwh: 0.4299,
    },
    rates: {
      design_hourly: 85,
      finishing_hourly: 55,
      rush_pct: 0,
      minimum_order: 0,
      deposit_pct: 0,
      deposit_when: 'design',
      deposit_waive_below: 0,
      material_markup: 1,
      revisions_incl: 0,
      revision_hourly: null,
    },
    printer: {
      name: 'Sakman',
      model: 'Prusa XL',
      tech: 'fdm',
      rate_hourly: 9,
      wear_hourly: 3,
      watts: 340,
    },
    materials: [{ name: 'PETG black', kind: 'PETG', swatch: '#2A3442', unit: 'g', cost_per_unit: 0.025 }],
    fullName: 'CG',
  })
  const ctx = await data.loadShopContext()
  const ref = await data.nextJobRef(ctx.shop.id)
  const saved = await data.saveQuote({
    shopId: ctx.shop.id,
    ref,
    client: { name: 'Reef Watch', contact: '', email: '', phone: '', source: '' },
    job: { title: 'Reef markers', brief: '', neededBy: null, assetOrigin: 'model' },
    quote: {
      design_billing: 'none',
      design_qty: 0,
      revisions_incl: 0,
      quantity: 3,
      material_id: ctx.materials[0].id,
      printer_id: ctx.printers[0].id,
      units_per_part: 30,
      print_hrs_part: 1,
      finishing_hrs: 0,
      rush: false,
      flat_each: 0,
      discount_pct: 0,
    },
  })
  await data.takeProjectIn(ctx.shop.id, saved.jobId, ctx.profile.id)
  // Files are read in and prints recorded where the machines run: In build
  // (stagePlan). Intake shows only the brief and the quote.
  for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
    await data.updateJobPhase(ctx.shop.id, saved.jobId, ctx.profile.id, to)
  }
  if (kind === 'inhouse') {
    const id = await data.createInHouseJob(ctx.shop.id, { title: 'PETG calibration tower' })
    return { ctx, data, jobId: id }
  }
  return { ctx, data, jobId: saved.jobId }
}

async function renderProject(jobId: string, ctx: unknown) {
  const { default: Project } = await import('./Project')
  render(
    <MemoryRouter initialEntries={[`/project/${jobId}`]}>
      <Routes>
        <Route
          path="/project/:jobId"
          element={<Project ctx={ctx as Parameters<typeof Project>[0]['ctx']} />}
        />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByText('The project so far')
}

/** A PrusaSlicer G-code with two labelled objects, as the slicer writes it. */
const GCODE = `
; printing object Buoy shell id:0 copy 0
; printing object Buoy shell id:0 copy 1
; printing object Cap id:1 copy 0
; filament used [g] = 86.5
; total filament used [g] = 86.5
; estimated printing time (normal mode) = 2h 3m
; filament_type = PETG
; printer_model = XL
`

/** Import the file as an estimate only: untick "Already printed" first. */
async function addAsEstimate(user: ReturnType<typeof userEvent.setup>) {
  const box = await screen.findByRole('checkbox', { name: /already printed/i })
  if ((box as HTMLInputElement).checked) await user.click(box)
  await user.click(await screen.findByRole('button', { name: /add 2 sections/i }))
}

/** The print date is asked now, not assumed (CG, 26 Oct): answer "today"
 *  on every card that asks, as these tests always meant. */
async function answerToday(user: ReturnType<typeof userEvent.setup>) {
  // Wait for the card: a file is read before its card (and its date) appears.
  const found = await screen.findAllByRole('button', { name: /^today$/ }, { timeout: 2000 }).catch(() => [])
  for (const b of found) await user.click(b)
}

function gcodeFile(name = 'Reef buoy_sliced.gcode') {
  return new File([GCODE], name, { type: 'text/plain' })
}

beforeEach(cleanup)


/** Pieces are checked on their plates; the full parts list (counts, copies,
 *  history) opens on request (CG, 25 Nov). Tests of those tools open it. */
async function showAllParts() {
  const b = await screen.findByRole('button', { name: /show all parts/i }).catch(() => null)
  if (b) fireEvent.click(b)
}

describe('importing a sliced file from the project screen', () => {
  it('reads the file and shows what is on the plate before writing anything', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())

    // Everything the person needs to judge it, on screen.
    await screen.findByText('Reef buoy_sliced.gcode')
    expect(screen.getByText(/2 sections · 3 copies/)).toBeDefined()
    expect(screen.getByText(/~86\.5 g/)).toBeDefined()
    expect(screen.getByText(/~2h 3m/)).toBeDefined()

    // And nothing is in the build sheet yet.
    expect(screen.queryByRole('button', { name: /^Add 2 sections/i })).toBeDefined()
    expect(currentDb.sqlite.prepare('select count(*) as n from job_parts').get()).toEqual({ n: 0 })
  })

  it('matches the machine and the spool from what the file said', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())

    // "XL" in the file, "Prusa XL" in the shop -- and the label says which
    // word came from the file, so a wrong match is visible rather than
    // silent. That is the Voltage "Pursa XL" lesson.
    const printer = (await screen.findByLabelText(/^machine( —|$)/i)) as HTMLSelectElement
    expect(printer.selectedOptions[0].textContent).toMatch(/Sakman/)
    const material = screen.getByLabelText(/material/i) as HTMLSelectElement
    expect(material.selectedOptions[0].textContent).toMatch(/PETG black/)
  })

  it('writes the parts list when confirmed, and nothing before', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)

    await waitFor(() => {
      const parts = currentDb.sqlite
        .prepare('select label, qty from job_parts order by sort')
        .all() as { label: string; qty: number }[]
      expect(parts).toEqual([
        { label: 'Buoy shell', qty: 2 },
        { label: 'Cap', qty: 1 },
      ])
    })

    // On the screen, not just in the table.
    await showAllParts()
    const sheet = await screen.findByText('Buoy shell')
    expect(sheet).toBeDefined()
    expect(screen.getByText(/2 parts · 3 copies/)).toBeDefined()
  })

  it('leaves the project cost exactly where it was', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await showAllParts()
    await screen.findByText('Buoy shell')

    // 86.5 g of PETG at $0.025 is $2.16, and 2h 3m on a machine at $9/h
    // with $3/h wear is another $24.60, none of which the shop has spent.
    // If an import ever starts writing a print_run, this is what notices.
    const actuals = currentDb.sqlite
      .prepare('select material_cost, machine_hours, runs from job_actuals where job_id = ?')
      .all(jobId) as Record<string, number>[]
    expect(actuals[0]).toMatchObject({ material_cost: 0, machine_hours: 0, runs: 0 })
  })

  it('refuses binary G-code by name, and writes nothing', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.upload(
      screen.getByLabelText(/import sliced files/i),
      new File(['\x00\x01binary'], 'part.bgcode', { type: 'application/octet-stream' }),
    )

    // The message names the exact PrusaSlicer setting to change, because
    // "unsupported file" would send someone hunting.
    expect((await screen.findAllByText(/binary G-code/i)).length).toBeGreaterThan(0)
    expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({
      n: 0,
    })
  })

  it('discards a file without writing it', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await screen.findByText('Reef buoy_sliced.gcode')

    await user.click(screen.getByRole('button', { name: /discard/i }))

    await waitFor(() => expect(screen.queryByText('Reef buoy_sliced.gcode')).toBeNull())
    expect(currentDb.sqlite.prepare('select count(*) as n from job_parts').get()).toEqual({ n: 0 })
  })

  it('re-importing a fixed file does not duplicate the parts', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await showAllParts()
    await screen.findByText('Buoy shell')

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile('fixed_v2.gcode'))
    await addAsEstimate(user)

    await waitFor(() => {
      const n = currentDb.sqlite.prepare('select count(*) as n from job_parts').get() as {
        n: number
      }
      // Two parts, not four. The second file's estimate attaches to the
      // parts that already exist -- the reprint case.
      expect(n).toEqual({ n: 2 })
    })
    const imports = currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()
    expect(imports).toEqual({ n: 2 })
  })
})

describe('a shop that has not set up its machines', () => {
  it('still imports, with the machine left unmatched rather than guessed', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    // A machine the shop does not own.
    const other = GCODE.replace('printer_model = XL', 'printer_model = Creality K1')
    await user.upload(
      screen.getByLabelText(/import sliced files/i),
      new File([other], 'k1.gcode', { type: 'text/plain' }),
    )

    const printer = (await screen.findByLabelText(/^machine( —|$)/i)) as HTMLSelectElement
    expect(printer.value).toBe('')
    expect(within(printer).getByText(/not matched/i)).toBeDefined()

    // And it still imports -- an unmatched machine is not a blocked import.
    await addAsEstimate(user)
    await waitFor(() => {
      const row = currentDb.sqlite
        .prepare('select printer_id, printer_model from slice_imports')
        .all() as { printer_id: string | null; printer_model: string }[]
      expect(row[0].printer_id).toBeNull()
      // The file's own word is kept even though nothing matched it.
      expect(row[0].printer_model).toBe('Creality K1')
    })
  })
})

describe("the shop's own work", () => {
  /**
   * The build sheet used to sit inside Project.tsx's `!mine` block, next to
   * money, the promised window and the handover. Those three genuinely do
   * not apply to a trial print. The build sheet does: a prototype has
   * parts, and an R&D print that fails twice has spent material and machine
   * hours exactly as a client's would.
   *
   * The cost of getting that wrong was bigger than a hidden table --
   * slicer import lives on the build sheet, so it was unreachable on
   * precisely the work most likely to be sliced and re-sliced. No test saw
   * it, because every test that touched the build sheet used a client job.
   */
  it('has its plates and prints, and what they made (CG, 21 Oct)', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    await renderProject(jobId, ctx)
    expect(screen.getByRole('heading', { name: /plates and prints/i })).toBeDefined()
    expect(screen.getByRole('heading', { name: /^made$/i })).toBeDefined()
  })

  it('still hides money and the handover, which really do not apply', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    await renderProject(jobId, ctx)
    // The reason the !mine block exists in the first place -- this change
    // must not have widened it into "show everything".
    expect(screen.queryByRole('heading', { name: /^Money$/ })).toBeNull()
    expect(screen.queryByRole('heading', { name: /^Handover$/ })).toBeNull()
  })

  it('imports a sliced file onto a trial print, same as any other project', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)

    await waitFor(() => {
      const parts = currentDb.sqlite
        .prepare('select label, qty from job_parts where job_id = ? order by sort')
        .all(jobId) as { label: string; qty: number }[]
      expect(parts).toEqual([
        { label: 'Buoy shell', qty: 2 },
        { label: 'Cap', qty: 1 },
      ])
    })
  })

  it('keeps an imported estimate out of what the trial print actually cost', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await within(await screen.findByRole('region', { name: /^plates$/i })).findByText('2 × Buoy shell, Cap')

    // In-house work has no quote to compare against, so its actual cost is
    // the only number it has. Polluting that would be worse here, not less
    // bad.
    const a = currentDb.sqlite
      .prepare('select material_cost, machine_hours, runs from job_actuals where job_id = ?')
      .all(jobId) as Record<string, number>[]
    expect(a[0]).toMatchObject({ material_cost: 0, machine_hours: 0, runs: 0 })
  })
})

describe('turning the file into what actually happened', () => {
  /**
   * The gap CG found: "the sliced gcode file should give you the numbers
   * you need to deduct from materials and print hours." Import alone
   * deliberately does not, because an estimate is not an actual -- so the
   * one-click confirm has to exist, and has to be reachable from where the
   * file was dropped.
   */
  it('records the print at import in one step when it already happened (the default)', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())

    const box = (await screen.findByRole('checkbox', { name: /already printed/i })) as HTMLInputElement
    expect(box.checked).toBe(true)
    const when = screen.getByLabelText(/printed on/i) as HTMLInputElement
    await user.clear(when)
    await user.type(when, '2026-09-20')
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))

    await waitFor(() => {
      const a = currentDb.sqlite
        .prepare('select material_units, machine_hours, runs from job_actuals where job_id = ?')
        .get(jobId) as Record<string, number>
      expect(a).toMatchObject({ material_units: 87, machine_hours: 2.05, runs: 1 })
    })
    const run = currentDb.sqlite
      .prepare('select started_at, slice_import_id from print_runs')
      .get() as { started_at: string; slice_import_id: string | null }
    expect(run.started_at.slice(0, 10)).toBe('2026-09-20')
    expect(run.slice_import_id).not.toBeNull()
    const m = currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }
    expect(Number(m.on_hand)).toBe(913)
    const parts = currentDb.sqlite
      .prepare('select status from job_parts order by sort')
      .all() as { status: string }[]
    expect(parts.map((p) => p.status)).toEqual(['printed', 'printed'])
    await screen.findByText(/Recorded as printed on/i)
  })

  it('records the print from the file, deducting the spool and logging the hours', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)

    await user.click(await screen.findByRole('button', { name: /this print happened/i }))

    // Pre-filled from the file: 86.5 g rounds to 87, 2h 3m to 2.05 hours.
    const units = (await screen.findByLabelText(/off the spool/i)) as HTMLInputElement
    expect(units.value).toBe('87')
    // 2h 3m, typed as hours and minutes.
    expect(hoursBox(screen, /^machine time$/i).value).toBe('2')
    expect(minutesBox(screen, 'Machine time').value).toBe('3')

    await user.click(screen.getByRole('button', { name: /^record it$/i }))

    await waitFor(() => {
      const a = currentDb.sqlite
        .prepare('select material_units, machine_hours, runs from job_actuals where job_id = ?')
        .get(jobId) as Record<string, number>
      expect(a).toMatchObject({ material_units: 87, machine_hours: 2.05, runs: 1 })
    })
    const m = currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }
    expect(Number(m.on_hand)).toBe(913)
    await screen.findByRole('list', { name: /^prints of /i })
  })

  it('asks what went wrong when the print failed, and still bills the material', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))

    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'failed')
    await user.type(await screen.findByLabelText(/what went wrong/i), 'Warped off the plate')
    await user.click(screen.getByRole('button', { name: /^record it$/i }))

    await waitFor(() => {
      const r = currentDb.sqlite
        .prepare('select outcome, failure_reason, units_used from print_runs')
        .get() as Record<string, unknown>
      expect(r).toMatchObject({ outcome: 'failed', failure_reason: 'Warped off the plate' })
      expect(Number(r.units_used)).toBe(87)
    })
    // A failed run burned the filament all the same.
    const m = currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }
    expect(Number(m.on_hand)).toBe(913)
    await screen.findByRole('button', { name: /print it again/i })
  })
})

describe('the file itself, kept', () => {
  /** CG: "I already uploaded the file that was used to print the piece and
   *  it's not there anymore." It never was -- the import took the numbers
   *  and let the bytes go. */
  it('stores the file with the import, and says so on the row', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    // Said before anything is written, while the file can still be discarded.
    await screen.findByText(/The file itself will be kept with the project/)
    await addAsEstimate(user)

    await waitFor(() => {
      const f = currentDb.sqlite
        .prepare('select byte_size, stored_size, encoding, content from slice_files')
        .get() as Record<string, unknown>
      expect(f).toBeDefined()
      expect(Number(f.byte_size)).toBeGreaterThan(0)
      expect(f.encoding).toBe('gzip-base64')
      expect(String(f.content).length).toBeGreaterThan(0)
    })

    await screen.findByText(/\d+ (B|KB|MB) kept/)
    expect(screen.getByRole('button', { name: /save a copy/i })).toBeDefined()
  })

  it('removes an import without erasing the print that was recorded from it', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await screen.findByRole('list', { name: /^prints of /i })

    await user.click(screen.getByRole('button', { name: /remove the file/i }))
    // The print really happened: keep it, and the parts say why they stay.
    await user.click(await screen.findByLabelText(/remove its 1 print too/i))
    const stays = screen.getByRole('note', { name: /parts that stay/i })
    expect(stays.textContent).toMatch(/by a print you are keeping/)
    await user.click(screen.getByRole('button', { name: /remove it/i }))

    await waitFor(() => {
      const n = currentDb.sqlite.prepare('select count(*) as n from slice_imports').get() as {
        n: number
      }
      expect(n.n).toBe(0)
    })
    const runs = currentDb.sqlite
      .prepare('select slice_import_id from print_runs')
      .all() as { slice_import_id: string | null }[]
    expect(runs).toHaveLength(1)
    expect(runs[0].slice_import_id).toBeNull()
    const files = currentDb.sqlite.prepare('select count(*) as n from slice_files').get() as {
      n: number
    }
    expect(files.n).toBe(0)
  })
})

describe('removing a plate makes the parts list match (CG, 23 Oct)', () => {
  it('by default undoes its print, puts the filament back, and takes off the parts only it made', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await screen.findByRole('list', { name: /^prints of /i })
    const before = currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }
    expect(before.on_hand).toBeLessThan(1000)

    await user.click(screen.getByRole('button', { name: /remove the file/i }))
    expect(await screen.findByText(/comes off the parts list/i)).toBeDefined()
    await user.click(screen.getByRole('button', { name: /remove it/i }))

    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({ n: 0 }))
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 0 })
    // The parts it made had no other source and nothing left marked.
    const left = currentDb.sqlite.prepare('select label from job_parts where job_id = ?').all(jobId) as { label: string }[]
    expect(left.filter((p) => ['Buoy shell', 'Cap'].includes(p.label))).toEqual([])
    expect((currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }).on_hand).toBe(1000)
    // Said on the project, not done silently.
    const said = currentDb.sqlite.prepare("select body from job_events where job_id = ? and body like 'Removed part%'").all(jobId) as { body: string }[]
    expect(said.length).toBeGreaterThan(0)
    expect(said[0].body).toMatch(/plate .* was removed/)
  })
})

describe('a plate is one print, and the whole plate comes off it', () => {
  /** The Voltage failure this prevents: the tool reserved and marked parts
   *  one at a time, so a plate of two objects looked like two half-jobs and
   *  the rows sat at "pending" long after the objects were in a box. */
  it('marks every part on the plate printed when the plate is recorded', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)

    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    // The offer names the plate, and is on by default.
    const box = (await screen.findByLabelText(/mark the 2 parts on this plate/i)) as HTMLInputElement
    expect(box.checked).toBe(true)
    await user.click(screen.getByRole('button', { name: /^record it$/i }))

    await waitFor(() => {
      const parts = currentDb.sqlite
        .prepare('select label, status from job_parts order by sort')
        .all() as { label: string; status: string }[]
      expect(parts).toEqual([
        { label: 'Buoy shell', status: 'printed' },
        { label: 'Cap', status: 'printed' },
      ])
    })
  })

  it('a failed plate marks the copies it was printing failed, and removing it puts them back (CG, 13 Oct)', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'failed')
    // Was: a failed plate left the parts alone. Now its copies fail with it,
    // so the reprint workflow starts on the build sheet.
    const offer = await screen.findByLabelText(/mark the copies this plate was printing as failed/i)
    expect((offer as HTMLInputElement).checked).toBe(true)
    await user.type(await screen.findByLabelText(/what went wrong/i), 'Clog')
    await user.click(screen.getByRole('button', { name: /^record it$/i }))

    await waitFor(() => {
      const n = currentDb.sqlite.prepare("select count(*) as n from job_parts where status = 'reprint'").get() as { n: number }
      expect(n.n).toBe(2)
    })
    const ev = currentDb.sqlite
      .prepare("select note, run_id from part_events where to_status = 'reprint' order by id desc")
      .get() as { note: string; run_id: string | null }
    expect(ev.note).toBe('Clog')
    expect(ev.run_id).not.toBeNull()

    // Removing that print from What it took offers -- ticked -- to put the copies back.
    await user.click(await screen.findByRole('button', { name: /remove the print of/i }))
    const dlg = await screen.findByRole('alertdialog', { name: /remove this print/i })
    expect(within(dlg).getByText(/marked \d+ cop(y|ies) failed on the parts list/)).toBeDefined()
    await user.click(within(dlg).getByRole('button', { name: /remove it/i }))
    await waitFor(() => {
      const n = currentDb.sqlite.prepare("select count(*) as n from job_parts where status = 'pending'").get() as { n: number }
      expect(n.n).toBe(2)
    })
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 0 })
  })
})

describe('a print stopped part way, costed from where it got to (CG, 13 Oct)', () => {
  it('charges what the failed print weighs, plus purge, with the file for reference (CG, 20 Oct)', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    // The Maui plate: 16h 26m, 354.92 g -- points read from the real file.
    await (data as any).importSlice(ctx.shop.id, jobId, ctx.profile.id, {
      fileName: 'Maui_BATHY_3x.bgcode', kind: 'gcode', printerModel: 'Prusa XL', printerId: ctx.printers[0].id,
      materialText: 'PLA', materialId: ctx.materials[0].id, estMinutes: 986, estGrams: 354.92, notes: [],
      sections: [{ label: 'Maui BATHY 3x', qty: 1, estMinutes: 986, estGrams: 354.92, material: 'PLA' }],
      progress: [
        { min: 0, pct: 0, grams: 0, z: 0, waste: 0 },
        { min: 300, pct: 30, grams: 189.92, z: 13.773, waste: 1.2 },
        { min: 540, pct: 54, grams: 270, z: 29.5, waste: 1.2 },
        { min: 900, pct: 91, grams: 334.16, z: 39.615, waste: 1.2 },
        { min: 985, pct: 100, grams: 354.92, z: 40.315, waste: 1.2 },
      ],
    })
    await renderProject(jobId, ctx)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'cancelled')
    await user.type(hoursBox(screen, /machine ran for/i), '15')
    expect((await screen.findByTestId('stopped-at')).textContent).toMatch(/By 15h 0m the plate was 91% through, at layer 39.62 of 40.31 mm; the printer had pushed 334 g, 1.2 g of it purge and skirt/)
    // The purge comes from the file; the weight from the scale.
    expect((screen.getByLabelText(/plus purge and skirt/i) as HTMLInputElement).value).toBe('1.2')
    await user.type(screen.getByLabelText(/the failed print weighs/i), '264')
    expect(screen.getByTestId('stopped-at').textContent).toMatch(/Charged: 265.2 g — the 264 g it weighs plus 1.2 g purge and skirt. The other 69 g the file expected never came out/)
    expect((screen.getByLabelText(/g off the spool/i) as HTMLInputElement).value).toBe('265')
    expect(hoursBox(screen, /^machine time$/i).value).toBe('15')
    expect(minutesBox(screen, 'Machine time').value).toBe('0')
    await user.type(screen.getByLabelText(/what went wrong/i), 'Ghost printing')
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select units_used, hours, outcome, note from print_runs').get()).toEqual({
        units_used: 265,
        hours: 15,
        outcome: 'cancelled',
        note: 'From Maui_BATHY_3x.bgcode — stopped at 15h 0m of 16h 26m (91%, layer 39.62 mm); weighed 264 g + 1.2 g purge and skirt.',
      }),
    )
    // And the copy it was printing is failed, with the reason.
    expect(currentDb.sqlite.prepare("select status from job_parts where label = 'Maui BATHY 3x'").get()).toEqual({ status: 'reprint' })
  })
})

describe('a finished project reads like a record, not a control panel', () => {
  /** CG, on his one finished project: "I don't see a bunch of useful
   *  information there. I don't see the printed file either." */
  it('summarises what it came to, and names the file it was printed from', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await screen.findByRole('list', { name: /^prints of /i })

    for (const to of ['review', 'delivered'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    cleanup()
    // Not renderProject(): that waits for the import box, and a delivered
    // project does not offer one -- which is the point of this screen.
    const { default: Project } = await import('./Project')
    render(
      <MemoryRouter initialEntries={[`/project/${jobId}`]}>
        <Routes>
          <Route
            path="/project/:jobId"
            element={<Project ctx={ctx as Parameters<typeof Project>[0]['ctx']} />}
          />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByText(/What this project came to/i)
    // The file, by name, with the slicer's numbers against the real ones.
    const printedFrom = await screen.findByText('Printed from')
    expect(printedFrom).toBeDefined()
    expect(screen.getAllByText('Reef buoy_sliced.gcode').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/87 g · 2h 3m/).length).toBeGreaterThan(0)
    // And the money/effort line, not just the controls for work that is over.
    expect(screen.getByText(/machine ·/)).toBeDefined()
  })
})

describe('the import is findable, and says what it did', () => {
  /**
   * "I uploaded a gcode and nothing really happened."
   *
   * The import worked. It was the LAST thing in the build sheet, under the
   * empty-state paragraph and the manual Part/Copies row, and it said
   * nothing after a successful import -- the rows appeared somewhere below
   * the fold and no sentence confirmed the file had been read. Correct
   * behaviour is not the same as visible behaviour, and no test could see
   * the difference because every test queried by label rather than looking
   * at order or feedback.
   */
  it('puts the drop zone before the manual add row, not after it', async () => {
    const { ctx, jobId } = await seedShop()
    await renderProject(jobId, ctx)

    const drop = screen.getByLabelText(/import sliced files/i)
    const manual = screen.getByLabelText(/^part$/i)
    // Node.compareDocumentPosition: 4 means `manual` follows `drop`.
    expect(drop.compareDocumentPosition(manual) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('offers a drop target, not just a file button', async () => {
    const { ctx, jobId } = await seedShop()
    await renderProject(jobId, ctx)
    expect(screen.getByText(/drop sliced files here/i)).toBeDefined()
  })

  it('says what it did after importing, in a sentence', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)

    // The thing whose absence read as "nothing happened". It also says
    // the file itself was kept, which is the other half of the answer.
    await screen.findByText(/Reef buoy_sliced\.gcode — 2 parts added, file kept\./i)
  })

  it('says when a re-import updated parts rather than adding them', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await showAllParts()
    await screen.findByText('Buoy shell')

    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile('fixed_v2.gcode'))
    await addAsEstimate(user)

    // Nothing was added, and saying "2 parts added" would be a lie that
    // sends someone looking for rows that are not there.
    await screen.findByText(/2 already on the sheet, estimate updated/i)
  })
})

describe('what is blocking the stage', () => {
  it('names the outstanding items and counts them, above the list', async () => {
    const { ctx, jobId } = await seedShop()
    await renderProject(jobId, ctx)

    // A fresh project has not cleared its gate, so there is something to say.
    const bar = await screen.findByRole('heading', { name: /thing(s)? left before/i })
    expect(bar).toBeDefined()
    const list = bar.closest('.blockbar')?.querySelectorAll('li') ?? []
    expect(list.length).toBeGreaterThan(0)
  })

  it('marks each unticked item and leaves the ticked ones quiet', async () => {
    const { ctx, jobId } = await seedShop()
    await renderProject(jobId, ctx)

    const todo = document.querySelectorAll('.gwrap.todo')
    expect(todo.length).toBeGreaterThan(0)
    // Every marked row carries a chip saying which kind of outstanding it
    // is -- something to do, or something to wait on.
    for (const row of todo) expect(row.querySelector('.todo-chip')).not.toBeNull()
  })
})

describe('a failed part, Voltage-style', () => {
  it('asks why and how to fix it, takes the fixed file, and keeps the tally', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await screen.findByText(/Recorded as printed on/i)

    // Failed on its plate, beside the print (CG, 25 Nov), not on the parts list.
    // Two shells on the plate are two rows: this one is copy 1.
    // Folded under the print until asked for; nothing needs checking yet.
    await user.click(await screen.findByRole('button', { name: /^pieces of the .* print: all 3 came off$/i }))
    const piece = await screen.findByTestId('piece-buoy shell-1')
    await user.click(within(piece).getByRole('button', { name: /fail/i }))
    const send = screen.getByRole('button', { name: /send it back/i })
    expect((send as HTMLButtonElement).disabled, 'a reason is required').toBe(true)
    await user.type(screen.getByLabelText(/what went wrong/i), 'Warped corner')
    await user.type(screen.getByLabelText(/how to get it right/i), 'Brim on, dry the spool')
    await user.upload(screen.getByLabelText(/fixed file/i), gcodeFile('Reef buoy_v2.gcode'))
    await user.click(send)

    await waitFor(() => {
      const ev = currentDb.sqlite
        .prepare("select note from part_events where to_status = 'reprint'")
        .get() as { note: string } | undefined
      expect(ev?.note).toBe('Warped corner · Fix: Brim on, dry the spool · Fixed file: Reef buoy_v2.gcode')
    })
    // The fixed file is kept and matched to the existing parts, not duplicated.
    expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({ n: 2 })
    expect(currentDb.sqlite.prepare('select count(*) as n from job_parts').get()).toEqual({ n: 2 })
    // No separate failures line (CG, 20 Oct): the failure is on the part's copy.
    expect(screen.queryByRole('note', { name: /failures on this project/i })).toBeNull()
  })
})

describe("CG's Maui: one G-code uploaded several times, project at Made", () => {
  it('shows the file once under What it actually took, and one click records it', async () => {
    const { ctx, jobId, data } = await seedShop('inhouse')
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    // How his data looks: the same file imported three times, each as an
    // estimate (before import could record a print), then moved to Done.
    const parsed = await (await import('../lib/sliceImport')).parseSliceFile(gcodeFile('Maui bathy.gcode'))
    const input = {
      fileName: parsed.fileName,
      kind: parsed.kind,
      printerModel: parsed.printerModel,
      printerId: null,
      materialText: parsed.totals.material,
      materialId: ctx.materials[0].id,
      estMinutes: parsed.totals.estMinutes,
      estGrams: parsed.totals.estGrams,
      notes: parsed.notes,
      sections: parsed.sections,
    }
    for (let i = 0; i < 3; i++) {
      currentDb.sqlite
        .prepare(
          `insert into slice_imports (id, shop_id, job_id, file_name, kind, printer_model, material_id, est_minutes, est_grams, notes, imported_at)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        )
        .run(`old-${i}`, ctx.shop.id, jobId, input.fileName, input.kind, input.printerModel, input.materialId, input.estMinutes, input.estGrams, `2026-09-2${i}T10:00:00Z`)
    }
    for (const to of ['review'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }

    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    // One place to record a plate: the build sheet's Plates list (CG, 8 Oct).
    const region = await screen.findByRole('region', { name: /^plates$/i })
    expect(region.closest('details')?.hasAttribute('open')).toBe(true)
    expect(within(region).getAllByText('Maui bathy.gcode')).toHaveLength(1)
    within(region).getByText(/uploaded 3 times — counted once/i)
    within(region).getByText(/~87 g/)
    expect(screen.queryByRole('region', { name: /from the sliced files/i })).toBeNull()

    // One machine in the shop, so it is already picked.
    await user.click(within(region).getByRole('button', { name: /this print happened/i }))
    expect((screen.getByLabelText(/^machine$/i) as HTMLSelectElement).value).toBe(ctx.printers[0].id)
    await user.click(within(region).getByRole('button', { name: /^record it$/i }))
    await waitFor(() => {
      const a = currentDb.sqlite
        .prepare('select material_units, machine_hours, runs from job_actuals where job_id = ?')
        .get(jobId) as Record<string, number>
      expect(a).toMatchObject({ material_units: 87, machine_hours: 2.05, runs: 1 })
    })
    await within(region).findByRole('list', { name: /^prints of /i })

    // Uploading it yet again, at Done, adds nothing and counts nothing twice.
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile('Maui bathy.gcode'))
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await screen.findByText(/not added again/i)
    expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({ n: 3 })
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 1 })
  })
})

describe('moving a project backwards', () => {
  it('is offered beside the stages on a Done project, needs a reason, and logs it', async () => {
    const { ctx, jobId, data } = await seedShop()
    // A client job: your own work no longer has stages (CG, 21 Oct).
    for (const to of ['review', 'delivered'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await data.archiveProject(ctx.shop.id, jobId, ctx.profile.id, true)
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    await user.click(await screen.findAllByRole('button', { name: /^move back…/i }).then((b) => b[0]))
    // Every earlier stage can be chosen, the nearest first-selected.
    const to = screen.getByLabelText(/^move back to$/i) as HTMLSelectElement
    expect(to.value).toBe('review')
    await user.selectOptions(to, 'building')
    const move = screen.getByRole('button', { name: /^move back to /i })
    expect((move as HTMLButtonElement).disabled, 'a reason is required').toBe(true)
    await user.type(screen.getByLabelText(/why is it going back/i), 'Coastline off by a layer')
    await user.click(move)

    await waitFor(() => {
      const j = currentDb.sqlite.prepare('select phase, archived_at from jobs where id = ?').get(jobId) as {
        phase: string
        archived_at: string | null
      }
      expect(j).toEqual({ phase: 'building', archived_at: null })
    })
    await screen.findByText(/Moved back from .* to .*\. Why: Coastline off by a layer/)
  })
})

describe('adding parts after the sheet was checked', () => {
  it('lets a project at Made take another piece, with a reason in Activity', async () => {
    const { ctx, jobId, data } = await seedShop()
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Maui Top', qty: 1 })
    for (const to of ['review'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.click(await screen.findByRole('button', { name: /a part with no file/i }))
    await user.type(await screen.findByLabelText(/add another part/i), 'Maui Base')
    const add = screen.getByRole('button', { name: /^add$/i })
    expect((add as HTMLButtonElement).disabled, 'a reason is required').toBe(true)
    await user.type(screen.getByLabelText(/why, now it has been checked/i), 'Base plate for the display')
    await user.click(add)
    await waitFor(() => {
      const parts = currentDb.sqlite.prepare('select label, status from job_parts order by sort').all()
      expect(parts).toEqual([
        { label: 'Maui Top', status: 'pending' },
        { label: 'Maui Base', status: 'pending' },
      ])
    })
    await screen.findByText(/Added a part, "Maui Base" ×1\. Why: Base plate for the display/)
  })
})

describe('an import that cannot be saved', () => {
  it('says so inside the import box, not only at the top of the page', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const bad = new File(['\x00\x01binary'], 'part.bgcode', { type: 'application/octet-stream' })
    await user.upload(screen.getByLabelText(/import sliced files/i), bad)
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.some((a) => /not imported/i.test(a.textContent ?? ''))).toBe(true)
  })
})

describe('a kept 3MF that was imported with no numbers', () => {
  it('can be read again, and then fills the print in', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const { zipBytes } = await import('../lib/testZip')
    const { packFile } = await import('../lib/sliceFile')
    const bytes = zipBytes({
      'Metadata/slice_info.config':
        '<config><plate><metadata key="index" value="1"/><object identify_id="1" name="Maui Top" skipped="false"/><filament id="1" type="PETG"/></plate></config>',
      'Metadata/plate_1.gcode':
        '; model printing time: 6h 50m; total estimated time: 7h 2m 13s\n; total filament weight [g] : 212.45\n',
    })
    const kept = await packFile(bytes)
    // How CG's row looks today: imported by the old reader, numbers empty.
    currentDb.sqlite
      .prepare(
        `insert into slice_imports (id, shop_id, job_id, file_name, kind, printer_id, material_id, est_minutes, est_grams, notes)
         values ('old', ?, ?, 'Sliced_Maui_Top.3mf', '3mf', ?, ?, null, null, '[]')`,
      )
      .run(ctx.shop.id, jobId, ctx.printers[0].id, ctx.materials[0].id)
    currentDb.sqlite
      .prepare('insert into slice_files (import_id, byte_size, stored_size, encoding, content) values (?, ?, ?, ?, ?)')
      .run('old', kept!.byteSize, kept!.storedSize, kept!.encoding, kept!.content)

    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.click(await screen.findByRole('button', { name: /read it again/i }))

    await waitFor(() => expect(screen.getByRole('region', { name: /^plates$/i }).textContent).toMatch(/~212 g/))
    const region = screen.getByRole('region', { name: /^plates$/i })
    expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({ n: 1 })
    await user.click(within(region).getByRole('button', { name: /this print happened/i }))
    await user.click(within(region).getByRole('button', { name: /^record it$/i }))
    await waitFor(() => {
      const a = currentDb.sqlite
        .prepare('select material_units, machine_hours, runs from job_actuals where job_id = ?')
        .get(jobId) as Record<string, number>
      expect(a).toMatchObject({ material_units: 212, machine_hours: 7.03, runs: 1 })
    })
  })
})

describe("CG's PrusaSlicer .bgcode, imported and recorded", () => {
  it('fills the run from the binary file and takes the filament off the shelf', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const bytes = readFileSync(join(here, '../../samples/maui-top_prusa-xl.bgcode'))
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(
      screen.getByLabelText(/import sliced files/i),
      new File([bytes], 'Maui_Top_2mm Base.bgcode', { type: 'application/octet-stream' }),
    )
    // Matched to the shop's Prusa XL, ticked as already printed.
    expect(((await screen.findByLabelText(/^machine/i)) as HTMLSelectElement).value).toBe(ctx.printers[0].id)
    // The shop's only spool here is PETG; the file says PLA, so it is left
    // for the person to pick rather than guessed.
    const mat = screen.getByLabelText(/^material — file says “PLA”/i) as HTMLSelectElement
    expect(mat.value).toBe('')
    await user.selectOptions(mat, ctx.materials[0].id)
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))
    await waitFor(() => {
      const a = currentDb.sqlite
        .prepare('select material_units, machine_hours, runs from job_actuals where job_id = ?')
        .get(jobId) as Record<string, number>
      expect(a).toMatchObject({ material_units: 73, machine_hours: 7.57, runs: 1 })
    })
    const m = currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }
    expect(Number(m.on_hand)).toBe(927)
  })
})

describe('removing a part that is wrong', () => {
  it('asks first, removes it, and records it in Activity', async () => {
    const { ctx, jobId, data } = await seedShop()
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Maui Top', qty: 1 })
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Wrong piece', qty: 2 })
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.click(await screen.findByRole('button', { name: /^remove wrong piece$/i }))
    // Nothing gone until it is confirmed.
    expect(currentDb.sqlite.prepare('select count(*) as n from job_parts').get()).toEqual({ n: 2 })
    await user.click(screen.getByRole('button', { name: /^remove it$/i }))
    await waitFor(() => {
      const parts = currentDb.sqlite.prepare('select label from job_parts').all()
      expect(parts).toEqual([{ label: 'Maui Top' }])
    })
    await screen.findByText(/Removed part "Wrong piece" ×2\./)
  })

  it('works on a project at Made too, with a reason', async () => {
    const { ctx, jobId, data } = await seedShop()
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Maui Top', qty: 1 })
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Duplicate', qty: 1 })
    for (const to of ['review'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.click(await screen.findByRole('button', { name: /^remove duplicate$/i }))
    const go = screen.getByRole('button', { name: /^remove it$/i })
    expect((go as HTMLButtonElement).disabled, 'a reason is required').toBe(true)
    await user.type(screen.getByLabelText(/why\? \(required/i), 'Imported twice')
    await user.click(go)
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select count(*) as n from job_parts').get()).toEqual({ n: 1 }),
    )
    await screen.findByText(/Removed part "Duplicate" ×1\. Why: Imported twice/)
  })
})


describe('failing one part of a plate, and swapping in its fixed file', () => {
  it('links a one-object reprint file to that part, and recording it marks the part reprinted', async () => {
    const { ctx, jobId, data } = await seedShop()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    // The plate prints, In build.
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await screen.findByText(/Recorded as printed on/i)

    // Checking happens at Review: Cap passes, one Buoy shell came off warped.
    await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, 'review')
    cleanup()
    await renderProject(jobId, ctx)
    // On the plate: Cap passes, one of the two Buoy shells goes back.
    await user.click(within(await screen.findByTestId('piece-cap')).getByRole('button', { name: /pass/i }))
    await screen.findByRole('button', { name: /undo pass on cap/i })
    // Passed the wrong one? Undo puts it back to printed, not checked (CG, 26 Nov).
    await user.click(within(await screen.findByTestId('piece-cap')).getByRole('button', { name: /undo pass/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Cap'").get()).toEqual({ copy_states: '["printed"]' }),
    )
    await user.click(within(await screen.findByTestId('piece-cap')).getByRole('button', { name: /pass/i }))
    // One of the two shells failed, the other is untouched.
    await user.click(within(await screen.findByTestId('piece-buoy shell-1')).getByRole('button', { name: /fail/i }))
    await user.type(screen.getByLabelText(/what went wrong/i), 'Warped corner')
    // The fix, sliced on its own, under whatever name the slicer used.
    const fixed = new File(
      ['; printing object shell_v2 id:0 copy 0\n; total filament used [g] = 31\n; estimated printing time (normal mode) = 50m\n; printer_model = XL\n'],
      'buoy shell fixed.gcode',
      { type: 'text/plain' },
    )
    await user.upload(screen.getByLabelText(/fixed file/i), fixed)
    await user.click(screen.getByRole('button', { name: /send it back/i }))

    await waitFor(() => {
      const parts = currentDb.sqlite.prepare('select label, status from job_parts order by sort').all()
      // No "shell v2" row: the file belongs to the failed part.
      expect(parts).toEqual([
        { label: 'Buoy shell', status: 'reprint' },
        { label: 'Cap', status: 'passed' },
      ])
    })
    const shell = currentDb.sqlite
      .prepare("select p.chosen_section_id, s.est_grams from job_parts p join slice_sections s on s.id = p.chosen_section_id where p.label = 'Buoy shell'")
      .get() as { est_grams: number } | undefined
    expect(shell?.est_grams).toBe(31)

    // The reprint comes off: recording the fixed file marks the part printed.
    const row = (await screen.findAllByText('buoy shell fixed.gcode'))
      .map((el) => el.closest('.pane') as HTMLElement | null)
      .find((el) => el && within(el).queryByRole('button', { name: /this print happened/i }))!
    await user.click(within(row).getByRole('button', { name: /this print happened/i }))
    await user.click(await screen.findByRole('button', { name: /^record it$/i }))
    await waitFor(() => {
      const p = currentDb.sqlite.prepare("select status from job_parts where label = 'Buoy shell'").get()
      expect(p).toEqual({ status: 'printed' })
    })
    // Both prints are in the cost: the failed plate's filament was really used.
    const a = currentDb.sqlite.prepare('select runs, material_units from job_actuals where job_id = ?').get(jobId)
    expect(a).toEqual({ runs: 2, material_units: 87 + 31 })
  })
})

describe('a plate imported before Guma read the moves (CG, 13 Oct)', () => {
  it('reads the kept file once, saves its progress, and then costs the stop from it -- in Working', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const { packFile } = await import('../lib/sliceFile')
    const gcode = [
      'M83',
      'M73 P0 R100',
      'G1 Z0.2',
      'G1 X1 Y1 E5000',
      'M73 P40 R60',
      'G1 Z5',
      'G1 X2 Y2 E1000',
      'M73 P100 R0',
      '; total filament used [g] = 72.00',
      '; estimated printing time (normal mode) = 1h 40m 0s',
    ].join('\n')
    const kept = await packFile(new TextEncoder().encode(gcode))
    currentDb.sqlite
      .prepare(
        `insert into slice_imports (id, shop_id, job_id, file_name, kind, printer_id, material_id, est_minutes, est_grams, notes)
         values ('old', ?, ?, 'lid.gcode', 'gcode', ?, ?, 100, 72, '[]')`,
      )
      .run(ctx.shop.id, jobId, ctx.printers[0].id, ctx.materials[0].id)
    currentDb.sqlite
      .prepare('insert into slice_files (import_id, byte_size, stored_size, encoding, content) values (?, ?, ?, ?, ?)')
      .run('old', kept!.byteSize, kept!.storedSize, kept!.encoding, kept!.content)

    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const region = screen.getByRole('region', { name: /^plates$/i })
    await user.click(await within(region).findByRole('button', { name: /this print happened/i }))
    await user.selectOptions(within(region).getByLabelText(/how it went/i), 'failed')
    await user.click(within(region).getByRole('button', { name: /read the file to see where it stopped/i }))
    await within(region).findAllByLabelText(/machine ran for/i)
    await user.type(minutesBox(within(region), 'Machine ran for'), '40')
    // 5000 of 6000 mm by minute 40, scaled to the slicer's 72 g: 60 g. A
    // straight line would have said 28.8 g.
    expect(within(region).getByTestId('stopped-at').textContent).toMatch(/40% through, at layer 0.20 of 5.00 mm; the printer had pushed 60 g/)
    expect(currentDb.sqlite.prepare("select progress is not null as kept from slice_imports where id = 'old'").get()).toEqual({ kept: 1 })
  })
})

describe('a print recorded as clean that had stopped part way (CG, 14 Oct)', () => {
  const MAUI_PROGRESS = [
    { min: 0, pct: 0, grams: 0, z: 0 },
    { min: 300, pct: 30, grams: 189.92, z: 13.773 },
    { min: 540, pct: 54, grams: 270, z: 29.5 },
    { min: 900, pct: 91, grams: 334.16, z: 39.615 },
    { min: 985, pct: 100, grams: 354.92, z: 40.315 },
  ]

  it('the plate says it disagrees with the parts list, and the print is corrected in place', async () => {
    const { ctx, jobId, data } = await seedShop()
    const d = data as any
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) await d.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const imp = await d.importSlice(ctx.shop.id, jobId, ctx.profile.id, {
      fileName: 'Sliced_Maui_16h26m.bgcode', kind: 'gcode', printerModel: 'Prusa XL', printerId: ctx.printers[0].id,
      materialText: 'PLA', materialId: ctx.materials[0].id, estMinutes: 986, estGrams: 354.92, notes: [],
      sections: [{ label: 'Maui BATHY 3x', qty: 1, estMinutes: 986, estGrams: 354.92, material: 'PLA' }],
      progress: MAUI_PROGRESS,
    })
    // How CG's plate stands: recorded clean at upload, then the copy failed by hand.
    const run = await d.recordPrintRun(ctx.shop.id, jobId, ctx.profile.id, {
      printerId: ctx.printers[0].id, materialId: ctx.materials[0].id, unitsUsed: 355, hours: 16.43, outcome: 'success',
      failureReason: null, note: null, startedAt: '2026-10-14', sliceImportId: imp.importId,
    })
    await d.markPlatePrinted(ctx.shop.id, jobId, ctx.profile.id, imp.importId, run)
    const partId = (currentDb.sqlite.prepare('select id from job_parts').get() as { id: string }).id
    await d.setCopyStates(ctx.shop.id, partId, ctx.profile.id, [0], 'reprint', 'Started ghost printing')

    await renderProject(jobId, ctx)
    const user = userEvent.setup()
    const nudge = await screen.findByTestId(`plate-disagrees-${imp.importId}`)
    expect(nudge.textContent).toMatch(/Recorded as coming off clean, but Maui BATHY 3x has a copy marked failed since/)
    await user.click(within(nudge).getByRole('button', { name: /correct this print/i }))

    expect(await screen.findByText(/Correcting this print/)).toBeDefined()
    expect((screen.getByLabelText(/how it went/i) as HTMLSelectElement).value).toBe('cancelled')
    await user.type(hoursBox(screen, /machine ran for/i), '15')
    await user.type(screen.getByLabelText(/the failed print weighs/i), '264')
    const why = screen.getByLabelText(/what went wrong/i)
    await user.clear(why)
    await user.type(why, 'Ghost printing — Nextruder motor')
    await user.click(screen.getByRole('button', { name: /save the correction/i }))

    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select units_used, hours, outcome, failure_reason from print_runs').get()).toEqual({
        units_used: 264,
        hours: 15,
        outcome: 'cancelled',
        failure_reason: 'Ghost printing — Nextruder motor',
      }),
    )
    // 91 g back on the shelf -- it weighed 264 g, not 355 -- and still only one run.
    expect(currentDb.sqlite.prepare('select on_hand from materials').get()).toEqual({ on_hand: 736 })
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 1 })
    await waitFor(() => expect(screen.queryByTestId(`plate-disagrees-${imp.importId}`)).toBeNull())
  })

  it('at upload, "Stopped part way" asks where it got to and records that', async () => {
    const { ctx, jobId, data } = await seedShop()
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    await renderProject(jobId, ctx)
    const user = userEvent.setup()
    const gcode = [
      'M83', '; printing object Lid id:0 copy 0', 'M73 P0 R100', 'G1 Z0.2', 'G1 X1 Y1 E5000', 'M73 P40 R60',
      'G1 Z5', 'G1 X2 Y2 E1000', '; stop printing object Lid id:0 copy 0', 'M73 P100 R0',
      '; total filament used [g] = 72.00', '; estimated printing time (normal mode) = 1h 40m 0s', '; filament_type = PLA',
    ].join('\n')
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([gcode], 'lid.gcode', { type: 'text/plain' }))
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'cancelled')
    await user.selectOptions(document.getElementById('slice-material') as HTMLSelectElement, ctx.materials[0].id)
    const pickMachine = document.getElementById('slice-printer') as HTMLSelectElement
    if (!pickMachine.value) await user.selectOptions(pickMachine, ctx.printers[0].id)
    await answerToday(user)
    expect((screen.getByRole('button', { name: /say how long it ran/i }) as HTMLButtonElement).disabled).toBe(true)
    await user.type(screen.getByLabelText(/what went wrong/i), 'Clog')
    await user.type(minutesBox(screen, 'Machine ran for'), '40')
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record where it stopped/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select units_used, hours, outcome, failure_reason from print_runs').get()).toEqual({
        units_used: 60,
        hours: 0.67,
        outcome: 'cancelled',
        failure_reason: 'Clog',
      }),
    )
    expect(currentDb.sqlite.prepare("select status from job_parts where label = 'Lid'").get()).toEqual({ status: 'reprint' })
  })
})

/** A second plate: another object, its own numbers. */
const CAP_GCODE = `
; printing object Spare cap id:0 copy 0
; filament used [g] = 12.0
; total filament used [g] = 12.0
; estimated printing time (normal mode) = 0h 41m
; filament_type = PETG
; printer_model = XL
`

describe('several files at once, and each print said once (CG, 15 Oct)', () => {
  it('reads every file dropped, reviews each, and adds them all together', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), [
      gcodeFile(),
      new File([CAP_GCODE], 'Spare cap.gcode', { type: 'text/plain' }),
    ])
    expect(await screen.findByText(/2 files read/i)).toBeDefined()
    expect(screen.getByRole('group', { name: /review reef buoy_sliced\.gcode/i })).toBeDefined()
    const cap = screen.getByRole('group', { name: /review spare cap\.gcode/i })
    // Each file has its own answers: the cap is still to print.
    await user.click(within(cap).getByRole('checkbox', { name: /already printed/i }))
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /^add all 2$/i }))

    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({ n: 2 }),
    )
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 1 })
    // The print sits under its own plate, once -- and What it took adds it
    // up rather than listing it again.
    const plates = await screen.findByRole('region', { name: /^plates$/i })
    const prints = await within(plates).findByRole('list', { name: /prints of reef buoy_sliced\.gcode/i })
    expect(within(prints).getByText(/came off clean · 2h 3m · 87 g/)).toBeDefined()
    expect(screen.getAllByText(/came off clean · 2h 3m/)).toHaveLength(1)
    expect(screen.getByTestId('took-totals').textContent).toMatch(/1 print · all listed under their plates/)
    expect(within(plates).getAllByText('not printed yet')).toHaveLength(1)
    expect(within(plates).getByText('2 × Buoy shell, Cap')).toBeDefined()
  })

  it('counts the same file dropped twice in one go as one plate and one print', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), [gcodeFile(), gcodeFile('Reef buoy_sliced (1).gcode')])
    expect(await screen.findByText(/already in this batch/i)).toBeDefined()
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /^add all 2$/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select count(*) as n from slice_imports').get()).toEqual({ n: 1 }),
    )
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 1 })
  })

  it('names a plate that printed a failed copy as its reprint', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    // The first plate failed...
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'failed')
    await user.type(screen.getByLabelText(/what went wrong/i), 'Clog')
    await user.type(hoursBox(screen, /machine ran for/i), '1')
    await user.type(screen.getByLabelText(/the failed print weighs/i), '40')
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record where it stopped/i }))
    await screen.findByText('failed')
    // ...and a re-sliced file printed its copies.
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile('Reef buoy v2.gcode'))
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    const plates = await screen.findByRole('region', { name: /^plates$/i })
    expect(await within(plates).findByText(/reprint of 3 failed copies/)).toBeDefined()
    const failedPrints = within(plates).getByRole('list', { name: /prints of reef buoy_sliced\.gcode/i })
    expect(within(failedPrints).getByText(/failed · /)).toBeDefined()
    expect(within(failedPrints).getByText('Clog')).toBeDefined()
    expect(screen.getByTestId('took-totals').textContent).toMatch(/Lost to failures/)
  })
})

/** The same object name as GCODE's "Cap", a quarter of the size. */
const SMALL_CAP = `
; printing object Cap id:0 copy 0
; filament used [g] = 7.0
; total filament used [g] = 7.0
; estimated printing time (normal mode) = 0h 10m
; filament_type = PETG
; printer_model = XL
`

describe('sorting the objects in a file onto parts (CG, 16 Oct)', () => {
  it('does not put a same-named object of a different size on the old part without asking', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await screen.findByRole('list', { name: /prints of reef buoy_sliced/i })

    await user.upload(screen.getByLabelText(/import sliced files/i), new File([SMALL_CAP], 'Sliced_Small cap_0.4n_0.2mm_PETG_XL_10m.gcode'))
    // Guessed as a new part, named for the file, and the screen says why.
    const name = (await screen.findByLabelText(/name the new part for cap/i)) as HTMLInputElement
    expect(name.value).toBe('Small cap')
    expect(screen.getByText(/Same name as Cap \(29 g, 41m a copy\), but this is 7 g, 10m/)).toBeDefined()
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select label from job_parts order by sort').all()).toEqual([
        { label: 'Buoy shell' },
        { label: 'Cap' },
        { label: 'Small cap' },
      ]),
    )
    // The plate is named for what it makes.
    const plates = screen.getByRole('region', { name: /^plates$/i })
    expect((await within(plates).findAllByText('Small cap')).length).toBeGreaterThan(0)
  })

  it('offers the file name and the object name as one-click names, and the old part as one click (CG, 23 Oct)', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await screen.findByRole('list', { name: /prints of reef buoy_sliced/i })

    await user.upload(screen.getByLabelText(/import sliced files/i), new File([SMALL_CAP], 'Sliced_Small cap_0.4n_0.2mm_PETG_XL_10m.gcode'))
    const name = (await screen.findByLabelText(/name the new part for cap/i)) as HTMLInputElement
    // The file's name is in use -- and still shown, marked, not hidden.
    expect(screen.getByRole('button', { name: 'Small cap' }).getAttribute('aria-pressed')).toBe('true')
    // The object's own name, made unique against the build sheet.
    await user.click(screen.getByRole('button', { name: 'Cap (2)' }))
    expect(name.value).toBe('Cap (2)')
    // Typed over, the file's name is one click back.
    await user.clear(name)
    await user.type(name, 'Something else')
    await user.click(screen.getByRole('button', { name: 'Small cap' }))
    expect(name.value).toBe('Small cap')
    // And the warning's part is a choice, not just a sentence.
    await user.click(screen.getByRole('button', { name: /^It is Cap$/ }))
    expect((screen.getByLabelText(/where cap goes/i) as HTMLSelectElement).value).toMatch(/^part:/)
  })

  it('moves an object already imported to the right part, and its printed copy with it', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    // Put on the old part by hand, the way name-matching used to.
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await screen.findByRole('list', { name: /prints of reef buoy_sliced/i })
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([SMALL_CAP], 'small.gcode'))
    await user.selectOptions(await screen.findByLabelText(/where cap goes/i), screen.getByRole('option', { name: /^Cap · / }))
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))
    await screen.findByRole('list', { name: /prints of small\.gcode/i })
    const cap = () => currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Cap'").get() as { copy_states: string }
    // Cap needed one copy; the reef plate printed it, so the small plate had none left to mark.
    expect(JSON.parse(cap().copy_states)).toEqual(['printed'])

    // Sorted: the small plate's object is its own part.
    const plates = screen.getByRole('region', { name: /^plates$/i })
    await user.click(within(plates).getByRole('button', { name: /^sort parts of small\.gcode$/i }))
    const box = await screen.findByRole('group', { name: /sort the parts of small\.gcode/i })
    await user.selectOptions(within(box).getByLabelText(/where cap goes/i), 'new')
    const nm = within(box).getByLabelText(/name the new part for cap/i)
    await user.clear(nm)
    await user.type(nm, 'Small cap')
    await user.click(within(box).getByRole('button', { name: /save the sorting/i }))
    expect(await screen.findByText(/Cap: Cap → Small cap \(1 copy moved with it\)/)).toBeDefined()
    const small = currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Small cap'").get() as { copy_states: string }
    expect(JSON.parse(small.copy_states)).toEqual(['printed'])
    expect(JSON.parse(cap().copy_states)).toEqual(['printed'])
  })
})

describe('one list: what the plates make is what the project makes (CG, 21 Oct)', () => {
  it('a part a plate makes is marked by its prints, not by hand, and cannot be removed out from under the plate', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await showAllParts()
    const list = await screen.findByRole('region', { name: /what this makes/i })
    const row = (await within(list).findByText('Cap')).closest('tr')!
    expect(within(row).queryByRole('button', { name: /^printed cap$/i })).toBeNull()
    expect(within(row).getByText(/from Reef buoy_sliced\.gcode/)).toBeDefined()
    await user.click(within(row).getByRole('button', { name: /^remove cap$/i }))
    expect(await screen.findByText(/Cap is made by Reef buoy_sliced\.gcode/)).toBeDefined()
    expect(screen.queryByRole('button', { name: /^remove it$/i })).toBeNull()
  })

  it('counts a plate object whose part was removed, from its prints, in one click', async () => {
    const { ctx, jobId, data } = await seedShop()
    const d = data as any
    const imp = await d.importSlice(ctx.shop.id, jobId, ctx.profile.id, {
      fileName: 'Sliced_Maui_LAND_FLUSH_6h18m.bgcode', kind: 'gcode', printerModel: 'Prusa XL', printerId: ctx.printers[0].id,
      materialText: 'PETG', materialId: ctx.materials[0].id, estMinutes: 378, estGrams: 42, notes: [],
      sections: [{ label: 'Maui LAND FLUSH 3x', qty: 1, estMinutes: 378, estGrams: 42, material: 'PETG' }],
    })
    const run = await d.recordPrintRun(ctx.shop.id, jobId, ctx.profile.id, {
      printerId: ctx.printers[0].id, materialId: ctx.materials[0].id, unitsUsed: 42, hours: 6.3, outcome: 'success',
      failureReason: null, note: null, startedAt: '2026-09-14', sliceImportId: imp.importId,
    })
    await d.markPlatePrinted(ctx.shop.id, jobId, ctx.profile.id, imp.importId, run)
    // The old way: the part removed from the sheet, the plate left printing it.
    const part = currentDb.sqlite.prepare('select id from job_parts').get() as { id: string }
    await d.deletePart(ctx.shop.id, part.id, ctx.profile.id, null)
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const note = await screen.findByRole('note', { name: /not counted/i })
    expect(note.textContent).toMatch(/Maui LAND FLUSH 3x — on Sliced_Maui_LAND_FLUSH_6h18m\.bgcode, printed 1 time/)
    await user.click(within(note).getByRole('button', { name: /^count it$/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select label, copy_states from job_parts').all()).toEqual([
        { label: 'Maui LAND FLUSH 3x', copy_states: '["printed"]' },
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('note', { name: /not counted/i })).toBeNull())
  })
})

describe('plates, what came off, and where it went (CG, 21 Oct)', () => {
  it('records a plate where one object failed, then assembles the good pieces onto the shelf', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    // No parts list on your own work: plates, what they made, what it took.
    expect(screen.queryByRole('region', { name: /what this makes/i })).toBeNull()
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'partial')
    const off = screen.getByRole('group', { name: /what came off the plate/i })
    await user.click(within(off).getByRole('checkbox', { name: /^cap came off$/i }))
    await user.type(within(off).getByLabelText(/what the failed cap weighs/i), '5')
    await user.type(screen.getByLabelText(/what went wrong/i), 'Knocked off')
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))

    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select label, status from made_items order by rowid').all()).toEqual([
        { label: 'Buoy shell', status: 'made' },
        { label: 'Buoy shell', status: 'made' },
        { label: 'Cap', status: 'failed' },
      ]),
    )
    // Off the spool: the two shells at the file's grams, and the cap at what it weighed.
    const run = currentDb.sqlite.prepare('select units_used, outcome, failure_reason from print_runs').get() as any
    const shells = currentDb.sqlite.prepare("select sum(grams) as g from made_items where label = 'Buoy shell'").get() as { g: number }
    expect(run).toEqual({ units_used: Math.round(shells.g + 5), outcome: 'success', failure_reason: 'Knocked off' })
    // Each piece carries its share; the shares add up to the print.
    const sum = currentDb.sqlite.prepare('select sum(unit_cost) as c from made_items').get() as { c: number }
    expect(sum.c).toBeGreaterThan(0)

    // An assembly that needs both shells.
    const made = await screen.findByRole('region', { name: /^made$/i })
    await user.click(within(made).getByRole('button', { name: /new assembly/i }))
    await user.type(within(made).getByLabelText(/what it is/i), 'Buoy set')
    await user.type(within(made).getByLabelText(/needs, line 1/i), 'Buoy shell')
    await user.clear(within(made).getByLabelText(/how many, line 1/i))
    await user.type(within(made).getByLabelText(/how many, line 1/i), '2')
    await user.click(within(made).getByRole('button', { name: /start it/i }))
    const asm = await within(made).findByRole('group', { name: /assembly buoy set/i })
    expect(within(asm).getByText(/Buoy shell 0\/2/)).toBeDefined()
    for (const box of within(made).getAllByRole('checkbox', { name: /pick buoy shell/i })) await user.click(box)
    await user.selectOptions(within(made).getByLabelText(/send to/i), within(made).getByRole('option', { name: 'Buoy set' }))
    await user.click(within(made).getByRole('button', { name: /^send$/i }))
    expect(await within(asm).findByText(/has everything it needs/)).toBeDefined()

    // Finished onto the shelf: one unit, at the sum of the two shells.
    await user.click(within(asm).getByRole('button', { name: /finish buoy set/i }))
    await user.click(within(asm).getByRole('button', { name: /finish it/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select p.name, b.units_made from batches b join products p on p.id = b.product_id').all()).toEqual([
        { name: 'Buoy set', units_made: 1 },
      ]),
    )
    const b = currentDb.sqlite.prepare('select unit_cost from batches').get() as { unit_cost: number }
    const pieces = currentDb.sqlite.prepare("select sum(unit_cost) as c from made_items where label = 'Buoy shell'").get() as { c: number }
    expect(b.unit_cost).toBeCloseTo(pieces.c, 5)

    // The print cannot be removed now: what it made is in a finished
    // assembly. Said in the box, next to the button (CG, 28 Oct).
    const plates = screen.getByRole('region', { name: /^plates$/i })
    await user.click(within(plates).getByRole('button', { name: /^remove the print of/i }))
    await user.click(screen.getByRole('button', { name: /^remove it$/i }))
    const box = await screen.findByRole('alertdialog', { name: /remove this print/i })
    expect(await within(box).findByText(/reopen it first/)).toBeDefined()
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 1 })
  })
})

describe('plates you can tell apart (CG, 22 Oct)', () => {
  it('shows the slicer’s picture, when it printed, how long it took and what it used', async () => {
    const { ctx, jobId } = await seedShop('inhouse')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    const src = `; generated by PrusaSlicer 2.9.6 on 2026-09-15 at 18:08:06 UTC\n; thumbnail begin 313x173 ${png.length}\n; ${png}\n; thumbnail end\n${GCODE}`
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([src], 'Reef buoy_sliced.gcode'))
    expect(await screen.findByText(/sliced 2026-09-15/)).toBeDefined()
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))
    const plates = await screen.findByRole('region', { name: /^plates$/i })
    const img = (await within(plates).findByRole('img', { name: /preview of reef buoy_sliced\.gcode/i })) as HTMLImageElement
    expect(img.src).toBe(`data:image/png;base64,${png}`)
    const stats = within(plates).getByTestId(/^plate-stats-/)
    expect(stats.textContent).toMatch(/Printed\d{4}-\d{2}-\d{2}/)
    expect(stats.textContent).toMatch(/Took2h 3m/)
    expect(stats.textContent).toMatch(/Filament87 g/)
    expect(within(plates).getByText(/sliced 2026-09-15/)).toBeDefined()
  })
})

describe('a client project goes in a series, not under a project (CG, 23 Oct)', () => {
  it('offers the series, files it, and no longer offers in-house projects as parents', async () => {
    const { ctx, jobId } = await seedShop('client')
    const data = await import('../lib/data')
    const sid = await data.createSeries(ctx.shop.id, { name: 'BathyTopo' })
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const pick = (await screen.findByLabelText(/piece of/i)) as HTMLSelectElement
    expect(screen.queryByText(/put this inside a program/i)).toBeNull()
    expect(screen.queryByText(/start a project inside/i)).toBeNull()
    expect(document.body.textContent).toMatch(/stays this client.s project/i)
    await user.selectOptions(pick, sid)
    await waitFor(() =>
      expect(currentDb.sqlite.prepare('select series_id from jobs where id = ?').get(jobId)).toEqual({ series_id: sid }),
    )
  })
})

/** A different plate: one object nothing else makes. */
const HULL = `
; printing object Hull id:0 copy 0
; filament used [g] = 40.0
; total filament used [g] = 40.0
; estimated printing time (normal mode) = 1h 0m
; filament_type = PETG
; printer_model = XL
`

describe('a plate removed before 23 Oct left prints that still mark parts (CG, 24 Oct)', () => {
  it('names the plate-less print behind each mark, undoes it on request, then clears the parts', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    for (const to of ['approval', 'design', 'scheduled', 'building'] as const) {
      await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, to)
    }
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await screen.findByRole('list', { name: /^prints of /i })
    // The old removal: the file goes, its print stays and keeps its marks.
    const [{ id: oldPlate }] = currentDb.sqlite.prepare('select id from slice_imports').all() as { id: string }[]
    await data.deleteSliceImport(ctx.shop.id, oldPlate)
    cleanup()
    await renderProject(jobId, ctx)
    // The only plate now makes a Hull.
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([HULL], 'Hull_0.4n_0.2mm_PETG_XL_1h.gcode'))
    const box0 = await screen.findByRole('checkbox', { name: /already printed/i })
    if ((box0 as HTMLInputElement).checked) await user.click(box0)
    await user.click(await screen.findByRole('button', { name: /add .*to the parts list|add 1 section/i }))

    const note = await screen.findByRole('note', { name: /parts with no plate/i })
    expect(note.textContent).toMatch(/Buoy shell: 2 of 2 marked — 2 by the print of .*which has no plate/)
    expect(note.textContent).toMatch(/marks Buoy shell, Cap/)
    await user.click(within(note).getByRole('button', { name: /undo the print of/i }))

    // Undone: no marks left, so the parts are offered for clearing.
    const after = await screen.findByRole('note', { name: /parts with no plate/i })
    await waitFor(() => expect(after.textContent).toMatch(/Nothing printed yet: Buoy shell, Cap/))
    await user.click(within(screen.getByRole('note', { name: /parts with no plate/i })).getByRole('button', { name: /remove these 2/i }))
    await waitFor(() =>
      expect((currentDb.sqlite.prepare('select label from job_parts where job_id = ?').all(jobId) as { label: string }[]).map((p) => p.label)).toEqual(['Hull']),
    )
    expect(currentDb.sqlite.prepare('select count(*) as n from print_runs').get()).toEqual({ n: 0 })
    expect((currentDb.sqlite.prepare('select on_hand from materials').get() as { on_hand: number }).on_hand).toBe(1000)
  })
})

describe('the same plate printed again and dropped again (CG, 24 Oct)', () => {
  async function failedFirst() {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'failed')
    await user.type(await screen.findByLabelText(/what went wrong/i), 'Ghost printing')
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) n from print_runs').get()).toEqual({ n: 1 }))
    return { user, jobId }
  }
  const states = () =>
    (currentDb.sqlite.prepare('select copy_states from job_parts order by sort').all() as { copy_states: string | null }[]).map((r) => r.copy_states)

  it('asks, defaults to yes after a failed print, and records the clean one on the same plate', async () => {
    const { user } = await failedFirst()
    // The Mac's copy of the same download: "name 1.gcode".
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile('Reef buoy_sliced 1.gcode'))
    const ask = await screen.findByRole('group', { name: /another print of this plate/i })
    expect(ask.textContent).toMatch(/1 print recorded: .*failed/)
    expect((within(ask).getByLabelText(/yes — i printed it again/i) as HTMLInputElement).checked).toBe(true)
    await answerToday(user)
    await user.click(screen.getByRole('button', { name: /record the print/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) n from print_runs').get()).toEqual({ n: 2 }))
    // One plate, two prints; the copies the failure sent back are printed now.
    expect(currentDb.sqlite.prepare('select count(*) n from slice_imports').get()).toEqual({ n: 1 })
    expect(states().every((s) => s == null || !s.includes('reprint'))).toBe(true)
    expect(currentDb.sqlite.prepare("select count(*) n from job_parts where printed_n > 0").get()).toEqual({ n: 2 })
  })

  it('records nothing when you say it was the same print, and does not promise to', async () => {
    const { user } = await failedFirst()
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    const ask = await screen.findByRole('group', { name: /another print of this plate/i })
    await user.click(within(ask).getByLabelText(/no — same print/i))
    expect(screen.queryByRole('checkbox', { name: /already printed/i })).toBeNull()
    const add = [...document.querySelectorAll('button')].find((b) => /^add/i.test(b.textContent ?? '') && /sheet|section/i.test(b.textContent ?? ''))!
    await user.click(add)
    await waitFor(() => expect(screen.queryByRole('group', { name: /another print of this plate/i })).toBeNull())
    expect(currentDb.sqlite.prepare('select count(*) n from print_runs').get()).toEqual({ n: 1 })
  })
})

describe('a plate stopped part way asks what came off OK (CG, 24 Oct)', () => {
  const byLabel = () =>
    Object.fromEntries(
      (currentDb.sqlite.prepare('select label, copy_states from job_parts').all() as { label: string; copy_states: string | null }[]).map((r) => [r.label, r.copy_states]),
    )

  it('at upload: ticked parts are printed, the rest failed', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    const box = await screen.findByRole('checkbox', { name: /already printed/i })
    if (!(box as HTMLInputElement).checked) await user.click(box)
    await user.selectOptions(screen.getByLabelText(/how it went/i), 'cancelled')
    const ask = screen.getByRole('group', { name: /what came off ok/i })
    expect(ask.textContent).toMatch(/Everything on the plate is marked failed/)
    // One plain switch per object (CG, 27 Oct).
    await user.click(within(within(ask).getByRole('group', { name: /how cap came off/i })).getByRole('button', { name: /came off/i }))
    expect(ask.textContent).toMatch(/1 of 2 came off and are marked printed; the other 1 are marked failed/)
    await user.type(screen.getByLabelText(/what went wrong/i), 'Ghost printing')
    const mins = [...document.querySelectorAll('input')].filter((i) => /minutes/i.test(i.getAttribute('aria-label') ?? ''))
    await user.type(mins[0], '30')
    await user.type(screen.getByLabelText(/the failed print weighs/i), '20')
    await answerToday(user)
    await user.click([...document.querySelectorAll('button')].find((b) => /parts list and record/i.test(b.textContent ?? ''))!)
    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) n from print_runs').get()).toEqual({ n: 1 }))
    expect(byLabel()).toEqual({ 'Buoy shell': '["reprint","reprint"]', Cap: '["printed"]' })
  })

  it('on a plate already there: the same question, the same result', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'cancelled')
    await user.click(
      within(within(screen.getByRole('group', { name: /what came off ok/i })).getByRole('group', { name: /how buoy shell ×2 came off/i })).getByRole('button', { name: /came off/i }),
    )
    await user.type(screen.getByLabelText(/what went wrong/i), 'Ghost printing')
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) n from print_runs').get()).toEqual({ n: 1 }))
    await waitFor(() => expect(byLabel()).toEqual({ 'Buoy shell': '["printed","printed"]', Cap: '["reprint"]' }))
  })
})

describe('a failed copy gets filled by the next good print of the same piece (CG, 26 Oct)', () => {
  /** The same Cap, re-sliced: a different size, the same name. */
  const RESLICED_CAP = `
; printing object Cap id:0 copy 0
; filament used [g] = 12.0
; total filament used [g] = 12.0
; estimated printing time (normal mode) = 0h 20m
; filament_type = PETG
; printer_model = XL
`
  const capStates = () => (currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Cap'").get() as { copy_states: string }).copy_states

  async function capFailed() {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await user.click(await screen.findByRole('button', { name: /this print happened/i }))
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'cancelled')
    await user.click(
      within(within(screen.getByRole('group', { name: /what came off ok/i })).getByRole('group', { name: /how buoy shell ×2 came off/i })).getByRole('button', { name: /came off/i }),
    )
    await user.type(screen.getByLabelText(/what went wrong/i), 'Ghost printing')
    await user.click(screen.getByRole('button', { name: /^record it$/i }))
    await waitFor(() => expect(capStates()).toBe('["reprint"]'))
    return { user, jobId }
  }

  it('a re-sliced file with the same name is set to fill it, and does', async () => {
    const { user } = await capFailed()
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([RESLICED_CAP], 'Cap fix.gcode'))
    expect(await screen.findByText(/Fills 1 failed copy of Cap when it comes off clean/)).toBeDefined()
    expect((screen.getByLabelText(/where cap goes/i) as HTMLSelectElement).value).toMatch(/^part:/)
    await answerToday(user)
    await user.click([...document.querySelectorAll('button')].find((b) => /parts list and record/i.test(b.textContent ?? ''))!)
    await waitFor(() => expect(capStates()).toBe('["printed"]'))
    expect(currentDb.sqlite.prepare("select count(*) n from job_parts where label like 'Cap%'").get()).toEqual({ n: 1 })
  })

  it('a good print filed as another part can still fill it, from the failed copy', async () => {
    const { user } = await capFailed()
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([RESLICED_CAP], 'Cap fix.gcode'))
    // Filed as a new part on purpose.
    await user.selectOptions(await screen.findByLabelText(/where cap goes/i), 'new')
    await answerToday(user)
    await user.click([...document.querySelectorAll('button')].find((b) => /parts list and record/i.test(b.textContent ?? ''))!)
    await waitFor(() => expect(currentDb.sqlite.prepare("select count(*) n from job_parts where label like 'Cap%'").get()).toEqual({ n: 2 }))
    expect(capStates()).toBe('["reprint"]')
    // Open Cap's copies and fill the failed one from that plate.
    await showAllParts()
    await user.click(screen.getByRole('button', { name: /each copy of cap$/i }))
    await user.click(await screen.findByRole('button', { name: /fill it from cap fix\.gcode/i }))
    await waitFor(() => expect(capStates()).toBe('["printed"]'))
  })
})

describe('the 5 you need survive the plate, and the next files fill them (CG, 26 Oct)', () => {
  const CAP_ONLY = `
; printing object Cap id:0 copy 0
; filament used [g] = 29.0
; total filament used [g] = 29.0
; estimated printing time (normal mode) = 0h 41m
; filament_type = PETG
; printer_model = XL
`
  const cap = () => currentDb.sqlite.prepare("select qty, copy_states from job_parts where label = 'Cap'").get() as { qty: number; copy_states: string | null }
  const record = () => [...document.querySelectorAll('button')].find((b) => /parts list and record/i.test(b.textContent ?? ''))!

  it('keeps Cap at 5 when its plate goes, then a failed file marks 1 of 5 and a good one fills it', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await addAsEstimate(user)
    await screen.findByRole('button', { name: /this print happened/i })
    // The project needs five Caps.
    currentDb.sqlite.exec("update job_parts set qty = 5, copy_states = null where label = 'Cap'")
    cleanup()
    await renderProject(jobId, ctx)
    await user.click(screen.getByRole('button', { name: /remove the file/i }))
    expect((await screen.findByRole('note', { name: /parts that stay/i })).textContent).toMatch(/Cap — you need 5 and this plate makes 1/)
    await user.click(screen.getByRole('button', { name: /remove it/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) n from slice_imports').get()).toEqual({ n: 0 }))
    expect(cap().qty).toBe(5)

    // The failed plate: it goes onto the Cap you need, not a new 1-copy part.
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([CAP_ONLY], 'Failed_Cap.gcode'))
    const box = await screen.findByRole('checkbox', { name: /already printed/i })
    if (!(box as HTMLInputElement).checked) await user.click(box)
    await user.selectOptions(screen.getByLabelText(/how it went/i), 'failed')
    await user.type(screen.getByLabelText(/what went wrong/i), 'Ghost printing')
    const mins = [...document.querySelectorAll('input')].filter((i) => /minutes/i.test(i.getAttribute('aria-label') ?? ''))
    await user.type(mins[0], '30')
    await user.type(screen.getByLabelText(/the failed print weighs/i), '20')
    await answerToday(user)
    await user.click(record())
    await waitFor(() => expect(cap().copy_states).toBe('["reprint","pending","pending","pending","pending"]'))
    expect(cap().qty).toBe(5)
    expect(currentDb.sqlite.prepare("select count(*) n from job_parts where label like 'Cap%'").get()).toEqual({ n: 1 })

    // The good plate fills the failed copy first.
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([CAP_ONLY.replace('0h 41m', '0h 42m')], 'Cap_good.gcode'))
    expect(await screen.findByText(/Fills 1 failed copy of Cap/)).toBeDefined()
    await answerToday(user)
    await user.click(record())
    await waitFor(() => expect(cap().copy_states).toBe('["printed","pending","pending","pending","pending"]'))
  })
})

describe('when it printed is asked, not assumed (CG, 26 Oct)', () => {
  it('will not record a print until the date is given, and today is one click', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    const date = (await screen.findByLabelText(/printed on/i)) as HTMLInputElement
    expect(date.value).toBe('')
    const blocked = screen.getByRole('button', { name: /say when it printed/i }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: /^yesterday$/ }))
    expect(date.value).not.toBe('')
    expect((screen.getByRole('button', { name: /record the print/i }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('duplicates combined into one part (CG, 27 Oct)', () => {
  it('Instance 1 and 2 become one part, keeping every print and the plate', async () => {
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Cap'").get()).toEqual({ copy_states: '["printed"]' }))
    // Leftovers named the way the slicer named them.
    currentDb.sqlite.exec("update job_parts set label = 'Cap (Instance 1)' where label = 'Cap'")
    const data = await import('../lib/data')
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Cap (Instance 2)', qty: 2, note: null })
    cleanup()
    await renderProject(jobId, ctx)
    await showAllParts()
    await user.click(screen.getByLabelText('Pick Cap (Instance 1)'))
    await user.click(screen.getByLabelText('Pick Cap (Instance 2)'))
    const box = screen.getByRole('group', { name: /combine parts/i })
    expect((within(box).getByLabelText(/combine 2 parts into one/i) as HTMLInputElement).value).toBe('Cap')
    // What the project needs, not the parts added up: the larger count, 2.
    expect((within(box).getByLabelText(/copies needed/i) as HTMLInputElement).value).toBe('2')
    expect(box.textContent).toMatch(/become one part: 1 of 2 printed/)
    await user.click(within(box).getByRole('button', { name: /combine into “cap”/i }))
    await waitFor(() =>
      expect(currentDb.sqlite.prepare("select label, qty, copy_states from job_parts where label like 'Cap%'").all()).toEqual([
        { label: 'Cap', qty: 2, copy_states: '["printed","pending"]' },
      ]),
    )
    const capId = (currentDb.sqlite.prepare("select id from job_parts where label = 'Cap'").get() as { id: string }).id
    // The plate still makes it; the print's mark is still on copy 1.
    expect(currentDb.sqlite.prepare('select count(*) n from slice_sections where part_id = ?').get(capId)).toEqual({ n: 1 })
    expect(currentDb.sqlite.prepare("select copies from part_events where part_id = ? and to_status = 'printed'").get(capId)).toEqual({ copies: '1' })
    expect(currentDb.sqlite.prepare("select body from job_events where body like 'Combined%'").get()).toEqual({
      body: 'Combined "Cap (Instance 1)" ×1, "Cap (Instance 2)" ×2 into "Cap" ×2.',
    })
  })
})

describe('a stopped plate with several of the same piece, some good (CG, 27 Oct)', () => {
  it('marks only the objects that came off, copy by copy', async () => {
    const FOUR = [1, 2, 3, 4]
      .map((n) => `; printing object Diagonal (Instance ${n}) id:${n - 1} copy 0`)
      .join('\n') + `
; filament used [g] = 13.6
; total filament used [g] = 13.6
; estimated printing time (normal mode) = 0h 24m
; filament_type = PETG
; printer_model = XL
`
    const { ctx, jobId } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const data = await import('../lib/data')
    await data.addPart(ctx.shop.id, jobId, ctx.profile.id, { label: 'Diagonal', qty: 5, note: null })
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), new File([FOUR], 'Diagonals.gcode'))
    await answerToday(user)
    await user.selectOptions(await screen.findByLabelText(/how it went/i), 'failed')
    const ask = screen.getByRole('group', { name: /what came off ok/i })
    for (const n of [1, 3])
      await user.click(within(within(ask).getByRole('group', { name: new RegExp(`how diagonal \\(instance ${n}\\) came off`, 'i') })).getByRole('button', { name: /came off/i }))
    expect(ask.textContent).toMatch(/2 of 4 came off/)
    await user.type(screen.getByLabelText(/what went wrong/i), 'Ghost printing')
    const mins = [...document.querySelectorAll('input')].filter((i) => /minutes/i.test(i.getAttribute('aria-label') ?? ''))
    await user.type(mins[0], '20')
    await user.type(screen.getByLabelText(/the failed print weighs/i), '10')
    await user.click([...document.querySelectorAll('button')].find((b) => /parts list and record/i.test(b.textContent ?? ''))!)
    await waitFor(() =>
      expect(currentDb.sqlite.prepare("select qty, copy_states from job_parts where label = 'Diagonal'").get()).toEqual({
        qty: 5,
        copy_states: '["printed","printed","reprint","reprint","pending"]',
      }),
    )
  })
})

describe('equipment and hardware (CG, 27 Oct)', () => {
  it('Shop settings: a dryer asks how it is tracked, suggests its numbers, and saves', async () => {
    const { ctx } = await seedShop()
    const user = userEvent.setup()
    const { default: Settings } = await import('./Settings')
    render(
      <MemoryRouter initialEntries={['/settings?tab=machines']}>
        <Routes>
          <Route path="/settings" element={<Settings ctx={ctx as any} onSaved={() => undefined} />} />
        </Routes>
      </MemoryRouter>,
    )
    const pane = await screen.findByRole('region', { name: /other equipment/i })
    await user.click(within(pane).getByRole('button', { name: /add equipment/i }))
    const form = within(pane).getByRole('group', { name: /new equipment/i })
    // A dryer suggests its average draw and logged hours.
    expect((within(form).getByLabelText(/average power/i) as HTMLInputElement).value).toBe('150')
    expect((within(form).getByRole('radio', { name: /log hours as you use it/i }) as HTMLInputElement).checked).toBe(true)
    await user.type(within(form).getByLabelText(/^name$/i), 'Sunlu S4 Pro')
    await user.type(within(form).getByLabelText(/what it cost/i), '140')
    // 0.15 kW x $0.4299 + $140 / 5,000 h = $0.09 an hour
    expect(form.textContent).toMatch(/An hour of it costs \$0\.09/)
    await user.click(within(form).getByRole('button', { name: /^save$/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare('select name, kind, tracking, watts, price, life_hours from equipment').all()).toEqual([
      { name: 'Sunlu S4 Pro', kind: 'dryer', tracking: 'hours', watts: 150, price: 140, life_hours: 5000 },
    ]))
    // Alongside printers needs at least one printer picked.
    await user.click(within(pane).getByRole('button', { name: /add equipment/i }))
    const f2 = within(pane).getByRole('group', { name: /new equipment/i })
    await user.selectOptions(within(f2).getByLabelText(/what it is/i), 'fume')
    expect((within(f2).getByRole('radio', { name: /alongside printers/i }) as HTMLInputElement).checked).toBe(true)
    await user.type(within(f2).getByLabelText(/^name$/i), 'Extractor')
    expect((within(f2).getByRole('button', { name: /pick at least one printer/i }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(within(within(f2).getByRole('group', { name: /printers it serves/i })).getByRole('checkbox'))
    await user.click(within(f2).getByRole('button', { name: /^save$/i }))
    await waitFor(() => expect(currentDb.sqlite.prepare('select count(*) n from equipment_printers').get()).toEqual({ n: 1 }))
  })

  it('Shop settings: a custom piece — name, how many, cost each, markup', async () => {
    const { ctx } = await seedShop()
    const user = userEvent.setup()
    const { default: Settings } = await import('./Settings')
    render(
      <MemoryRouter initialEntries={['/settings?tab=materials']}>
        <Routes>
          <Route path="/settings" element={<Settings ctx={ctx as any} onSaved={() => undefined} />} />
        </Routes>
      </MemoryRouter>,
    )
    const pane = await screen.findByRole('region', { name: /^hardware$/i })
    await user.click(within(pane).getByRole('button', { name: /add hardware/i }))
    const form = within(pane).getByRole('group', { name: /new hardware/i })
    await user.type(within(form).getByLabelText(/what it is/i), '6×2 mm magnet')
    await user.type(within(form).getByLabelText(/how many on hand/i), '200')
    await user.type(within(form).getByLabelText(/cost per unit/i), '0.08')
    await user.clear(within(form).getByLabelText(/markup/i))
    await user.type(within(form).getByLabelText(/markup/i), '25')
    expect(form.textContent).toMatch(/Costs you \$0\.08 each; a client pays \$0\.10/)
    await user.click(within(form).getByRole('button', { name: /^save$/i }))
    expect(await within(pane).findByText(/200 on hand/)).toBeDefined()
  })

  it('on a project: pieces per copy count as copies come off, and dryer hours are logged', async () => {
    const { ctx, jobId, data } = await seedShop()
    const user = userEvent.setup()
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const mag = await (data as any).saveHardware(ctx.shop.id, { name: 'Magnet', unitCost: 0.1, markupPct: 0, onHand: 50, reorderAt: 5 })
    await (data as any).saveEquipment(ctx.shop.id, { name: 'Sunlu S4 Pro', kind: 'dryer', tracking: 'hours', watts: 150, price: 140, lifeHours: 5000, printerIds: [] })
    await renderProject(jobId, ctx)
    await user.upload(screen.getByLabelText(/import sliced files/i), gcodeFile())
    await answerToday(user)
    await user.click(await screen.findByRole('button', { name: /record the print/i }))
    const region = await screen.findByRole('region', { name: /equipment and hardware/i })
    // Buoy shell: 6 magnets a copy; both copies came off.
    const per = within(region).getByRole('group', { name: /hardware per part/i })
    await user.selectOptions(within(per).getByLabelText(/uses hardware/i), within(per).getByRole('option', { name: /buoy shell/i }))
    await user.type(within(per).getByLabelText(/how many/i), '6')
    await user.click(within(per).getByRole('button', { name: /^set$/i }))
    expect(await within(region).findByText(/2 copies off, 12 used/)).toBeDefined()
    expect(currentDb.sqlite.prepare('select hardware_cost from job_actuals where job_id = ?').get(jobId)).toEqual({ hardware_cost: 1.2000000000000002 })
    // The dryer, logged.
    const log = within(region).getByRole('group', { name: /log equipment hours/i })
    await user.type(within(log).getByLabelText('How long'), '2')
    await user.click(within(log).getByRole('button', { name: /log it/i }))
    await waitFor(() => expect((currentDb.sqlite.prepare('select equipment_hours from job_actuals where job_id = ?').get(jobId) as any).equipment_hours).toBe(2))
    await waitFor(() => expect(region.textContent).toMatch(/Sunlu S4 Pro — 2h/))
    expect(mag).toBeDefined()
  })
})

describe('a failed piece and the later print that replaced it (CG, 27 Nov)', () => {
  it('asks on failing whether a later print of the piece was the replacement, links the two, and undoes', async () => {
    // jsdom has <dialog> without showModal/close (see Jobs.guide.render.test).
    const proto = window.HTMLDialogElement.prototype
    proto.showModal ??= function (this: HTMLDialogElement) { this.open = true }
    proto.close ??= function (this: HTMLDialogElement) { this.open = false }
    const { ctx, jobId, data } = await seedShop()
    const { importPlateFile, recordConnectPrint } = await import('../lib/plateSync')
    const plate = async (name: string, text: string) => {
      const f = new File([text], name, { type: 'text/plain' })
      return (await importPlateFile(ctx, jobId, f, null, data as never)).importId
    }
    // Oct 30 prints the buoy and is recorded clean; Nov 9 prints it again
    // (a different file), which fills nothing -- the cross-member's story.
    const first = await plate('Reef buoy_sliced.gcode', GCODE)
    await recordConnectPrint(ctx, jobId, first, { printedOn: '2026-10-30', minutes: 60, outcome: 'success' }, data as never)
    const second = await plate('Reef buoy again_sliced.gcode', GCODE + '\n; sliced again\n')
    await recordConnectPrint(ctx, jobId, second, { printedOn: '2026-11-09', minutes: 60, outcome: 'success' }, data as never)
    await data.updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, 'review')
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const onPlate = async (id: string) => within(await screen.findByTestId(`plate-${id}`))
    const capState = () => currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Cap'").get()

    // Fail Cap on Oct 30: the question pops up first, over the page.
    const failCap = async () => user.click(within((await onPlate(first)).getByTestId('piece-cap')).getByRole('button', { name: /^✕ fail$/i }))
    await failCap()
    let ask = await screen.findByRole('dialog', { name: /was this piece printed again/i })
    expect(within(ask).getByText(/2026-11-09/)).toBeTruthy()
    // Cancel leaves the piece alone: no form, nothing written.
    await user.click(within(ask).getByRole('button', { name: /cancel — don't fail it/i }))
    expect(screen.queryByRole('dialog', { name: /was this piece printed again/i })).toBeNull()
    expect((await onPlate(first)).queryByLabelText(/what went wrong with cap/i)).toBeNull()
    expect(capState()).toEqual({ copy_states: '["printed"]' })
    // Escape is Cancel too.
    await failCap()
    ask = await screen.findByRole('dialog', { name: /was this piece printed again/i })
    fireEvent(ask, new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /was this piece printed again/i })).toBeNull())

    await failCap()
    ask = await screen.findByRole('dialog', { name: /was this piece printed again/i })
    await user.click(within(ask).getByRole('button', { name: /yes — this print replaced it/i }))
    // Then how the replacement came off -- asked, not assumed.
    ask = await screen.findByRole('dialog', { name: /how did the replacement come off/i })
    await user.click(within(ask).getByRole('button', { name: /i'll check it later/i }))
    const p1 = await onPlate(first)
    expect(p1.getByTestId('replacement-answer').textContent).toMatch(/Replaced by the 2026-11-09 .* check it on its plate/)
    await user.type(p1.getByLabelText(/what went wrong with cap/i), 'Warped corner')
    await user.click(p1.getByRole('button', { name: /fail it — replaced/i }))
    await waitFor(() => expect(capState()).toEqual({ copy_states: '["printed"]' }))

    // Oct 30 says where it went; Nov 9 has the piece to check.
    await (await onPlate(first)).findByText(/failed here — reprinted on 2026-11-09/i)
    const p2 = await onPlate(second)
    expect(within(p2.getByTestId('piece-cap')).getByRole('button', { name: /pass/i })).toBeTruthy()

    // Wrong print: undo -- failed on Oct 30 again, still to reprint.
    await user.click((await onPlate(first)).getByRole('button', { name: /undo the replacement of cap/i }))
    await waitFor(() => expect(capState()).toEqual({ copy_states: '["reprint"]' }))
    await (await onPlate(first)).findByText(/failed — going back/i)

    // From the Nov 9 side: undo the fail, then say this print replaced it.
    await user.click((await onPlate(first)).getByRole('button', { name: /undo fail on cap/i }))
    await waitFor(() => expect(capState()).toEqual({ copy_states: '["printed"]' }))
    await user.click(within((await onPlate(second)).getByTestId('piece-cap')).getByRole('button', { name: /replaced a bad one/i }))
    // Straight to how this one came off: it is the piece in hand. Good -- matched and passed at once.
    ask = await screen.findByRole('dialog', { name: /how did the replacement come off/i })
    await user.click(within(ask).getByRole('button', { name: /good — pass it/i }))
    const p2b = await onPlate(second)
    expect(p2b.getByTestId('replacement-answer').textContent).toMatch(/came off good — it passes/)
    await user.type(p2b.getByLabelText(/what went wrong with cap/i), 'Layer shift')
    await user.click(p2b.getByRole('button', { name: /fail it — replacement passes/i }))
    await waitFor(() => expect(capState()).toEqual({ copy_states: '["passed"]' }))
    await (await onPlate(first)).findByText(/failed here — reprinted on 2026-11-09/i)
    await (await onPlate(second)).findByText(/✓ passed/)
    const notes = currentDb.sqlite.prepare("select e.note from part_events e join job_parts p on p.id = e.part_id where p.label = 'Cap' and e.note is not null order by e.id").all() as { note: string }[]
    expect(notes.slice(-2).map((n) => n.note)).toEqual([expect.stringMatching(/Replaced by the 2026-11-09/), 'The replacement came off good.'])
  }, 30_000)
})

describe('each print of a plate has its own pieces (Chach, 21 Dec 2026)', () => {
  it('folds them under their print, and failing one fails it on that print', async () => {
    const { ctx, jobId, data } = await seedShop('inhouse')
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const { importPlateFile, recordConnectPrint } = await import('../lib/plateSync')
    const plate = async (name: string, text: string) =>
      (await importPlateFile(ctx, jobId, new File([text], name, { type: 'text/plain' }), null, data as never)).importId
    // The Hawai'i 1:900k set: another plate filled the build sheet first, then
    // this one was canceled at 4 minutes and printed clean the same day.
    const other = await plate('Set again.gcode', GCODE + '\n; sliced again\n')
    await recordConnectPrint(ctx, jobId, other, { printedOn: '2026-12-20', minutes: 340, outcome: 'success' }, data as never)
    const set = await plate('Set.gcode', GCODE)
    const good = await recordConnectPrint(ctx, jobId, set, { printedOn: '2026-12-15', minutes: 338, outcome: 'success' }, data as never)
    const bad = await recordConnectPrint(ctx, jobId, set, { printedOn: '2026-12-15', minutes: 4, grams: 1, outcome: 'cancelled', note: 'Cancelled' }, data as never)
    const user = userEvent.setup()
    await renderProject(jobId, ctx)

    const p = within(await screen.findByTestId(`plate-${set}`))
    // The heading speaks for the good print, and says there was a bad one.
    expect(p.getByTestId(`plate-status-${set}`).textContent).toBe('printed · 1 of 2 prints came off')
    expect(p.getByTestId(`plate-stats-${set}`).textContent).toMatch(/5h 38m/)
    // The clean print filled what this same plate failed: that is not a reprint
    // to flag, and the count of prints is said once.
    expect(p.queryByText(/reprint/i)).toBeNull()
    expect(p.getByTestId(`plate-stats-${set}`).textContent).not.toMatch(/Prints/)

    const badLine = within(p.getByTestId(`print-${bad.runId}`))
    const goodLine = within(p.getByTestId(`print-${good.runId}`))
    expect(p.queryByTestId('piece-cap'), 'folded').toBeNull()
    await user.click(await badLine.findByRole('button', { name: /pieces of the 2026-12-15 print: none of 3 came off/i }))
    expect(badLine.getByTestId('piece-cap').textContent).toMatch(/failed with this print/)
    expect(badLine.queryByRole('button', { name: /✕ fail/i }), 'nothing left to fail').toBeNull()
    expect(goodLine.queryByTestId('piece-cap')).toBeNull()

    await user.click(goodLine.getByRole('button', { name: /pieces of the 2026-12-15 print: all 3 came off/i }))
    const cap = goodLine.getByTestId('piece-cap')
    expect(cap.textContent).toMatch(/came off/)
    if (process.env.SHOT) (await import('node:fs')).writeFileSync(process.env.SHOT, document.body.innerHTML)

    // Failing it here is about this print, not the Dec 20 one.
    await user.click(within(cap).getByRole('button', { name: /✕ fail/i }))
    expect((p.getByLabelText('Cap came off') as HTMLInputElement).checked).toBe(false)
    await user.type(p.getByLabelText(/what went wrong/i), 'Warped')
    await user.click(p.getByRole('button', { name: /save the correction/i }))
    await goodLine.findByRole('button', { name: /2 of 3 came off/i })
    const failedOn = () => currentDb.sqlite.prepare("select run_id from made_items where label = 'Cap' and status = 'failed' order by run_id").all().map((r) => (r as { run_id: string }).run_id)
    expect(failedOn()).toEqual([bad.runId, good.runId].sort())
    expect(currentDb.sqlite.prepare("select copy_states from job_parts where label = 'Cap'").get()).toEqual({ copy_states: '["printed"]' })

    // Failing a second piece keeps the first one failed.
    await user.click(within(goodLine.getByTestId('piece-buoy shell')).getByRole('button', { name: /✕ fail/i }))
    expect((p.getByLabelText('Cap came off') as HTMLInputElement).checked).toBe(false)
    await user.click(p.getByRole('button', { name: /save the correction/i }))
    await goodLine.findByRole('button', { name: /1 of 3 came off/i })
    expect(failedOn()).toEqual([bad.runId, good.runId].sort())

    // Made lists them by print too.
    const made = screen.getByRole('region', { name: 'Made' })
    expect(within(within(made).getByTestId(`made-${good.runId}`)).getAllByRole('checkbox', { hidden: true })).toHaveLength(2)
    expect(within(made).getByTestId(`lost-${bad.runId}`).textContent).toMatch(/2026-12-15.*3 failed/)
  }, 30_000)
})

describe('a plate that failed and then printed clean (Chach, 22 Dec 2026)', () => {
  it('is not called a reprint, and says what its pieces share once', async () => {
    const { ctx, jobId, data } = await seedShop('inhouse')
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    const { importPlateFile, recordConnectPrint } = await import('../lib/plateSync')
    const text =
      ['Lānaʻi (Lanai)', 'Oʻahu (Oahu)', 'Maui', 'Kauaʻi (Kauai)', 'Niʻihau (Niihau)']
        .map((n, i) => `; printing object ${n} PIECE 1-740k id:${i} copy 0\n`)
        .join('') + GCODE.slice(GCODE.indexOf('; filament used'))
    const { importId } = await importPlateFile(ctx, jobId, new File([text], 'Old name.gcode', { type: 'text/plain' }), null, data as never)
    await recordConnectPrint(ctx, jobId, importId, { printedOn: '2026-12-09', minutes: 82, grams: 27, outcome: 'cancelled', note: 'Spool jam' }, data as never)
    const good = await recordConnectPrint(ctx, jobId, importId, { printedOn: '2026-12-10', minutes: 467, outcome: 'success' }, data as never)
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const p = within(await screen.findByTestId(`plate-${importId}`))
    expect(p.getByText('5 pieces: Lānaʻi, Oʻahu, Maui +2 · PIECE 1:740k')).toBeDefined()
    expect(p.queryByText(/reprint/i)).toBeNull()
    // Correcting opens under the print it is about, asking only what can change.
    await user.click(p.getByRole('button', { name: /correct the print of 2026-12-10/i }))
    expect(p.getByTestId(`print-${good.runId}`).nextElementSibling?.textContent).toMatch(/^Correcting this print/)
    expect(p.queryByLabelText('Machine')).toBeNull()
  })
})

describe('a set goes on the Shelf in one step (Chach, 22 Dec 2026)', () => {
  it('makes one unit per print at everything in it, with no assembly to set up', async () => {
    const { ctx, jobId, data } = await seedShop('inhouse')
    currentDb.sqlite.exec('update materials set on_hand = 1000')
    currentDb.sqlite.prepare("update jobs set title = 'Reef Set 1:900k' where id = ?").run(jobId)
    const { importPlateFile, recordConnectPrint } = await import('../lib/plateSync')
    const one = GCODE.replaceAll('Buoy shell id:0 copy 1', 'Mast id:2 copy 0')
    const { importId } = await importPlateFile(ctx, jobId, new File([one], 'Set.gcode', { type: 'text/plain' }), null, data as never)
    for (const printedOn of ['2026-12-15', '2026-12-20'])
      await recordConnectPrint(ctx, jobId, importId, { printedOn, minutes: 340, outcome: 'success' }, data as never)
    const user = userEvent.setup()
    await renderProject(jobId, ctx)
    const made = await screen.findByRole('region', { name: 'Made' })
    await user.click(await within(made).findByRole('button', { name: /pick all/i }))
    await user.selectOptions(within(made).getByLabelText(/send to/i), 'shelf:new')
    const as = within(made).getByRole('group', { name: /sell them as/i })
    expect(within(as).getByRole('button', { name: /2 sets, one per print/ }).getAttribute('aria-pressed')).toBe('true')
    if (process.env.SHOT2) (await import('node:fs')).writeFileSync(process.env.SHOT2, document.body.innerHTML)
    await user.click(within(made).getByRole('button', { name: /^send$/i }))
    await within(made).findByText(/2 sets of Reef Set 1:900k on the shelf/)
    const [product, ...more] = await data.listShelf(ctx.shop.id)
    expect(more).toEqual([])
    expect(product.name).toBe('Reef Set 1:900k')
    expect(product.batches.map((x) => x.units_left)).toEqual([1, 1])
    const all = currentDb.sqlite.prepare('select sum(unit_cost) as c from made_items').get() as { c: number }
    expect(product.batches.reduce((t, x) => t + Number(x.unit_cost), 0)).toBeCloseTo(all.c, 4)
    expect(currentDb.sqlite.prepare("select count(*) as n from made_items where status = 'made'").get()).toEqual({ n: 0 })
  })
})

describe('a client project, walked down its page from Intake to Delivered (Chach, 22 Dec 2026)', () => {
  it('ends every stage on one button, off until its checks are done, each reason leading somewhere', { timeout: 60000 }, async () => {
    const { ctx, jobId, data } = await seedShop()
    const sql = (q: string) => currentDb.sqlite.exec(q)
    sql(`update jobs set phase = 'intake' where id = '${jobId}'`)
    const me = ctx.profile.id
    const tick = (phase: string, key: string, note: string | null = null) =>
      data.setGateItem(ctx.shop.id, jobId, me, phase as never, key, true, note)
    const stages: [string, string, () => Promise<unknown>][] = [
      ['intake', 'Client approval', () =>
        data.updateProjectFields(ctx.shop.id, jobId, { brief: 'Three markers for the reef, yellow.', poc: 'Lani', neededBy: '2099-01-15' } as never, me)],
      ['approval', 'Design', async () => {
        sql("update quotes set status = 'accepted', total = 120, deposit_due = 0")
        await tick('approval', 'accepted', 'Email')
        await data.updateProjectFields(ctx.shop.id, jobId, { windowLocked: true } as never, me)
      }],
      ['design', 'Scheduled', async () => { await tick('design', 'model'); await tick('design', 'signoff', 'Email') }],
      ['scheduled', 'In build', async () => {
        await data.updateProjectFields(ctx.shop.id, jobId, { printerId: ctx.printers[0].id } as never, me)
        await data.skipGateItem(jobId, me, 'scheduled', 'material', 'Material', 'Spool on its way')
      }],
      ['building', 'Review', async () => {
        await tick('building', 'started')
        await tick('building', 'failures', 'None')
        await data.recordPrintRun(ctx.shop.id, jobId, me, {
          printerId: ctx.printers[0].id, materialId: ctx.materials[0].id, hours: 3, unitsUsed: 90,
          outcome: 'success', failureReason: null, note: null, startedAt: null,
        })
      }],
      ['review', 'Delivered', async () => {
        for (const k of ['qc', 'finishing', 'photos']) await tick('review', k)
        await tick('review', 'hours', 'As quoted')
        await data.updateProjectFields(ctx.shop.id, jobId, { deliveryOn: '2026-12-22', deliveryHow: 'Post' } as never, me)
        // Everything but the lesson is not enough.
        cleanup()
        await renderProject(jobId, ctx)
        expect((await screen.findByRole('button', { name: /^move to delivered/i }) as HTMLButtonElement).disabled).toBe(true)
        await tick('review', 'learned', 'Print them flat')
      }],
    ]
    const user = userEvent.setup()
    for (const [phase, next, work] of stages) {
      cleanup()
      await renderProject(jobId, ctx)
      const name = new RegExp(`^move to ${next}`, 'i')
      const go = () => screen.getByRole('button', { name }) as HTMLButtonElement
      await waitFor(() => expect(go().disabled, phase).toBe(true))
      expect(screen.getByRole('status', { name: /what is next/i }).textContent).toMatch(new RegExp(`left before ${next}`))
      for (const li of document.querySelectorAll('.blockbar li')) expect(li.textContent, phase).toMatch(/Go to|tick it below/)
      expect(screen.queryAllByRole('button', { name: /^move back…/i })).toHaveLength(phase === 'intake' ? 0 : 1)
      await work()
      cleanup()
      await renderProject(jobId, ctx)
      await waitFor(() => expect(go().disabled, phase).toBe(false))
      await user.click(go())
      await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull())
    }
    expect(currentDb.sqlite.prepare('select phase from jobs where id = ?').get(jobId)).toEqual({ phase: 'delivered' })
    expect(screen.getByRole('status', { name: /what is next/i }).textContent).toMatch(/not settled yet.*still owed/)
  })
})

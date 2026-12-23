// @vitest-environment jsdom
/**
 * The Shelf, read the way a person reads it.
 *
 * Every number on this screen is one somebody will act on -- whether a
 * market day was worth doing, whether to print more, whether the evening
 * spent designing it has come back. So these assertions are about the
 * figures as they appear, not about the functions behind them: the arithmetic
 * is already proven in selling.test.ts, and what is left to get wrong is
 * showing the right number in the wrong place.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { makeCtx } from '../lib/fixtures'
import { makeMoney } from '../lib/pricing'
import type { ChannelRow, ProductRow, SaleRow } from '../lib/data.types'

let products: ProductRow[] = []
let channels: ChannelRow[] = []
let sales: SaleRow[] = []

const listShelf = vi.fn(async () => products)
const listChannels = vi.fn(async () => channels)
const listSales = vi.fn(async () => sales)
const recordSale = vi.fn(async () => 'sale-1')
const deleteSale = vi.fn(async () => {})
const saveProduct = vi.fn(async () => 'prod-new')
const saveBatch = vi.fn(async () => 'batch-new')
const saveChannel = vi.fn(async () => channels[0])
const updateProduct = vi.fn(async () => {})
const addProductPhotos = vi.fn(async () => {})
const removeProductPhoto = vi.fn(async () => {})
const coverProductPhoto = vi.fn(async () => {})
const matchShelfPhotos = vi.fn(async () => ({ matched: 0, need: [] as string[] }))
const listClients = vi.fn(async () => [
  { id: 'cl-kai', name: 'Kai Akana', email: 'kai@example.com', phone: null, kind: 'individual', projects: 0, active: 0, value: 0, owed: 0, lastActivity: null },
])
const settleReservation = vi.fn(async () => {})
const setSalePerson = vi.fn(async () => {})
const recolorPieces = vi.fn(async () => 'batch-split')
const BLUE = { id: 'c-blue', name: 'Blue', hex: '#2f7fd6', etsy_color: 'Blue', sort: 1, archived: 0 }
const GREEN = { id: 'c-green', name: 'Green', hex: '#3fa66a', etsy_color: 'Green', sort: 2, archived: 0 }
let colors = [BLUE, GREEN]
let families: { id: string; name: string; series_id: string | null; sort: number; archived: number }[] = []
const listColors = vi.fn(async () => colors)
const listFamilies = vi.fn(async () => families)
const listSeries = vi.fn(async () => [{ id: 's-bathy', name: 'BathyTopo', brief: null, parentId: null, createdAt: '', archivedAt: null }])
const listJobs = vi.fn(async () => [] as unknown[])
const saveFamily = vi.fn(async () => 'fam-new')
const deleteFamily = vi.fn(async () => {})

vi.mock('../lib/data', async () => {
  const types = await import('../lib/data.types')
  return {
    ...types,
    listShelf, listChannels, listSales, recordSale, deleteSale,
    saveProduct, saveBatch, saveChannel, updateProduct, matchShelfPhotos, addProductPhotos, removeProductPhoto, coverProductPhoto,
    listClients, settleReservation, setSalePerson, recolorPieces,
    listColors, listFamilies, listSeries, listJobs, saveFamily, deleteFamily,
  }
})

/** The fixture shop invoices in euros, which is the point: every figure
 *  below is checked in the shop's OWN currency rather than against a
 *  dollar sign somebody hardcoded. */
const { money } = makeMoney(makeCtx().shop.currency, makeCtx().shop.locale)

/**
 * Intl puts a non-breaking space between the figure and the symbol, and
 * testing-library's default normalizer does not collapse one. Comparing the
 * two without agreeing on that is a test that fails on a space.
 */
const flat = (t: string) => t.replace(/\u00a0/g, ' ').trim()
const NB = { normalizer: flat }
const m = (n: number) => flat(money(n))

const ETSY: ChannelRow = { id: 'ch-etsy', name: 'Etsy', fee_pct: 9.5, fee_flat: 0.45, archived: 0 }

/** Forty made at $1.15, twelve sold at $9 through Etsy. */
function keychains(): ProductRow[] {
  return [
    {
      id: 'prod-1',
      name: 'Hex keychain',
      design_job_id: 'job-1',
      design_cost: 150,
      design_hours: 6,
      archived: 0,
      batches: [
        {
          id: 'batch-1',
          product_id: 'prod-1',
          job_id: 'job-1',
          units_made: 40,
          unit_cost: 1.15,
          made_on: '2026-09-01',
          note: null,
          units_sold: 12,
          units_left: 28,
          revenue: 108,
          fees: 10.71,
          cost_of_sold: 13.8,
          estimated: false,
        },
      ],
    },
  ]
}

async function renderShelf() {
  vi.resetModules()
  const { default: Shelf } = await import('./Shelf')
  render(
    <MemoryRouter>
      <Shelf ctx={makeCtx()} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  products = []
  channels = []
  sales = []
})

describe('an empty shelf', () => {
  it('says what this half of the business is for, rather than showing a blank table', async () => {
    await renderShelf()
    expect(await screen.findByText(/Nothing on the shelf yet/i)).toBeDefined()
    expect(document.body.textContent).toMatch(/after the stall's cut/i)
    expect(document.body.textContent).toMatch(/unsold stock/i)
  })
})

describe('what a product has actually done', () => {
  beforeEach(() => {
    products = keychains()
    channels = [ETSY]
    sales = [
      {
        id: 'sale-1',
        batch_id: 'batch-1',
        channel_id: 'ch-etsy',
        channel_name: 'Etsy',
        units: 12,
        unit_price: 9,
        fee_total: 10.71,
        sold_on: '2026-09-14',
        note: null,
      },
    ]
  })

  it('reports what was kept after the platform took its cut, not the takings', async () => {
    await renderShelf()
    const row = (await screen.findByText('Hex keychain')).closest('tr') as HTMLTableRowElement

    // $108 came in. Etsy took $10.71. Twelve units cost $13.80 to make.
    // The number that matters is the third one, and a shop that reads the
    // first one thinks the day went 30% better than it did.
    expect(within(row).getByText(m(108), NB)).toBeDefined()
    expect(within(row).getByText(`−${m(10.71)}`, NB)).toBeDefined()
    expect(within(row).getByText(m(83.49), NB)).toBeDefined()
  })

  it('counts the cost of what SOLD, and shows the rest as stock', async () => {
    await renderShelf()
    const row = (await screen.findByText('Hex keychain')).closest('tr') as HTMLTableRowElement
    // Twenty-eight left at $1.15 is $32.20 of money already spent that has
    // not come back. Not a loss -- a shelf.
    expect(within(row).getByText(m(32.2), NB)).toBeDefined()
  })

  it('says how far the design has paid itself back, in money rather than a bar', async () => {
    await renderShelf()
    const row = (await screen.findByText('Hex keychain')).closest('tr') as HTMLTableRowElement
    expect(within(row).getByText(`${m(83.49)} of ${m(150)}`, NB)).toBeDefined()
  })
})

describe('recording a sale', () => {
  beforeEach(() => {
    products = keychains()
    channels = [ETSY]
  })

  it('shows the cut before it is recorded, not after', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))

    await user.clear(screen.getByLabelText(/how many/i))
    await user.type(screen.getByLabelText(/how many/i), '10')
    await user.type(screen.getByLabelText(/price each/i), '10')
    await user.selectOptions(screen.getByLabelText(/where/i), 'ch-etsy')

    // $100 in, $9.95 to Etsy, $90.05 kept -- said out loud before somebody
    // commits to the price, which is the only moment it can change anything.
    await waitFor(() => expect(screen.getByText(m(100), NB)).toBeDefined())
    expect(screen.getByText(`−${m(9.95)}`, NB)).toBeDefined()
    expect(screen.getByText(m(90.05), NB)).toBeDefined()
  })

  it('sends the sale against the batch, at the price and channel chosen', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))

    await user.clear(screen.getByLabelText(/how many/i))
    await user.type(screen.getByLabelText(/how many/i), '10')
    await user.type(screen.getByLabelText(/price each/i), '10')
    await user.selectOptions(screen.getByLabelText(/where/i), 'ch-etsy')
    await user.click(screen.getByRole('button', { name: /record it/i }))

    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    const [, input] = recordSale.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(input.batchId).toBe('batch-1')
    expect(input.channelId).toBe('ch-etsy')
    expect(input.units).toBe(10)
    expect(input.unitPrice).toBe(10)
    // The fee is NOT sent: it is worked out and frozen by the backend from
    // the channel, so a screen can never disagree with what was stored.
    expect(Object.keys(input)).not.toContain('feeTotal')
  })

  it('will not offer to sell more than are on the shelf', async () => {
    const user = userEvent.setup()
    products[0].batches[0].units_left = 0
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    const btn = (await screen.findByRole('button', { name: /all sold/i })) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })
})

describe('a channel that takes nothing', () => {
  it('says so, because silence there reads as profit that is not real', async () => {
    products = keychains()
    channels = [{ id: 'ch-site', name: 'My own site', fee_pct: 0, fee_flat: 0, archived: 0 }]
    await renderShelf()
    expect(await screen.findByText('My own site')).toBeDefined()
    expect(document.body.textContent).toMatch(/reading high until you say so/i)
  })
})

describe('stock that predates Guma', () => {
  it('is counted, and labelled as the estimate it is', async () => {
    products = keychains()
    products[0].batches[0].job_id = null
    products[0].batches[0].estimated = true
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    expect(await screen.findByText(/cost estimated/i)).toBeDefined()
  })
})

describe('editing a product', () => {
  beforeEach(() => {
    products = keychains()
    channels = [ETSY]
  })

  it('renames it in place', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /^rename$/i }))
    const input = screen.getByLabelText(/product name/i)
    await user.clear(input)
    await user.type(input, 'Hex keychain, large')
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    await waitFor(() => expect(updateProduct).toHaveBeenCalled())
    const [, id, patch] = updateProduct.mock.calls[0] as unknown as [string, string, Record<string, unknown>]
    expect(id).toBe('prod-1')
    expect(patch).toEqual({ name: 'Hex keychain, large' })
  })

  it('shows the picture on the row once there is one', async () => {
    products[0].photo = 'data:image/jpeg;base64,AAA'
    await renderShelf()
    const row = (await screen.findByText('Hex keychain')).closest('tr') as HTMLTableRowElement
    expect(row.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,AAA')
  })

  it('offers a picture when there is none', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    expect(await screen.findByText(/add a picture/i)).toBeDefined()
  })
})

describe('shipping on a sale', () => {
  beforeEach(() => {
    products = keychains()
    channels = [ETSY]
  })

  it('counts postage in what you keep, and sends both figures', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    await user.type(screen.getByLabelText(/price each/i), '20')
    await user.type(screen.getByLabelText(/shipping the buyer paid/i), '5')
    await user.type(screen.getByLabelText(/shipping you paid/i), '4')
    // 20 in, +5 postage, -4 label = 21 kept (direct, no fee)
    await waitFor(() => expect(screen.getByText(m(21), NB)).toBeDefined())
    await user.click(screen.getByRole('button', { name: /record it/i }))
    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    const [, input] = recordSale.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(input.shippingCharged).toBe(5)
    expect(input.shippingCost).toBe(4)
  })
})

describe('pictures from the project', () => {
  it('asks for plate pictures when a product has none, and reloads when one is found', async () => {
    products = keychains()
    matchShelfPhotos.mockResolvedValueOnce({ matched: 1, need: [] })
    await renderShelf()
    await waitFor(() => expect(matchShelfPhotos).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(listShelf.mock.calls.length).toBeGreaterThanOrEqual(2))
  })
  it('asks once per visit, even when products already have pictures (a new plate may have come in)', async () => {
    products = keychains()
    products[0].photo = 'data:x'
    products[0].photos = [{ id: 'ph1', image: 'data:x', import_id: null }]
    await renderShelf()
    await screen.findByText('Hex keychain')
    await waitFor(() => expect(matchShelfPhotos).toHaveBeenCalledTimes(1))
  })
})

describe('several pictures (CG, 22 Oct)', () => {
  beforeEach(() => {
    products = keychains()
    products[0].photos = [
      { id: 'ph1', image: 'data:frame', import_id: 'imp-1' },
      { id: 'ph2', image: 'data:bathy', import_id: 'imp-2' },
      { id: 'ph3', image: 'data:real', import_id: null },
    ]
    products[0].photo = 'data:frame'
  })

  it('shows every picture, cover first, and says how many on the row', async () => {
    const user = userEvent.setup()
    await renderShelf()
    const row = (await screen.findByText('Hex keychain')).closest('tr') as HTMLTableRowElement
    expect(within(row).getByText(/3 pictures/)).toBeDefined()
    await user.click(screen.getByText('Hex keychain'))
    const imgs = screen.getAllByRole('img', { name: /Hex keychain, picture/ })
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual(['data:frame', 'data:bathy', 'data:real'])
    expect(screen.getAllByText(/from a plate/).length).toBe(2)
  })

  it('makes one the cover, and removes one', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(screen.getAllByRole('button', { name: /make cover/i })[1])
    await waitFor(() => expect(coverProductPhoto).toHaveBeenCalledWith(expect.anything(), 'ph3'))
    await user.click(screen.getByRole('button', { name: /remove picture 2/i }))
    await waitFor(() => expect(removeProductPhoto).toHaveBeenCalledWith(expect.anything(), 'ph2'))
  })

  it('opens a picture larger, and steps to the next', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(screen.getByRole('img', { name: /Hex keychain, picture 1/ }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/1 of 3/)).toBeDefined()
    await user.click(within(dialog).getByRole('button', { name: /next picture/i }))
    expect(within(dialog).getByText(/2 of 3/)).toBeDefined()
  })
})

describe('who a piece went to (CG, 22 Nov)', () => {
  beforeEach(() => {
    products = keychains()
  })

  it('a sale can name the buyer, and a known name says it is on file', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    await user.type(screen.getByLabelText(/price each/i), '9')
    await user.click(screen.getByRole('button', { name: /who bought it/i }))
    await user.type(screen.getByLabelText(/^name$/i), 'Kai Akana')
    expect(await screen.findByTestId('person-known')).toBeDefined()
    await user.click(screen.getByRole('button', { name: /record it/i }))
    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    const [, input] = recordSale.mock.calls[0] as unknown as [string, Record<string, any>]
    expect(input.kind).toBe('sale')
    expect(input.person.name).toBe('Kai Akana')
  })

  it('a reservation needs a name before it can be held', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    await user.click(screen.getByRole('button', { name: /reserve for someone/i }))
    const hold = screen.getByRole('button', { name: /hold it/i }) as HTMLButtonElement
    expect(hold.disabled).toBe(true)
    await user.type(screen.getByLabelText(/reserved for/i), 'Leilani')
    expect(hold.disabled).toBe(false)
    await user.click(hold)
    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    const [, input] = recordSale.mock.calls[0] as unknown as [string, Record<string, any>]
    expect(input).toMatchObject({ kind: 'reserved', person: { name: 'Leilani' } })
  })

  it('a donation sends no price and no channel', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    await user.click(screen.getByRole('button', { name: /^donated$/i }))
    expect(screen.queryByLabelText(/price each/i)).toBeNull()
    await user.type(screen.getByLabelText(/^name$/i), 'Maui Ocean Center')
    await user.click(screen.getByRole('button', { name: /record it/i }))
    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    const [, input] = recordSale.mock.calls[0] as unknown as [string, Record<string, any>]
    expect(input).toMatchObject({ kind: 'donation', unitPrice: 0, channelId: null, person: { name: 'Maui Ocean Center', kind: 'nonprofit' } })
  })

  it('a held piece is settled from its line: they paid', async () => {
    sales = [
      { id: 'hold-1', batch_id: 'batch-1', channel_id: null, channel_name: null, units: 1, unit_price: 20, fee_total: 0, sold_on: '2026-11-20', note: null, kind: 'reserved', client_id: 'cl-kai', client_name: 'Kai Akana', followed_up_on: null },
    ]
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    const line = await screen.findByTestId('sale-line')
    expect(line.textContent).toMatch(/Reserved/)
    expect(line.textContent).toMatch(/Kai Akana/)
    await user.click(within(line).getByRole('button', { name: /they paid/i }))
    await user.click(within(line).getByRole('button', { name: /record the sale/i }))
    await waitFor(() => expect(settleReservation).toHaveBeenCalled())
    const [, id, how] = settleReservation.mock.calls[0] as unknown as [string, string, Record<string, unknown>]
    expect(id).toBe('hold-1')
    expect(how).toMatchObject({ as: 'sale', unitPrice: 20 })
  })
})


describe('which piece left, by color (CG, 17 and 19 Dec 2026)', () => {
  /** Maui hang + magnet: 2 blue and 1 green, split into two batches. */
  function maui(familyId: string | null = null): ProductRow[] {
    const base = keychains()[0].batches[0]
    return [
      {
        id: 'prod-maui', name: 'Maui – Hang + magnet · 1:465k', design_job_id: null, design_cost: null, design_hours: null, archived: 0,
        family_id: familyId, scale: '1:465k',
        batches: [
          { ...base, id: 'b-blue', product_id: 'prod-maui', units_made: 2, units_sold: 0, units_left: 2, revenue: 0, fees: 0, cost_of_sold: 0, color_id: 'c-blue' },
          { ...base, id: 'b-green', product_id: 'prod-maui', units_made: 1, units_sold: 0, units_left: 1, revenue: 0, fees: 0, cost_of_sold: 0, color_id: 'c-green' },
        ],
      },
    ]
  }

  beforeEach(() => {
    colors = [BLUE, GREEN]
    families = []
  })

  it('the row shows what is left in each color', async () => {
    products = maui()
    await renderShelf()
    await screen.findByText('Maui – Hang + magnet · 1:465k')
    expect(screen.getByRole('button', { name: /^blue 2$/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^green 1$/i })).toBeTruthy()
  })

  it('the dialog offers each color, and the sale goes against the one picked', async () => {
    const user = userEvent.setup()
    products = maui()
    await renderShelf()
    await user.click(await screen.findByText('Maui – Hang + magnet · 1:465k'))
    await user.click((await screen.findAllByRole('button', { name: /donate, reserve, or sold/i }))[0])
    const pick = screen.getByRole('group', { name: /which piece/i })
    expect(within(pick).getByRole('button', { name: /blue · 2 left/i }).getAttribute('aria-pressed')).toBe('true')
    await user.click(within(pick).getByRole('button', { name: /green · 1 left/i }))
    await user.click(screen.getByRole('button', { name: /^donated$/i }))
    await user.click(screen.getByRole('button', { name: /record it/i }))
    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    const [, input] = recordSale.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(input.batchId).toBe('b-green')
    expect(input.kind).toBe('donation')
  })

  it('no choice to make, no chips', async () => {
    const user = userEvent.setup()
    products = keychains()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    expect(screen.queryByRole('group', { name: /which piece/i })).toBeNull()
  })

  it('sets the color of some pieces from under the batch, with a tap', async () => {
    const user = userEvent.setup()
    products = keychains()
    products[0].batches[0] = { ...products[0].batches[0], units_made: 3, units_sold: 0, units_left: 3 }
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /set color/i }))
    const n = screen.getByLabelText(/how many of the 3 here/i)
    await user.clear(n)
    await user.type(n, '1')
    await user.click(within(screen.getByRole('group', { name: /^color$/i })).getByRole('button', { name: /^green$/i }))
    await waitFor(() => expect(recolorPieces).toHaveBeenCalledWith(makeCtx().shop.id, 'batch-1', 1, 'c-green'))
  })
})

describe('families (CG, 19 Dec 2026)', () => {
  beforeEach(() => {
    colors = [BLUE, GREEN]
    families = [{ id: 'fam-maui', name: 'Maui', series_id: 's-bathy', sort: 0, archived: 0 }]
  })

  it('a family is one row under its series that opens into its sizes, short-named', async () => {
    const user = userEvent.setup()
    const base = keychains()[0].batches[0]
    products = [
      { id: 'p1', name: 'Maui – Hang + magnet · 1:465k', design_job_id: null, design_cost: null, design_hours: null, archived: 0, family_id: 'fam-maui', scale: '1:465k',
        batches: [{ ...base, id: 'b1', product_id: 'p1', units_made: 3, units_sold: 1, units_left: 2, revenue: 0, fees: 0, cost_of_sold: 0, color_id: 'c-blue' }] },
      { id: 'p2', name: 'Maui – 2mm top', design_job_id: null, design_cost: null, design_hours: null, archived: 0, family_id: 'fam-maui', scale: null,
        batches: [{ ...base, id: 'b2', product_id: 'p2', units_made: 1, units_sold: 0, units_left: 1, revenue: 0, fees: 0, cost_of_sold: 0 }] },
      ...keychains(),
    ]
    await renderShelf()
    expect(await screen.findByText('BathyTopo')).toBeTruthy()
    const fam = screen.getByRole('button', { name: /maui/i, expanded: false })
    expect(screen.queryByText('Hang + magnet · 1:465k')).toBeNull()
    expect(screen.getByText(/not in a family yet/i)).toBeTruthy()
    await user.click(fam)
    expect(await screen.findByText('Hang + magnet · 1:465k')).toBeTruthy()
    expect(screen.getByText('2mm top')).toBeTruthy()
    expect(screen.getByRole('button', { name: /1 · color\?/i })).toBeTruthy()
  })

  it('suggests grouping by the project things were made in, and groups them', async () => {
    const user = userEvent.setup()
    families = []
    listJobs.mockResolvedValueOnce([{ jobId: 'job-1', title: 'Keychain BathyTopo', facts: { seriesId: 's-bathy' } }])
    products = keychains()
    await renderShelf()
    await user.click(await screen.findByRole('button', { name: /group it/i }))
    await waitFor(() => expect(saveFamily).toHaveBeenCalledWith(makeCtx().shop.id, null, { name: 'Keychain', seriesId: 's-bathy' }))
    await waitFor(() => expect(updateProduct).toHaveBeenCalledWith(makeCtx().shop.id, 'prod-1', { familyId: 'fam-new' }))
  })
})

/** Chach, 23 Dec 2026: is each question needed, and does Guma know it already? */
describe('selling the next one', () => {
  beforeEach(() => {
    products = keychains()
    channels = [ETSY]
    sales = [
      { id: 's1', batch_id: 'batch-1', channel_id: null, channel_name: null, units: 1, unit_price: 9, fee_total: 0, sold_on: '2026-10-01', note: null },
      { id: 's2', batch_id: 'batch-1', channel_id: null, channel_name: null, units: 1, unit_price: 11, fee_total: 0, sold_on: '2026-10-09', note: null },
    ]
  })

  it('the stock and its sell button come before the pictures and the name', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    const sell = await screen.findByRole('button', { name: /donate, reserve, or sold/i })
    const rename = screen.getByRole('button', { name: /rename/i })
    expect(sell.compareDocumentPosition(rename) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('offers the last price on a sale, and leaves a hold for you to say', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    expect((screen.getByLabelText(/^price each/i) as HTMLInputElement).value).toBe('11')
    await user.click(screen.getByRole('button', { name: /reserve for someone/i }))
    expect((screen.getByLabelText(/agreed price each/i) as HTMLInputElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: /^sold$/i }))
    expect((screen.getByLabelText(/^price each/i) as HTMLInputElement).value).toBe('11')
  })

  it('opens under its button and asks the day, so Saturday typed in on Monday is Saturday', async () => {
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    const day = screen.getByLabelText(/day sold/i) as HTMLInputElement
    expect(day.compareDocumentPosition(screen.getByRole('button', { name: /rename/i })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(day.value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const record = screen.getByRole('button', { name: /record it/i }) as HTMLButtonElement
    fireEvent.change(day, { target: { value: '2999-01-01' } })
    expect(record.disabled, 'not in the future').toBe(true)
    fireEvent.change(day, { target: { value: '2026-10-10' } })
    await user.click(record)
    await waitFor(() => expect(recordSale).toHaveBeenCalled())
    expect((recordSale.mock.calls[0] as unknown as [string, Record<string, unknown>])[1].soldOn).toBe('2026-10-10')
  })

  it('says why it could not be recorded, in the form', async () => {
    recordSale.mockRejectedValueOnce(new Error('Only 2 are left.'))
    const user = userEvent.setup()
    await renderShelf()
    await user.click(await screen.findByText('Hex keychain'))
    await user.click(await screen.findByRole('button', { name: /donate, reserve, or sold/i }))
    await user.click(screen.getByRole('button', { name: /record it/i }))
    expect(await screen.findAllByText('Only 2 are left.')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /record it/i })).toBeDefined()
  })
})

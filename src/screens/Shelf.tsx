/**
 * Shelf — the half of the business nobody was tracking.
 *
 * Guma could only ever see work somebody commissioned. A shop that prints
 * two hundred keychains and sells them at a farmers' market has spent real
 * material, real machine hours and real evenings, and taken real money, and
 * none of it existed here. For most small shops that IS the business.
 *
 * Three numbers on this screen are deliberately not the ones a seller
 * expects, and each one is the difference between a flattering figure and a
 * true one.
 *
 * WHAT IT MADE is after the platform's cut. A $12 keychain sold on Etsy is
 * not $12. Etsy takes 6.5% plus 3% + $0.25 processing plus $0.20 to list --
 * about a tenth of a $50 sale and nearly a fifth of a $5 one. A profit
 * figure that ignores that is wrong in the direction that feels best.
 *
 * ON THE SHELF is money already spent that has not come back. Making two
 * hundred and selling twelve is not a loss of a hundred and eighty units;
 * it is twelve units of profit and a shelf full of cash. Those are
 * different problems with different answers, so they are different numbers.
 *
 * DESIGN IS A PAYBACK, not a per-unit cost. The evening spent designing the
 * thing is either recovered or it is not. Smearing it across a per-unit
 * figure means the denominator grows with every batch, and last month's
 * number quietly becomes wrong -- see 0014_selling.sql.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import EtsyListing from './EtsyListing'
import {
  deleteBatch,
  deleteProduct,
  listJobs,
  deleteSale,
  listChannels,
  saveChannel,
  listSales,
  listShelf,
  recordSale,
  saveBatch,
  saveProduct,
  updateProduct,
  addProductPhotos,
  removeProductPhoto,
  coverProductPhoto,
  matchShelfPhotos,
  sliceFileContent,
  setSliceExtras,
  type ChannelInput,
  type ChannelRow,
  type ProductRow,
  type SaleRow,
  type ShopContext,
  listClients,
  settleReservation,
  setSalePerson,
  listColors,
  listFamilies,
  listSeries,
  saveFamily,
  deleteFamily,
  recolorPieces,
} from '../lib/data'
import ColorPick, { ColorChip } from '../components/ColorPick'
import { colorStock, scaleOrder, shortName, suggestFamilies } from '../lib/families'
import type { ProductFamily, SeriesRow, ShopColor } from '../lib/data.types'
import { makeMoney } from '../lib/pricing'
import { productResult, summarize, type BatchStock, type ProductResult } from '../lib/selling'
import { todayISO } from '../lib/dates'
import { Flash, useFlash } from '../components/Saving'
import type { ProductPhoto, SettleInput } from '../lib/data.types'
import { unpackFile } from '../lib/sliceFile'
import { fileExtras } from '../lib/fileExtras'
import PersonFields, { emptyPerson, hasPerson, type KnownPerson } from '../components/PersonFields'
import { SALE_KINDS, SALE_KIND_LABEL, type PersonInput, type SaleKind } from '../lib/people'

/** What the sell dialog hands back. */
interface SellOut {
  /** Which pieces left: the batch picked, by color. */
  batchId: string
  kind: SaleKind
  channelId: string | null
  units: number
  unitPrice: number
  /** The day it left, YYYY-MM-DD. */
  soldOn: string
  shippingCharged: number
  shippingCost: number
  person: PersonInput | null
}

/** One choice in the sell dialog: a batch with pieces free, by color. */
interface PieceOption {
  batchId: string
  color: Pick<ShopColor, 'name' | 'hex'> | null
  /** Legacy version text, from before the color list. */
  label: string | null
  madeOn: string
  left: number
}

/** What one of these sold for last. A donation or a hold says nothing about it. */
function lastPrice(product: ProductRow, sales: SaleRow[]): number | null {
  const mine = new Set(product.batches.map((b) => b.id))
  const last = sales
    .filter((s) => mine.has(s.batch_id) && (s.kind ?? 'sale') === 'sale' && Number(s.unit_price) > 0)
    .reduce<SaleRow | null>((a, s) => (a === null || s.sold_on > a.sold_on ? s : a), null)
  return last ? Number(last.unit_price) : null
}

/** The pieces of a product that can still leave, one choice per batch. */
function pieceOptions(product: ProductRow, colors: ShopColor[]): PieceOption[] {
  return product.batches
    .filter((b) => Number(b.units_left) > 0)
    .map((b) => ({
      batchId: b.id,
      color: b.color_id ? colors.find((c) => c.id === b.color_id) ?? null : null,
      label: b.label ?? null,
      madeOn: b.made_on,
      left: Number(b.units_left),
    }))
}

/** The rows the pure module wants, out of the rows the database gives. */
function stockOf(products: ProductRow[]): BatchStock[] {
  return products.flatMap((p) =>
    p.batches.map((b) => ({
      batchId: b.id,
      productId: p.id,
      unitsMade: Number(b.units_made),
      unitsSold: Number(b.units_sold),
      unitsLeft: Number(b.units_left),
      unitCost: Number(b.unit_cost),
      revenue: Number(b.revenue),
      fees: Number(b.fees),
      costOfSold: Number(b.cost_of_sold),
      madeOn: b.made_on,
      shippingCharged: Number(b.shipping_charged ?? 0),
      shippingCost: Number(b.shipping_cost ?? 0),
      unitsReserved: Number(b.units_reserved ?? 0),
      unitsDonated: Number(b.units_donated ?? 0),
    })),
  )
}

export default function Shelf({ ctx }: { ctx: ShopContext }) {
  const [products, setProducts] = useState<ProductRow[] | null>(null)
  const [channels, setChannels] = useState<ChannelRow[]>([])
  const [sales, setSales] = useState<SaleRow[]>([])
  /** Everyone on file, so a name typed on a sale finds them. */
  const [people, setPeople] = useState<KnownPerson[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [selling, setSelling] = useState<{ batchId: string; productId: string } | null>(null)
  const [flash, setFlash] = useFlash()
  /** Project titles, so each batch can say which project made it. */
  const [jobTitles, setJobTitles] = useState<Record<string, string>>({})
  /** Projects with their series, for suggesting families. */
  const [jobs, setJobs] = useState<{ jobId: string; title: string; seriesId: string | null }[]>([])
  /** The shop's one color list, its families and its series (0057). */
  const [colors, setColors] = useState<ShopColor[]>([])
  const [families, setFamilies] = useState<ProductFamily[]>([])
  const [series, setSeries] = useState<SeriesRow[]>([])
  const colorById = useMemo(() => new Map(colors.map((c) => [c.id, c])), [colors])
  /** Which families are open, kept between visits. One family on its own
   *  starts open. */
  const [openFams, setOpenFams] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('guma.shelf.open') ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const toggleFam = (id: string) =>
    setOpenFams((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem('guma.shelf.open', JSON.stringify([...next]))
      } catch {
        // Remembering is a nicety.
      }
      return next
    })
  /** Suggestions put off with "Not now", by project, for this visit. */
  const [notNow, setNotNow] = useState<Set<string>>(new Set())
  /** The batch or product being removed, waiting for a yes. */
  const [removing, setRemoving] = useState<string | null>(null)

  const { money } = useMemo(
    () => makeMoney(ctx.shop.currency, ctx.shop.locale),
    [ctx.shop.currency, ctx.shop.locale],
  )

  const reload = useCallback(async () => {
    try {
      const [p, c, s, col, fam, ser] = await Promise.all([
        listShelf(ctx.shop.id),
        listChannels(ctx.shop.id),
        listSales(ctx.shop.id),
        listColors(ctx.shop.id),
        listFamilies(ctx.shop.id),
        listSeries(ctx.shop.id),
      ])
      setProducts(p)
      setChannels(c)
      setSales(s)
      setColors(col)
      setFamilies(fam)
      setSeries(ser)
      listClients(ctx.shop.id)
        .then((rows) => setPeople(rows.map((r) => ({ id: r.id, name: r.name, email: r.email, phone: r.phone, marketingOk: r.marketingOk }))))
        .catch(() => undefined)
      setError(null)
      listJobs(ctx.shop.id)
        .then((js) => {
          setJobTitles(Object.fromEntries(js.map((j) => [j.jobId, j.title])))
          setJobs(js.map((j) => ({ jobId: j.jobId, title: j.title, seriesId: j.facts.seriesId ?? null })))
        })
        .catch(() => undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [ctx.shop.id])

  useEffect(() => {
    void reload()
  }, [reload])

  /**
   * Products that have never had a picture take their plate's (CG, 22 Oct).
   * Quietly, after the Shelf is on screen: match what is already known,
   * read any plate file whose picture was never pulled out, match again.
   */
  const filesTried = useRef(new Set<string>())
  const photosChecked = useRef(false)
  useEffect(() => {
    if (!products || photosChecked.current) return
    if (!products.length) return
    photosChecked.current = true
    let live = true
    void (async () => {
      try {
        let { matched, need } = await matchShelfPhotos(ctx.shop.id)
        let read = 0
        for (const id of need) {
          if (!live || filesTried.current.has(id)) continue
          filesTried.current.add(id)
          try {
            const row = await sliceFileContent(ctx.shop.id, id)
            if (!row) continue
            const bytes = await unpackFile(row.content)
            const u = bytes as unknown as Uint8Array
            // Only the bytes are at hand here, so tell the kind by its magic:
            // binary G-code starts "GCDE", a 3MF is a zip ("PK").
            const head = String.fromCharCode(...u.slice(0, 4))
            const kind = head === 'GCDE' ? 'bgcode' : head.startsWith('PK') ? '3mf' : 'gcode'
            const ex = await fileExtras(new File([u as unknown as BlobPart], `plate.${kind}`))
            if (ex.thumbnail || ex.slicedAt) {
              await setSliceExtras(ctx.shop.id, id, ex.thumbnail, ex.slicedAt)
              read++
            }
          } catch {
            // A picture is a nicety; leave it for the person to add.
          }
        }
        if (read) matched += (await matchShelfPhotos(ctx.shop.id)).matched
        if (live && matched) await reload()
      } catch {
        // Same: never let a picture get in the way of the Shelf.
      }
    })()
    return () => {
      live = false
    }
  }, [products, ctx.shop.id, reload])

  const results: ProductResult[] = useMemo(() => {
    if (!products) return []
    const stock = stockOf(products)
    return products
      .filter((p) => !p.archived)
      .map((p) =>
        productResult(
          { id: p.id, name: p.name, designCost: p.design_cost === null ? null : Number(p.design_cost) },
          stock,
        ),
      )
  }, [products])

  const total = useMemo(() => summarize(results), [results])

  /** A new color, or a renamed one, shows at once everywhere. */
  const reloadColors = useCallback(async () => {
    setColors(await listColors(ctx.shop.id))
  }, [ctx.shop.id])

  /**
   * Series › family › sizes (CG, 19 Dec 2026). Series in name order, the
   * families in each by name; what is in no family yet comes last, so
   * nothing goes missing while it is being sorted out.
   */
  const grouped = useMemo(() => {
    const live = families.filter((f) => !f.archived)
    const byFamily = new Map<string, ProductResult[]>()
    const loose: ProductResult[] = []
    for (const r of results) {
      const fid = products?.find((p) => p.id === r.productId)?.family_id ?? null
      if (fid && live.some((f) => f.id === fid)) byFamily.set(fid, [...(byFamily.get(fid) ?? []), r])
      else loose.push(r)
    }
    const sections: { seriesId: string | null; seriesName: string | null; families: { family: ProductFamily; results: ProductResult[] }[] }[] = []
    for (const f of [...live].sort((a, b) => a.name.localeCompare(b.name))) {
      const rs = byFamily.get(f.id)
      if (!rs) continue
      let sec = sections.find((x) => x.seriesId === (f.series_id ?? null))
      if (!sec) {
        sec = { seriesId: f.series_id ?? null, seriesName: series.find((x) => x.id === f.series_id)?.name ?? null, families: [] }
        sections.push(sec)
      }
      sec.families.push({ family: f, results: rs })
    }
    sections.sort((a, b) => (a.seriesId === null ? 1 : b.seriesId === null ? -1 : (a.seriesName ?? '').localeCompare(b.seriesName ?? '')))
    return { sections, loose }
  }, [results, products, families, series])

  /** The next family to suggest, from the project things were made in. */
  const suggestion = useMemo(() => {
    if (!products) return null
    return suggestFamilies(products, jobs, series, families).find((x) => !notNow.has(x.jobId)) ?? null
  }, [products, jobs, series, families, notNow])

  async function acceptSuggestion() {
    if (!suggestion) return
    await editProduct(async () => {
      const id = suggestion.familyId ?? (await saveFamily(ctx.shop.id, null, { name: suggestion.name, seriesId: suggestion.seriesId }))
      for (const pid of suggestion.productIds) await updateProduct(ctx.shop.id, pid, { familyId: id })
      setOpenFams((cur) => new Set([...cur, id]))
    }, `${suggestion.productIds.length} grouped as ${suggestion.name}.`)
  }
  /** Donated and held, said apart from sold (walking it through, 23 Nov:
   *  "3 sold" counted a donation). */
  const given = results.reduce((t, r) => t + r.unitsDonated, 0)
  const held = results.reduce((t, r) => t + r.unitsReserved, 0)

  async function addProduct(name: string, units: number, unitCost: number, note: string, extra: NewProductExtra) {
    setBusy(true)
    setError(null)
    try {
      const productId = await saveProduct(ctx.shop.id, { name })
      if (extra.familyId || extra.scale.trim()) {
        await updateProduct(ctx.shop.id, productId, {
          ...(extra.familyId ? { familyId: extra.familyId } : {}),
          ...(extra.scale.trim() ? { scale: extra.scale } : {}),
        })
      }
      if (units > 0) {
        await saveBatch(ctx.shop.id, {
          productId,
          unitsMade: units,
          unitCost,
          madeOn: todayISO(),
          note: note.trim() || null,
          colorId: extra.colorId,
        })
      }
      if (extra.familyId) setOpenFams((cur) => new Set([...cur, extra.familyId!]))
      await reload()
      setAdding(false)
      setOpenId(productId)
      setFlash(`${name.trim()} added.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function sell(out: SellOut) {
    setBusy(true)
    setError(null)
    try {
      await recordSale(ctx.shop.id, {
        batchId: out.batchId,
        channelId: out.channelId,
        units: out.units,
        unitPrice: out.unitPrice,
        soldOn: out.soldOn,
        shippingCharged: out.shippingCharged,
        shippingCost: out.shippingCost,
        kind: out.kind,
        person: out.person,
      })
      await reload()
      setSelling(null)
      const who = out.person ? ` ${out.kind === 'reserved' ? 'for' : 'to'} ${out.person.name.trim()}` : ''
      setFlash(
        out.kind === 'reserved'
          ? `${out.units} held${who}.`
          : out.kind === 'donation'
            ? `${out.units} donated${who}.`
            : `${out.units} sold${who}.`,
      )
    } catch (e) {
      // recordSale's refusals carry the number that matters -- how many are
      // actually left -- so they are shown as written.
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** Rename a product, or change its pictures (CG, 22 Oct). */
  async function editProduct(change: () => Promise<void>, said: string) {
    setBusy(true)
    setError(null)
    try {
      await change()
      await reload()
      setFlash(said)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }


  async function editChannel(next: ChannelInput) {
    setBusy(true)
    setError(null)
    try {
      await saveChannel(ctx.shop.id, next)
      await reload()
      setFlash(`${next.name.trim()} saved.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function removeBatch(batchId: string) {
    setBusy(true)
    try {
      await deleteBatch(ctx.shop.id, batchId)
      setRemoving(null)
      await reload()
      setFlash('Batch taken off the shelf. Its pieces are back in their project, ready to place again.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function removeProduct(productId: string, name: string) {
    setBusy(true)
    try {
      await deleteProduct(ctx.shop.id, productId)
      setRemoving(null)
      setOpenId(null)
      await reload()
      setFlash(`${name} deleted.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function undoSale(saleId: string) {
    setBusy(true)
    try {
      await deleteSale(ctx.shop.id, saleId)
      await reload()
      setFlash('Sale removed, units back on the shelf.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** One product's row, and its detail when open. Inside a family the name
   *  drops the family's ("Maui – Hang + magnet" reads "Hang + magnet"). */
  const productRows = (r: ProductResult, family: ProductFamily | null) => {
    const product = products?.find((p) => p.id === r.productId)
    const open = openId === r.productId
    return (
      <Fragment key={r.productId}>
                    <tr
                      // Done is green (CG, 27 Oct): every unit made has sold.
                      className={`row click shelfrow ${family ? 'inrow' : ''} ${r.unitsMade > 0 && r.unitsLeft === 0 && r.unitsReserved === 0 ? 'done' : ''}`.trim()}
                      onClick={() => setOpenId(open ? null : r.productId)}
                    >
                      <td>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          {product?.photo ? (
                            <img
                              src={product.photo}
                              alt=""
                              style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--line)' }}
                            />
                          ) : null}
                          <span>
                            <span>{family ? shortName(r.name, family.name) : r.name}</span>
                            {product?.scale && !r.name.includes(product.scale) && (
                              <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)', marginLeft: 6 }}>{product.scale}</span>
                            )}
                            {product && product.batches.length > 0 && (
                              <span className="cchips" style={{ display: 'flex', marginTop: 3 }}>
                                {colorStock(product.batches, colors).map((c) => (
                                  <ColorChip
                                    key={c.colorId ?? 'none'}
                                    color={c.colorId ? colorById.get(c.colorId) ?? null : null}
                                    count={c.left}
                                    title={c.colorId ? `${c.left} left of ${c.made} made` : 'Open it to say which color these are'}
                                    onClick={() => setOpenId(r.productId)}
                                  />
                                ))}
                              </span>
                            )}
                          </span>
                          {(product?.photos?.length ?? 0) > 1 && (
                            <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--txt-3)' }}>
                              {product!.photos!.length} pictures
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="r">{r.unitsMade}</td>
                      <td className="r">{r.unitsSold}</td>
                      <td className="r">
                        {r.unitsMade > 0 && r.unitsLeft === 0 && r.unitsReserved === 0 ? (
                          <span className="done-tag">✓ sold out</span>
                        ) : (
                          <>
                            {r.unitsLeft}
                            {r.unitsReserved > 0 && (
                              <span className="saletag reserved" style={{ marginLeft: 6, marginRight: 0 }}>{r.unitsReserved} held</span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="r">{money(r.revenue)}</td>
                      <td className="r">{r.fees > 0 ? `−${money(r.fees)}` : '—'}</td>
                      <td className={`r ${r.shippingCharged - r.shippingCost < 0 ? 'neg' : ''}`}>
                        {r.shippingCharged === 0 && r.shippingCost === 0
                          ? '—'
                          : money(r.shippingCharged - r.shippingCost)}
                      </td>
                      <td className={`r ${r.grossProfit < 0 ? 'neg' : 'pos'}`}>{money(r.grossProfit)}</td>
                      <td className="r">{money(r.stockAtCost)}</td>
                      <td>
                        <Payback result={r} money={money} />
                      </td>
                    </tr>
                    {open && product && (
                      <tr>
                        <td colSpan={10} style={{ background: 'var(--panel-2)' }}>
                          {/* What is here and the button to sell it come first: it is what a
                              product is opened for most. Details and Etsy follow. */}
                          <Batches
                            product={product}
                            sales={sales}
                            money={money}
                            busy={busy}
                            onSell={(batchId) => {
                              setError(null)
                              setSelling({ batchId, productId: product.id })
                            }}
                            sellingBatch={selling?.productId === product.id ? selling.batchId : null}
                            sellForm={
                              selling?.productId === product.id ? (
                                <SellDialog
                                  key={selling.batchId}
                                  name={product.name}
                                  options={pieceOptions(product, colors)}
                                  start={selling.batchId}
                                  usual={lastPrice(product, sales)}
                                  channels={channels.filter((c) => !c.archived)}
                                  money={money}
                                  busy={busy}
                                  error={error}
                                  onCancel={() => setSelling(null)}
                                  people={people}
                                  onSell={(out) => void sell(out)}
                                />
                              ) : null
                            }
                            shopId={ctx.shop.id}
                            colors={colors}
                            onColorsChanged={reloadColors}
                            onRecolor={(batchId, units, colorId) =>
                              void editProduct(
                                () => recolorPieces(ctx.shop.id, batchId, units, colorId).then(() => undefined),
                                colorId ? `${units} marked ${colorById.get(colorId)?.name ?? 'in that color'}.` : 'Color taken off.',
                              )
                            }
                            onUndo={undoSale}
                            people={people}
                            channels={channels.filter((c) => !c.archived)}
                            onSettle={(saleId, how) =>
                              void editProduct(
                                () => settleReservation(ctx.shop.id, saleId, how),
                                how.as === 'donation' ? 'Handed over as a donation.' : 'Reservation paid — sold.',
                              )
                            }
                            onPerson={(saleId, person) =>
                              void editProduct(
                                () => setSalePerson(ctx.shop.id, saleId, person),
                                person ? `Saved: ${person.name.trim()}.` : 'Name taken off.',
                              )
                            }
                            jobTitles={jobTitles}
                            removing={removing}
                            onAskRemove={setRemoving}
                            onRemoveBatch={(id) => void removeBatch(id)}
                            onRemoveProduct={() => void removeProduct(product.id, product.name)}
                          />
                          <ProductEdit
                            key={`${product.id}:${product.name}:${product.scale ?? ''}:${product.family_id ?? ''}`}
                            product={product}
                            busy={busy}
                            families={families.filter((f) => !f.archived)}
                            onFamily={(familyId, newName) =>
                              void editProduct(async () => {
                                const id = familyId ?? (newName ? await saveFamily(ctx.shop.id, null, { name: newName }) : null)
                                await updateProduct(ctx.shop.id, product.id, { familyId: id })
                              }, familyId || newName ? `Moved into ${newName ?? families.find((f) => f.id === familyId)?.name ?? 'the family'}.` : 'Taken out of its family.')
                            }
                            onScale={(scale) =>
                              void editProduct(() => updateProduct(ctx.shop.id, product.id, { scale }), scale.trim() ? 'Scale saved.' : 'Scale cleared.')
                            }
                            onRename={(name) =>
                              void editProduct(
                                () => updateProduct(ctx.shop.id, product.id, { name }),
                                `Renamed to ${name.trim()}.`,
                              )
                            }
                            onAdd={(images) =>
                              void editProduct(
                                () => addProductPhotos(ctx.shop.id, product.id, images),
                                images.length === 1 ? 'Picture added.' : `${images.length} pictures added.`,
                              )
                            }
                            onRemove={(id) =>
                              void editProduct(() => removeProductPhoto(ctx.shop.id, id), 'Picture removed.')
                            }
                            onCover={(id) =>
                              void editProduct(() => coverProductPhoto(ctx.shop.id, id), 'Cover picture set.')
                            }
                            onError={setError}
                          />
                          <EtsyListing
                            ctx={ctx}
                            productId={product.id}
                            unitCost={product.batches[0]?.unit_cost ?? null}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
    )
  }

  /** A family's row with its sizes' totals, and its sizes when open. */
  const familyRows = (family: ProductFamily, rs: ProductResult[]) => {
    const open = openFams.has(family.id)
    const t = summarize(rs)
    const left = rs.reduce((a, r) => a + r.unitsLeft, 0)
    const reserved = rs.reduce((a, r) => a + r.unitsReserved, 0)
    const ship = t.shippingCharged - t.shippingCost
    const inFamily = (products ?? []).filter((p) => p.family_id === family.id && !p.archived)
    const dots = colorStock(inFamily.flatMap((p) => p.batches), colors).filter((c) => c.left > 0)
    return (
      <Fragment key={`fam:${family.id}`}>
        <tr
          className={`famrow ${open ? 'open' : ''}`.trim()}
          onClick={() => toggleFam(family.id)}
        >
          <td>
            <button
              type="button"
              className="linkbtn"
              style={{ display: 'inline-flex', width: 'auto', margin: 0, gap: 6, alignItems: 'center', textDecoration: 'none', color: 'var(--txt)', fontSize: 14, fontWeight: 600 }}
              aria-expanded={open}
              onClick={(e) => { e.stopPropagation(); toggleFam(family.id) }}
            >
              <span className="car" aria-hidden>▸</span>
              {family.name}
            </button>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)', fontWeight: 400, marginLeft: 8 }}>
              {rs.length} {rs.length === 1 ? 'size' : 'sizes'}
            </span>
            {dots.length > 0 && (
              <span className="cdots" style={{ marginLeft: 8 }} title={dots.map((d) => `${d.colorId ? colorById.get(d.colorId)?.name ?? '?' : 'no color yet'} ${d.left}`).join(' · ')}>
                {dots.map((d) => (
                  <i key={d.colorId ?? 'none'} style={{ background: d.colorId ? colorById.get(d.colorId)?.hex ?? 'var(--txt-3)' : 'var(--txt-3)' }} />
                ))}
              </span>
            )}
          </td>
          <td className="r">{t.unitsMade}</td>
          <td className="r">{t.unitsSold}</td>
          <td className="r">
            {t.unitsMade > 0 && left === 0 && reserved === 0 ? <span className="done-tag">✓ sold out</span> : left}
            {reserved > 0 && <span className="saletag reserved" style={{ marginLeft: 6, marginRight: 0 }}>{reserved} held</span>}
          </td>
          <td className="r">{money(t.revenue)}</td>
          <td className="r">{t.fees > 0 ? `−${money(t.fees)}` : '—'}</td>
          <td className={`r ${ship < 0 ? 'neg' : ''}`}>{t.shippingCharged === 0 && t.shippingCost === 0 ? '—' : money(ship)}</td>
          <td className={`r ${t.grossProfit < 0 ? 'neg' : 'pos'}`}>{money(t.grossProfit)}</td>
          <td className="r">{money(t.stockAtCost)}</td>
          <td>
            <FamilyMenu
              family={family}
              series={series}
              busy={busy}
              onRename={(name) => void editProduct(() => saveFamily(ctx.shop.id, family.id, { name }).then(() => undefined), `Renamed to ${name.trim()}.`)}
              onSeries={(seriesId) => void editProduct(() => saveFamily(ctx.shop.id, family.id, { seriesId }).then(() => undefined), 'Series changed.')}
              onRemove={() => void editProduct(() => deleteFamily(ctx.shop.id, family.id), `${family.name} taken apart. Its sizes are still on the Shelf.`)}
            />
          </td>
        </tr>
        {open && [...rs].sort((a, b) => scaleOrder(products?.find((p) => p.id === a.productId)?.scale) - scaleOrder(products?.find((p) => p.id === b.productId)?.scale) || a.name.localeCompare(b.name)).map((r) => productRows(r, family))}
      </Fragment>
    )
  }

  return (
    <div className="wrap" style={{ paddingTop: 20, paddingBottom: 32 }}>
      <div className="section-head">
        <div>
          <h2>Shelf</h2>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)', marginTop: 3 }}>
            {products
              ? `${total.unitsMade} made · ${total.unitsSold - given} sold` +
                (given ? ` · ${given} given` : '') +
                (held ? ` · ${held} held` : '') +
                ` · ${money(total.grossProfit)} kept · ${money(total.stockAtCost)} still on the shelf`
              : 'Loading…'}
          </div>
        </div>
        <button
          type="button"
          className="btn primary"
          style={{ marginLeft: 'auto' }}
          disabled={busy}
          onClick={() => setAdding((v) => !v)}
        >
          {adding ? 'Cancel' : 'Add something you make'}
        </button>
      </div>

      {adding && (
        <NewProduct
          busy={busy}
          money={money}
          shopId={ctx.shop.id}
          families={families.filter((f) => !f.archived)}
          colors={colors}
          onColorsChanged={reloadColors}
          onAdd={addProduct}
        />
      )}

      <Flash message={flash} />

      {suggestion && !adding && (
        <div className="famsug">
          <span>
            <b>Suggested:</b> {suggestion.productIds.length} {suggestion.productIds.length === 1 ? 'thing' : 'things'} made in{' '}
            {suggestion.jobTitle} {suggestion.productIds.length === 1 ? "isn't" : "aren't"} in a family yet. Group{' '}
            {suggestion.productIds.length === 1 ? 'it' : 'them'} as <b>{suggestion.name}</b>
            {suggestion.seriesId ? ` in ${series.find((x) => x.id === suggestion.seriesId)?.name ?? 'its series'}` : ''}?
          </span>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => void acceptSuggestion()}>
            Group {suggestion.productIds.length === 1 ? 'it' : 'them'}
          </button>
          <button type="button" className="btn sm" onClick={() => setNotNow((cur) => new Set([...cur, suggestion.jobId]))}>
            Not now
          </button>
        </div>
      )}

      {error && !selling && (
        <div className="alert" style={{ marginBottom: 8 }}>
          <span>{error}</span>
        </div>
      )}

      {products && results.length === 0 && !adding && (
        <div className="pane">
          <h3>Nothing on the shelf yet</h3>
          <div style={{ fontSize: 13, lineHeight: '19px', color: 'var(--txt-2)', maxWidth: 560 }}>
            This is the selling half of the business — the things you make for yourself and sell,
            rather than work somebody ordered. Add what you already have on hand, or record what an
            in-house project produced from the project itself.
          </div>
          <div className="guide" style={{ marginTop: 12, maxWidth: 560 }}>
            <div className="guide-g">
              <div className="guide-h"><span className="guide-tag">What you get</span></div>
              <div className="guide-kv">
                <div className="guide-r"><span className="k">What a market day actually made, after the stall's cut</span></div>
                <div className="guide-r"><span className="k">How much of your money is sitting in unsold stock</span></div>
                <div className="guide-r"><span className="k">Whether an evening of design has paid for itself yet</span></div>
              </div>
            </div>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="pane" style={{ padding: 0, overflow: 'hidden' }}>
          <table>
            <thead>
              <tr>
                <th>What you make</th>
                <th className="r">Made</th>
                <th className="r">Sold</th>
                <th className="r">Left</th>
                <th className="r">Took in</th>
                <th className="r">Fees</th>
                <th className="r" title="What buyers paid for postage, less what the labels cost you">Shipping</th>
                <th className="r">Kept</th>
                <th className="r">On the shelf</th>
                <th>Design</th>
              </tr>
            </thead>
            <tbody>
              {grouped.sections.map((sec) => (
                <Fragment key={sec.seriesId ?? 'none'}>
                  {(grouped.sections.length > 1 || sec.seriesId) && (
                    <tr className="shelfsec">
                      <td colSpan={10}>{sec.seriesId ? <>Series <b>{sec.seriesName}</b></> : <b>Not in a series</b>}</td>
                    </tr>
                  )}
                  {sec.families.map(({ family, results: rs }) => familyRows(family, rs))}
                </Fragment>
              ))}
              {grouped.loose.length > 0 && (
                <>
                  {(grouped.sections.length > 0) && (
                    <tr className="shelfsec">
                      <td colSpan={10}><b>Not in a family yet</b> · open one to put it in a family</td>
                    </tr>
                  )}
                  {grouped.loose.map((r) => productRows(r, null))}
                </>
              )}
            </tbody>
          </table>
        </div>
      )}

      {products && (
        <Channels
          channels={channels.filter((c) => !c.archived)}
          money={money}
          busy={busy}
          onSave={editChannel}
        />
      )}
    </div>
  )
}

/**
 * Whether the evening spent designing it has come back yet.
 *
 * Stated as a fraction of a real figure rather than as a bar, because
 * "$310 of $495" is a sentence a person can act on and a progress bar is
 * a feeling.
 */
function Payback({ result, money }: { result: ProductResult; money: (n: number) => string }) {
  if (result.designCost === null) {
    return <span style={{ color: 'var(--txt-3)', fontSize: 11 }}>not tracked</span>
  }
  if (result.designPaidBack) {
    return (
      <span className="tag pos" style={{ fontSize: 11 }}>
        paid back
      </span>
    )
  }
  return (
    <span style={{ fontSize: 11, color: 'var(--txt-2)' }}>
      {money(Math.max(0, result.grossProfit))} of {money(result.designCost)}
    </span>
  )
}

/** The batches behind one product, newest first, with what each has done. */
function Batches({
  product,
  sales,
  money,
  busy,
  onSell,
  shopId = '',
  colors = [],
  onColorsChanged = () => undefined,
  onRecolor = () => undefined,
  onUndo,
  people = [],
  channels = [],
  onSettle = () => undefined,
  onPerson = () => undefined,
  jobTitles = {},
  removing = null,
  onAskRemove = () => undefined,
  onRemoveBatch = () => undefined,
  onRemoveProduct = () => undefined,
  sellingBatch = null,
  sellForm = null,
}: {
  product: ProductRow
  sales: SaleRow[]
  money: (n: number) => string
  busy: boolean
  onSell: (batchId: string, left: number) => void
  shopId?: string
  /** The shop's color list (0057). */
  colors?: ShopColor[]
  onColorsChanged?: () => void | Promise<void>
  /** Give `units` free pieces of a batch this color (null: not said). */
  onRecolor?: (batchId: string, units: number, colorId: string | null) => void
  onUndo: (saleId: string) => void
  people?: KnownPerson[]
  channels?: ChannelRow[]
  onSettle?: (saleId: string, how: SettleInput) => void
  onPerson?: (saleId: string, person: PersonInput | null) => void
  jobTitles?: Record<string, string>
  removing?: string | null
  onAskRemove?: (id: string | null) => void
  onRemoveBatch?: (batchId: string) => void
  onRemoveProduct?: () => void
  /** The batch being sold from, and its form, opened right under it. */
  sellingBatch?: string | null
  sellForm?: ReactNode
}) {
  if (product.batches.length === 0) {
    return (
      <div style={{ padding: '10px 2px', fontSize: 12, color: 'var(--txt-2)' }}>
        Nothing on the shelf. Pieces come here from an in-house project&rsquo;s <b>Made</b> section — pick
        them and send them to the shelf — so the cost is what the prints really cost.
        <div style={{ marginTop: 8 }}>
          {removing === product.id ? (
            <>
              Delete {product.name}?{' '}
              <button type="button" className="btn sm danger" disabled={busy} onClick={onRemoveProduct}>
                Delete it
              </button>{' '}
              <button type="button" className="btn sm" onClick={() => onAskRemove(null)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className="linkbtn" style={{ width: 'auto', fontSize: 11 }} onClick={() => onAskRemove(product.id)}>
              delete this product
            </button>
          )}
        </div>
      </div>
    )
  }
  return (
    <div style={{ padding: '10px 2px' }}>
      {product.batches.map((b) => {
        const mine = sales.filter((s) => s.batch_id === b.id)
        const color = b.color_id ? colors.find((c) => c.id === b.color_id) ?? null : null
        return (
          <div key={b.id} style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
              <ColorChip color={color} title={color ? color.name : 'Color not said yet'} />
              {b.label && (
                <span className="tag" style={{ fontSize: 11 }} title="Version, from before the color list">
                  {b.label}
                </span>
              )}
              <b style={{ fontSize: 13 }}>
                {b.units_made} made {b.made_on}
              </b>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)' }}>
                {money(Number(b.unit_cost))} each · {b.units_left} left
                {Number(b.units_reserved ?? 0) > 0 ? ` · ${b.units_reserved} held` : ''}
              </span>
              {b.estimated && (
                <span className="tag warn" style={{ fontSize: 10 }} title="No project behind this batch, so the cost is what somebody typed rather than what the runs and hours came to.">
                  cost estimated
                </span>
              )}
              {/* Where it came from, one click away (CG, 22 Oct: the Shelf and
                  the project should talk to each other). */}
              {b.job_id && (
                <Link to={`/project/${b.job_id}`} style={{ fontSize: 11 }}>
                  from {jobTitles[b.job_id] ?? 'its project'} →
                </Link>
              )}
              <button
                type="button"
                className={`btn sm ${Number(b.units_left) < 1 ? 'done-tag' : ''}`.trim()}
                disabled={busy || Number(b.units_left) < 1}
                style={{ marginLeft: 'auto' }}
                onClick={() => onSell(b.id, Number(b.units_left))}
              >
                {Number(b.units_left) < 1 ? (Number(b.units_reserved ?? 0) > 0 ? 'All spoken for' : '✓ All sold') : 'Donate, Reserve, or Sold'}
              </button>
              {mine.length === 0 &&
                (removing === b.id ? (
                  <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 11 }}>
                    Take it off the shelf?
                    <button type="button" className="btn sm danger" disabled={busy} onClick={() => onRemoveBatch(b.id)}>
                      Remove it
                    </button>
                    <button type="button" className="btn sm" onClick={() => onAskRemove(null)}>
                      Keep it
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="linkbtn"
                    style={{ width: 'auto', fontSize: 11 }}
                    aria-label={`Remove the batch of ${b.made_on}`}
                    disabled={busy}
                    onClick={() => onAskRemove(b.id)}
                  >
                    remove
                  </button>
                ))}
            </div>
            {sellingBatch === b.id && sellForm}
            {b.note && (
              <div style={{ fontSize: 11, color: 'var(--txt-3)', marginTop: 2 }}>{b.note}</div>
            )}
            {Number(b.units_left) > 0 && (
              <BatchColor
                key={`${b.id}:${b.color_id ?? ''}:${b.units_left}`}
                shopId={shopId}
                batch={b}
                colors={colors}
                busy={busy}
                onColorsChanged={onColorsChanged}
                onRecolor={(units, colorId) => onRecolor(b.id, units, colorId)}
              />
            )}
            {mine.length > 0 && (
              <div className="guide" style={{ marginTop: 6 }}>
                <div className="guide-g">
                  <div className="guide-kv">
                    {mine.map((s) => (
                      <SaleLine
                        key={s.id}
                        sale={s}
                        unitCost={Number(b.unit_cost)}
                        money={money}
                        busy={busy}
                        people={people}
                        channels={channels}
                        onUndo={() => onUndo(s.id)}
                        onSettle={(how) => onSettle(s.id, how)}
                        onPerson={(person) => onPerson(s.id, person)}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** Shrink a picture to a small JPEG kept in the database. A phone photo is
 *  4 MB; 480px across is plenty for a row thumbnail and a listing preview,
 *  and keeps the offline database small. */
async function shrinkPhoto(file: File, max = 480): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('That file is not a picture Guma can read.'))
      i.src = url
    })
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    if (!g) throw new Error('Could not resize the picture.')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, w, h)
    g.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', 0.82)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * The product's name and pictures, editable in place (CG, 22 Oct: several
 * pictures, "especially when multiple parts are assigned"). The first is
 * the cover -- the one on the Shelf row. Plate pictures come in by
 * themselves from the project; real photos are added here.
 */
function ProductEdit({
  product,
  busy,
  families = [],
  onFamily = () => undefined,
  onScale = () => undefined,
  onRename,
  onAdd,
  onRemove,
  onCover,
  onError,
}: {
  product: ProductRow
  busy: boolean
  /** Families it can go in (0057). */
  families?: ProductFamily[]
  /** Into a family (its id), a new one (its name), or out (both null). */
  onFamily?: (familyId: string | null, newName: string | null) => void
  onScale?: (scale: string) => void
  onRename: (name: string) => void
  onAdd: (images: string[]) => void
  onRemove: (photoId: string) => void
  onCover: (photoId: string) => void
  onError: (msg: string) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(product.name)
  const [newFamily, setNewFamily] = useState<string | null>(null)
  const [scale, setScale] = useState(product.scale ?? '')
  const [viewing, setViewing] = useState<number | null>(null)
  const photos: ProductPhoto[] = product.photos ?? []
  const inputId = `pe-photo-${product.id}`
  const shown = viewing === null ? null : photos[Math.min(viewing, photos.length - 1)] ?? null
  return (
    <div style={{ padding: '10px 2px 4px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 8 }}>
        {renaming ? (
          <form
            style={{ display: 'flex', gap: 6, alignItems: 'center' }}
            onSubmit={(e) => {
              e.preventDefault()
              if (!name.trim()) return
              onRename(name)
              setRenaming(false)
            }}
          >
            <input
              aria-label="Product name"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              style={{ minWidth: 260 }}
            />
            <button type="submit" className="btn sm primary" disabled={busy || !name.trim()}>Save</button>
            <button type="button" className="btn sm" onClick={() => { setName(product.name); setRenaming(false) }}>
              Cancel
            </button>
          </form>
        ) : (
          <>
            <b style={{ fontSize: 14 }}>{product.name}</b>
            <button type="button" className="linkbtn" style={{ width: 'auto', fontSize: 11 }} disabled={busy} onClick={() => setRenaming(true)}>
              rename
            </button>
          </>
        )}
      </div>
      {/* Where it sits and what scale it is (CG, 19 Dec 2026). */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, fontSize: 12 }}>
        <label htmlFor={`pf-${product.id}`} style={{ color: 'var(--txt-3)' }}>Family</label>
        {newFamily === null ? (
          <select
            id={`pf-${product.id}`}
            value={product.family_id ?? ''}
            disabled={busy}
            onChange={(e) => {
              const v = e.target.value
              if (v === '__new') setNewFamily('')
              else onFamily(v || null, null)
            }}
          >
            <option value="">Not in a family</option>
            {families.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
            <option value="__new">New family…</option>
          </select>
        ) : (
          <form
            style={{ display: 'inline-flex', gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault()
              if (!newFamily.trim()) return
              onFamily(null, newFamily.trim())
              setNewFamily(null)
            }}
          >
            <input id={`pf-${product.id}`} aria-label="New family name" placeholder="Maui" value={newFamily} autoFocus onChange={(e) => setNewFamily(e.target.value)} style={{ width: 140 }} />
            <button type="submit" className="btn sm primary" disabled={busy || !newFamily.trim()}>Start it</button>
            <button type="button" className="btn sm" onClick={() => setNewFamily(null)}>Cancel</button>
          </form>
        )}
        <label htmlFor={`ps-${product.id}`} style={{ color: 'var(--txt-3)', marginLeft: 8 }}>Scale</label>
        <input
          id={`ps-${product.id}`}
          value={scale}
          placeholder="1:465k"
          style={{ width: 90 }}
          disabled={busy}
          onChange={(e) => setScale(e.target.value)}
          onBlur={() => scale.trim() !== (product.scale ?? '') && onScale(scale)}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }} aria-label="Pictures">
        {photos.map((ph, i) => (
          <div key={ph.id} style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
            <button
              type="button"
              onClick={() => setViewing(i)}
              title="See it larger"
              style={{ padding: 0, border: i === 0 ? '2px solid var(--accent)' : '1px solid var(--line)', borderRadius: 6, background: 'none', cursor: 'zoom-in', lineHeight: 0 }}
            >
              <img src={ph.image} alt={`${product.name}, picture ${i + 1}`} style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 5 }} />
            </button>
            <span style={{ fontSize: 10, color: 'var(--txt-3)', display: 'flex', gap: 6 }}>
              {i === 0 ? (
                <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--accent)' }}>cover</span>
              ) : (
                <button type="button" className="linkbtn" style={{ width: 'auto', fontSize: 10 }} disabled={busy} onClick={() => onCover(ph.id)}>
                  make cover
                </button>
              )}
              <button
                type="button"
                className="linkbtn"
                style={{ width: 'auto', fontSize: 10 }}
                disabled={busy}
                aria-label={`Remove picture ${i + 1}`}
                onClick={() => onRemove(ph.id)}
              >
                remove
              </button>
            </span>
            {ph.import_id && <span style={{ fontSize: 9, color: 'var(--txt-3)' }}>from a plate</span>}
          </div>
        ))}
        <label
          htmlFor={inputId}
          style={{
            width: 96, height: 96, borderRadius: 6, border: '1px dashed var(--line)', cursor: 'pointer',
            display: 'grid', placeItems: 'center', textAlign: 'center', fontSize: 11, color: 'var(--txt-2)', padding: 6,
          }}
        >
          {photos.length ? '+ add pictures' : '+ add a picture'}
        </label>
        <input
          id={inputId}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          disabled={busy}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])]
            e.target.value = ''
            if (!files.length) return
            Promise.all(files.map((f) => shrinkPhoto(f, 1000)))
              .then(onAdd)
              .catch((err) => onError(err instanceof Error ? err.message : String(err)))
          }}
        />
      </div>
      {shown && viewing !== null && (
        <div
          role="dialog"
          aria-label={`${product.name} pictures`}
          onClick={() => setViewing(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setViewing(null)
            if (e.key === 'ArrowRight') setViewing((v) => ((v ?? 0) + 1) % photos.length)
            if (e.key === 'ArrowLeft') setViewing((v) => ((v ?? 0) - 1 + photos.length) % photos.length)
          }}
          tabIndex={-1}
          ref={(el) => el?.focus()}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,.82)', zIndex: 50,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24,
          }}
        >
          {photos.length > 1 && (
            <button type="button" className="btn" aria-label="Previous picture" onClick={(e) => { e.stopPropagation(); setViewing((v) => ((v ?? 0) - 1 + photos.length) % photos.length) }}>‹</button>
          )}
          <figure style={{ margin: 0, textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
            <img src={shown.image} alt={product.name} style={{ width: 'min(78vw, 900px)', maxHeight: '80vh', objectFit: 'contain', borderRadius: 8 }} />
            <figcaption style={{ color: '#ddd', fontSize: 12, marginTop: 8 }}>
              {product.name} · {photos.indexOf(shown) + 1} of {photos.length}
              {shown.import_id ? ' · from a plate' : ''}
            </figcaption>
          </figure>
          {photos.length > 1 && (
            <button type="button" className="btn" aria-label="Next picture" onClick={(e) => { e.stopPropagation(); setViewing((v) => ((v ?? 0) + 1) % photos.length) }}>›</button>
          )}
        </div>
      )}
    </div>
  )
}

/** Something the shop already has on hand. No job behind it, and the screen
 *  says so rather than dressing a guess up as a measurement. */
interface NewProductExtra {
  familyId: string | null
  colorId: string | null
  scale: string
}

function NewProduct({
  busy,
  money,
  shopId,
  families,
  colors,
  onColorsChanged,
  onAdd,
}: {
  busy: boolean
  money: (n: number) => string
  shopId: string
  families: ProductFamily[]
  colors: ShopColor[]
  onColorsChanged: () => void | Promise<void>
  onAdd: (name: string, units: number, unitCost: number, note: string, extra: NewProductExtra) => void
}) {
  const [familyId, setFamilyId] = useState<string>('')
  const [colorId, setColorId] = useState<string | null>(null)
  const [scale, setScale] = useState('')
  const [name, setName] = useState('')
  const [units, setUnits] = useState('')
  const [cost, setCost] = useState('')
  const [note, setNote] = useState('')
  const n = Number(units) || 0
  const c = Number(cost) || 0

  return (
    <div className="pane">
      <h3>Something you make</h3>
      <div className="grid3">
        <div className="fld">
          <label className="lbl" htmlFor="sp-name">What is it</label>
          <input id="sp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Hex keychain" />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="sp-family">Family (optional)</label>
          <select id="sp-family" value={familyId} onChange={(e) => setFamilyId(e.target.value)}>
            <option value="">Not in a family</option>
            {families.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="sp-scale">Scale (optional)</label>
          <input id="sp-scale" value={scale} placeholder="1:465k" onChange={(e) => setScale(e.target.value)} />
        </div>
      </div>
      <div className="grid3" style={{ marginTop: 8 }}>
        <div className="fld">
          <label className="lbl" htmlFor="sp-units">How many on hand</label>
          <input id="sp-units" type="number" min="0" step="1" value={units} onChange={(e) => setUnits(e.target.value)} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="sp-cost">What one cost to make</label>
          <input id="sp-cost" type="number" min="0" step="any" value={cost} onChange={(e) => setCost(e.target.value)} />
          <div className="hint">Your best figure. Nothing is checking it.</div>
        </div>
      </div>
      {n > 0 && (
        <div className="fld" style={{ marginTop: 8 }}>
          <span className="lbl">Their color</span>
          <ColorPick shopId={shopId} colors={colors} value={colorId} allowNone onChanged={onColorsChanged} onPick={setColorId} />
        </div>
      )}
      <div className="fld" style={{ marginTop: 8 }}>
        <label className="lbl" htmlFor="sp-note">Note (optional)</label>
        <input id="sp-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Made last winter, before Guma" />
      </div>
      {n > 0 && c > 0 && (
        <div className="guide" style={{ marginTop: 10 }}>
          <div className="guide-g">
            <div className="guide-h"><span className="guide-tag">Yours</span></div>
            <div className="guide-kv">
              <div className="guide-r">
                <span className="k">Money already in this shelf</span>
                <span className="v">{money(n * c)}</span>
              </div>
            </div>
            <div className="guide-note">
              Typed, not measured — there is no project behind it, so Guma marks it as an estimate.
              A batch recorded from an in-house project carries the real runs and hours instead.
            </div>
          </div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button
          type="button"
          className="btn primary"
          disabled={busy || !name.trim()}
          onClick={() => onAdd(name, n, c, note, { familyId: familyId || null, colorId, scale })}
        >
          {busy ? 'Saving…' : 'Add it'}
        </button>
      </div>
    </div>
  )
}

/**
 * A family's own settings, tucked behind one link on its row: its name, the
 * series it sits in, and taking it apart (its sizes stay on the Shelf).
 */
function FamilyMenu({
  family,
  series,
  busy,
  onRename,
  onSeries,
  onRemove,
}: {
  family: ProductFamily
  series: SeriesRow[]
  busy: boolean
  onRename: (name: string) => void
  onSeries: (seriesId: string | null) => void
  onRemove: () => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(family.name)
  const [asking, setAsking] = useState(false)
  if (!open) {
    return (
      <button type="button" className="linkbtn" style={{ width: 'auto', margin: 0, fontSize: 11 }} onClick={(e) => { e.stopPropagation(); setOpen(true) }}>
        edit family
      </button>
    )
  }
  return (
    <div onClick={(e) => e.stopPropagation()} style={{ display: 'grid', gap: 6, fontSize: 12, minWidth: 220, cursor: 'default' }}>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() && name.trim() !== family.name) onRename(name)
          setOpen(false)
        }}
      >
        <input aria-label="Family name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 130 }} />
        <button type="submit" className="btn sm primary" disabled={busy || !name.trim()}>Save</button>
      </form>
      <select aria-label="Series" value={family.series_id ?? ''} disabled={busy} onChange={(e) => onSeries(e.target.value || null)}>
        <option value="">Not in a series</option>
        {series.filter((x) => !x.archivedAt || x.id === family.series_id).map((x) => (
          <option key={x.id} value={x.id}>{x.name}</option>
        ))}
      </select>
      <div style={{ display: 'flex', gap: 6 }}>
        {asking ? (
          <>
            <button type="button" className="btn sm danger" disabled={busy} onClick={onRemove}>Take it apart</button>
            <button type="button" className="btn sm" onClick={() => setAsking(false)}>Keep it</button>
          </>
        ) : (
          <button type="button" className="linkbtn" style={{ width: 'auto', margin: 0, fontSize: 11 }} onClick={() => setAsking(true)}>
            take the family apart
          </button>
        )}
        <button type="button" className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setOpen(false)}>Close</button>
      </div>
    </div>
  )
}

/**
 * Which color a batch's pieces are, changed in place (CG, 17 and 19 Dec
 * 2026: Maui's 3 are 2 blue and 1 green). One link under the batch opens
 * the color chips: pick how many of the pieces still here, then their color.
 * All of an untouched batch just changes color; some of them move into a
 * batch of their own, same cost and day, so nothing about the money moves.
 */
function BatchColor({
  shopId,
  batch,
  colors,
  busy,
  onColorsChanged,
  onRecolor,
}: {
  shopId: string
  batch: ProductRow['batches'][number]
  colors: ShopColor[]
  busy: boolean
  onColorsChanged: () => void | Promise<void>
  onRecolor: (units: number, colorId: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const left = Number(batch.units_left)
  const [units, setUnits] = useState(String(left))
  const n = Math.floor(Number(units) || 0)
  if (!open) {
    return (
      <div style={{ marginTop: 2 }}>
        <button type="button" className="linkbtn" style={{ width: 'auto', margin: 0, fontSize: 11 }} disabled={busy} onClick={() => setOpen(true)}>
          {batch.color_id ? 'change color' : 'set color'}
        </button>
      </div>
    )
  }
  return (
    <div style={{ marginTop: 6, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, background: 'var(--panel)' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, marginBottom: 6 }}>
        {left > 1 ? (
          <>
            <label htmlFor={`rc-${batch.id}`}>How many of the {left} here</label>
            <input id={`rc-${batch.id}`} type="number" min="1" max={left} step="1" value={units} style={{ width: 56 }} onChange={(e) => setUnits(e.target.value)} />
            <span>are</span>
          </>
        ) : (
          <span>This piece is</span>
        )}
        <button type="button" className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <ColorPick
        shopId={shopId}
        colors={colors}
        value={batch.color_id ?? null}
        allowNone={!!batch.color_id}
        onChanged={onColorsChanged}
        onPick={(colorId) => {
          if (busy || n < 1 || n > left) return
          onRecolor(n, colorId)
          setOpen(false)
        }}
      />
      {(n < 1 || n > left) && <div className="hint" style={{ marginTop: 4 }}>Between 1 and {left}.</div>}
    </div>
  )
}

/** Units leaving, at a price, through a place that takes a cut. */
function SellDialog({
  name,
  options,
  start,
  usual = null,
  channels,
  people,
  money,
  busy,
  error = null,
  onCancel,
  onSell,
}: {
  name: string
  /** Every batch of this product with pieces free, by color. */
  options: PieceOption[]
  /** The batch whose button opened the dialog. */
  start: string
  /** What one went for last time, offered so it is not typed again. */
  usual?: number | null
  channels: ChannelRow[]
  people: KnownPerson[]
  money: (n: number) => string
  busy: boolean
  /** Why it would not record, said here where the button is. */
  error?: string | null
  onCancel: () => void
  onSell: (out: SellOut) => void
}) {
  const [kind, setKind] = useState<SaleKind>('sale')
  const [batchId, setBatchId] = useState(options.some((o) => o.batchId === start) ? start : (options[0]?.batchId ?? start))
  const picked = options.find((o) => o.batchId === batchId)
  const left = picked?.left ?? 0
  const [units, setUnits] = useState('1')
  /** Today unless said: a Saturday market is often typed in on Monday. */
  const [soldOn, setSoldOn] = useState(todayISO())
  const [shipIn, setShipIn] = useState('')
  const [shipOut, setShipOut] = useState('')
  const [price, setPrice] = useState(usual ? String(usual) : '')
  const [channelId, setChannelId] = useState<string>('')
  const [person, setPerson] = useState<PersonInput>(emptyPerson())
  // Opened by default for a donation or a reservation, where who is the point.
  const [showWho, setShowWho] = useState(false)

  const n = Number(units) || 0
  const p = Number(price) || 0
  const channel = kind === 'sale' ? channels.find((c) => c.id === channelId) : undefined
  const fee = channel ? (n * p * Number(channel.fee_pct)) / 100 + Number(channel.fee_flat) : 0
  const si = kind === 'sale' ? Math.max(0, Number(shipIn) || 0) : 0
  const so = kind === 'reserved' ? 0 : Math.max(0, Number(shipOut) || 0)
  const who = showWho || kind !== 'sale'
  const named = hasPerson(person)
  const priceOk = kind === 'donation' || kind === 'reserved' ? true : price.trim() !== '' && p >= 0
  const dayOk = kind === 'reserved' || (soldOn !== '' && soldOn <= todayISO())
  const ok = n >= 1 && n <= left && priceOk && dayOk && (kind !== 'reserved' || named)

  const title = kind === 'sale' ? `Sold some ${name}` : kind === 'donation' ? `Gave some ${name}` : `Holding some ${name}`

  return (
    <div className="pane" style={{ margin: '10px 0' }}>
      <h3>
        {title}
        <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--txt-3)', textTransform: 'none', letterSpacing: 0 }}>
          {left} on the shelf
        </span>
      </h3>
      <div className="kindpick" role="group" aria-label="What happened">
        {SALE_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => {
              setKind(k)
              // A hold's price is optional and agreed with somebody, so the
              // usual one is offered on a sale only.
              if (k === 'sale' && price === '' && usual) setPrice(String(usual))
              if (k !== 'sale' && usual && Number(price) === usual) setPrice('')
              if (k === 'donation' && !person.name.trim()) setPerson((x) => ({ ...x, kind: 'nonprofit' }))
            }}
          >
            {k === 'sale' ? 'Sold' : k === 'donation' ? 'Donated' : 'Reserve for someone'}
          </button>
        ))}
      </div>
      {/* Which piece, by color (CG, 17 and 19 Dec 2026). Only when there is
          a choice. Two batches of one color are told apart by their day. */}
      {options.length > 1 && (
        <div className="cchips" role="group" aria-label="Which piece" style={{ display: 'flex', marginTop: 8, marginBottom: 6 }}>
          {options.map((o) => {
            const twin = options.some((x) => x.batchId !== o.batchId && (x.color?.name ?? null) === (o.color?.name ?? null) && x.label === o.label)
            const said = o.color ? o.color.name : o.label ?? 'No color'
            return (
              <button
                key={o.batchId}
                type="button"
                className={`cchip${o.color ? '' : ' none'}`}
                aria-pressed={batchId === o.batchId}
                onClick={() => setBatchId(o.batchId)}
              >
                <i style={o.color ? { background: o.color.hex ?? 'transparent' } : undefined} />
                {said}
                {twin ? `, made ${o.madeOn}` : ''} · {o.left} left
              </button>
            )
          })}
        </div>
      )}
      <div className="grid3">
        <div className="fld">
          <label className="lbl" htmlFor="sd-units">How many</label>
          <input id="sd-units" type="number" min="1" max={left} step="1" value={units} onChange={(e) => setUnits(e.target.value)} />
        </div>
        {kind !== 'reserved' && (
          <div className="fld">
            <label className="lbl" htmlFor="sd-day">{kind === 'donation' ? 'Day given' : 'Day sold'}</label>
            <input id="sd-day" type="date" max={todayISO()} value={soldOn} onChange={(e) => setSoldOn(e.target.value)} />
          </div>
        )}
        {kind !== 'donation' && (
          <div className="fld">
            <label className="lbl" htmlFor="sd-price">{kind === 'reserved' ? 'Agreed price each' : 'Price each'}</label>
            <input
              id="sd-price"
              type="number"
              min="0"
              step="any"
              value={price}
              placeholder={kind === 'reserved' ? 'Optional' : undefined}
              onChange={(e) => setPrice(e.target.value)}
            />
            {usual != null && usual > 0 && Number(price) === usual && (
              <div className="hint">What the last one sold for.</div>
            )}
          </div>
        )}
      </div>
      {kind !== 'reserved' && (
        <div className="grid3" style={{ marginTop: 8 }}>
          {kind === 'sale' && (
            <div className="fld">
              <label className="lbl" htmlFor="sd-channel">Where</label>
              <select id="sd-channel" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                <option value="">Direct — nobody takes a cut</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          )}
          {kind === 'sale' && (
            <div className="fld">
              <label className="lbl" htmlFor="sd-shipin">Shipping the buyer paid</label>
              <input id="sd-shipin" type="number" min="0" step="any" value={shipIn} placeholder="0" onChange={(e) => setShipIn(e.target.value)} />
            </div>
          )}
          <div className="fld">
            <label className="lbl" htmlFor="sd-shipout">Shipping you paid</label>
            <input id="sd-shipout" type="number" min="0" step="any" value={shipOut} placeholder="0" onChange={(e) => setShipOut(e.target.value)} />
            <div className="hint">Label and packaging. Leave empty for a hand-off.</div>
          </div>
        </div>
      )}
      {kind === 'donation' && (
        <div className="hint" style={{ marginTop: 4 }}>
          Nothing comes in. What it cost to make still counts — as what you gave.
        </div>
      )}
      {kind === 'reserved' && (
        <div className="hint" style={{ marginTop: 4 }}>
          Held off the shelf so it can&rsquo;t be sold twice. When they pay or you hand it over, settle it from
          the batch below — or release it.
        </div>
      )}

      {who ? (
        <div style={{ marginTop: 10 }}>
          <PersonFields id="sd-who" value={person} onChange={setPerson} people={people} required={kind === 'reserved'} />
        </div>
      ) : (
        <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 8, fontSize: 12 }} onClick={() => setShowWho(true)}>
          + Who bought it (optional)
        </button>
      )}

      {kind === 'sale' && n > 0 && p > 0 && (
        <div className="guide" style={{ marginTop: 10 }}>
          <div className="guide-g">
            <div className="guide-h"><span className="guide-tag">Yours</span></div>
            <div className="guide-kv">
              <div className="guide-r">
                <span className="k">They pay</span>
                <span className="v">{money(n * p)}</span>
              </div>
              {channel && (
                <div className="guide-r">
                  <span className="k">{channel.name} takes</span>
                  <span className="v">−{money(fee)}</span>
                </div>
              )}
              {si > 0 && (
                <div className="guide-r">
                  <span className="k">Plus shipping they paid</span>
                  <span className="v">{money(si)}</span>
                </div>
              )}
              {so > 0 && (
                <div className="guide-r">
                  <span className="k">Postage you paid</span>
                  <span className="v">−{money(so)}</span>
                </div>
              )}
              <div className="guide-r">
                <span className="k">You keep</span>
                <span className="v">{money(n * p - fee + si - so)}</span>
              </div>
            </div>
            {channel && (
              <div className="guide-note">
                {Number(channel.fee_pct)}% plus {money(Number(channel.fee_flat))} a sale. Stored with
                this sale, so a fee change next year cannot rewrite what today made.
              </div>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="alert" style={{ marginTop: 10 }}>
          <span>{error}</span>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
        <button
          type="button"
          className="btn primary"
          disabled={busy || !ok}
          style={{ marginLeft: 'auto' }}
          onClick={() =>
            onSell({
              batchId,
              kind,
              channelId: kind === 'sale' ? channelId || null : null,
              units: n,
              unitPrice: kind === 'donation' ? 0 : p,
              soldOn: kind === 'reserved' ? todayISO() : soldOn,
              shippingCharged: si,
              shippingCost: so,
              person: named ? person : null,
            })
          }
        >
          {busy ? 'Saving…' : kind === 'reserved' ? 'Hold it' : 'Record it'}
        </button>
      </div>
    </div>
  )
}

/**
 * Where the shop sells, and what each place takes.
 *
 * The fee lives on the channel rather than on each sale because a fee
 * somebody has to remember to work out is a fee that gets left at zero, and
 * then every profit figure is wrong in the flattering direction. It is
 * editable here, in front of the numbers it moves, rather than buried in
 * settings: a channel showing "takes nothing" beside real sales is a
 * question a person will actually stop and answer.
 */
function Channels({
  channels,
  money,
  busy,
  onSave,
}: {
  channels: ChannelRow[]
  money: (n: number) => string
  busy: boolean
  onSave: (next: ChannelInput) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [pct, setPct] = useState('')
  const [flat, setFlat] = useState('')

  function start(c: ChannelRow | null) {
    setEditing(c ? c.id : 'new')
    setName(c ? c.name : '')
    setPct(c ? String(Number(c.fee_pct)) : '')
    setFlat(c ? String(Number(c.fee_flat)) : '')
  }

  return (
    <div className="pane" style={{ marginTop: 12 }}>
      <h3>
        Where you sell
        <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--txt-3)', textTransform: 'none', letterSpacing: 0 }}>
          what each place takes
        </span>
      </h3>

      {channels.length === 0 && (
        <div style={{ fontSize: 12, color: 'var(--txt-2)', marginBottom: 10 }}>
          Nowhere set up yet. A sale can still be recorded as direct — this is only for the places
          that take a cut of it.
        </div>
      )}

      <div className="guide" style={{ marginTop: 0 }}>
        {channels.map((c) => (
          <div className="guide-g" key={c.id}>
            <div className="guide-h">
              <span className={Number(c.fee_pct) === 0 && Number(c.fee_flat) === 0 ? 'guide-tag' : 'guide-tag alt'}>
                {Number(c.fee_pct) === 0 && Number(c.fee_flat) === 0 ? 'Takes nothing' : 'Takes'}
              </span>
              <button type="button" className="addnote" style={{ marginLeft: 'auto' }} onClick={() => start(c)}>
                edit
              </button>
            </div>
            <div className="guide-kv">
              <div className="guide-r">
                <span className="k">{c.name}</span>
                <span className="v">
                  {Number(c.fee_pct) === 0 && Number(c.fee_flat) === 0
                    ? '—'
                    : `${Number(c.fee_pct)}% + ${money(Number(c.fee_flat))}`}
                </span>
              </div>
            </div>
            {Number(c.fee_pct) === 0 && Number(c.fee_flat) === 0 && (
              <div className="guide-note">
                Nothing subtracted from a sale here yet. If this place does take a cut, every profit
                figure through it is reading high until you say so.
              </div>
            )}
          </div>
        ))}
      </div>

      {editing === null ? (
        <button type="button" className="btn sm" style={{ marginTop: 10 }} onClick={() => start(null)}>
          Add a place you sell
        </button>
      ) : (
        <div style={{ marginTop: 10 }}>
          <div className="grid3">
            <div className="fld">
              <label className="lbl" htmlFor="ch-name">Called</label>
              <input id="ch-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Etsy" />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor="ch-pct">Takes (%)</label>
              <input id="ch-pct" type="number" min="0" max="100" step="any" value={pct} onChange={(e) => setPct(e.target.value)} />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor="ch-flat">Plus, per sale</label>
              <input id="ch-flat" type="number" min="0" step="any" value={flat} onChange={(e) => setFlat(e.target.value)} />
              <div className="hint">Listing and processing fees that do not scale.</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" className="btn" onClick={() => setEditing(null)} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !name.trim()}
              style={{ marginLeft: 'auto' }}
              onClick={() => {
                onSave({
                  ...(editing === 'new' ? {} : { id: editing }),
                  name,
                  feePct: Number(pct) || 0,
                  feeFlat: Number(flat) || 0,
                })
                setEditing(null)
              }}
            >
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * One sale, donation or reservation under its batch: what, who, and the
 * one thing you might do next -- settle a hold, or say who bought it.
 */
function SaleLine({
  sale: s,
  unitCost = 0,
  money,
  busy,
  people,
  channels,
  onUndo,
  onSettle,
  onPerson,
}: {
  sale: SaleRow
  /** What one cost to make -- what a donation gave away. */
  unitCost?: number
  money: (n: number) => string
  busy: boolean
  people: KnownPerson[]
  channels: ChannelRow[]
  onUndo: () => void
  onSettle: (how: SettleInput) => void
  onPerson: (person: PersonInput | null) => void
}) {
  const kind: SaleKind = s.kind ?? 'sale'
  const [mode, setMode] = useState<'none' | 'who' | 'paid'>('none')
  const [person, setPerson] = useState<PersonInput>(emptyPerson(kind === 'donation' ? 'nonprofit' : 'individual'))
  const [price, setPrice] = useState(String(Number(s.unit_price) || ''))
  const [channelId, setChannelId] = useState('')
  const [paidOn, setPaidOn] = useState(todayISO())
  const net =
    Number(s.units) * Number(s.unit_price) - Number(s.fee_total) + Number(s.shipping_charged ?? 0) - Number(s.shipping_cost ?? 0)
  return (
    <div className="guide-r" style={{ flexWrap: 'wrap' }} data-testid="sale-line">
      <span className="k">
        {kind !== 'sale' && <span className={`saletag ${kind}`}>{SALE_KIND_LABEL[kind]}</span>}
        {s.units}
        {kind === 'donation' ? '' : ` at ${money(Number(s.unit_price))}`}
        {s.channel_name ? ` · ${s.channel_name}` : ''} · {s.sold_on}
        {Number(s.shipping_charged ?? 0) > 0 || Number(s.shipping_cost ?? 0) > 0
          ? ` · shipping ${money(Number(s.shipping_charged ?? 0))} in, ${money(Number(s.shipping_cost ?? 0))} out`
          : ''}
        {s.client_id && s.client_name ? (
          <>
            {' · '}
            <Link to={`/clients?open=${s.client_id}`}>{s.client_name}</Link>
          </>
        ) : (
          kind !== 'reserved' && (
            <button
              type="button"
              className="addnote"
              style={{ marginLeft: 8 }}
              disabled={busy}
              onClick={() => setMode(mode === 'who' ? 'none' : 'who')}
            >
              + who
            </button>
          )
        )}
      </span>
      <span className="v">
        {kind === 'reserved' ? (
          <>
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => setMode(mode === 'paid' ? 'none' : 'paid')}>
              They paid
            </button>
            <button
              type="button"
              className="btn sm"
              style={{ marginLeft: 6 }}
              disabled={busy}
              onClick={() => onSettle({ as: 'donation', unitPrice: 0, channelId: null, soldOn: todayISO() })}
            >
              Given
            </button>
          </>
        ) : kind === 'donation' ? (
          <span title="Nothing came in; this is what it cost you to make">
            gave {money(Number(s.units) * unitCost + Number(s.shipping_cost ?? 0))} at cost
          </span>
        ) : (
          money(net)
        )}
        <button type="button" className="addnote" style={{ marginLeft: 8 }} disabled={busy} onClick={onUndo}>
          {kind === 'reserved' ? 'release' : 'remove'}
        </button>
      </span>
      {mode === 'who' && (
        <div className="whoform" style={{ flexBasis: '100%' }}>
          <PersonFields id={`who-${s.id}`} value={person} onChange={setPerson} people={people} />
          <div className="btnrow" style={{ marginTop: 6 }}>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || !hasPerson(person)}
              onClick={() => {
                onPerson(person)
                setMode('none')
              }}
            >
              Save
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setMode('none')}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {mode === 'paid' && (
        <div className="whoform" style={{ flexBasis: '100%' }}>
          <div className="grid3">
            <div className="fld">
              <label className="lbl" htmlFor={`paidon-${s.id}`}>Day paid</label>
              <input id={`paidon-${s.id}`} type="date" max={todayISO()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor={`paid-${s.id}`}>Price each</label>
              <input id={`paid-${s.id}`} type="number" min="0" step="any" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor={`paidch-${s.id}`}>Where</label>
              <select id={`paidch-${s.id}`} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                <option value="">Direct — nobody takes a cut</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="btnrow" style={{ marginTop: 6 }}>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || price.trim() === '' || !(Number(price) >= 0) || paidOn === '' || paidOn > todayISO()}
              onClick={() => {
                onSettle({ as: 'sale', unitPrice: Number(price), channelId: channelId || null, soldOn: paidOn })
                setMode('none')
              }}
            >
              Record the sale
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setMode('none')}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

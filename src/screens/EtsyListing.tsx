/**
 * A Shelf product's Etsy listing: the words, the price, the files, and the
 * two things only a person does -- Approve for publishing, and Publish
 * (CG, 17 Dec 2026: "I review and publish every listing myself").
 *
 * Claude can fill all of this in and make the Etsy draft. It cannot press
 * either button: there is no tool for it, and tools.test.ts fails if one
 * appears. Approval is a fingerprint of the exact listing approved, so a
 * change afterwards, by anyone, takes it back.
 */
import { useEffect, useMemo, useState } from 'react'
import type { ChannelRow, ProductEventRow, ProductListing, ProductMediaKind, ShopContext } from '../lib/data.types'
import {
  approveProductForPublishing,
  listChannels,
  listProductEvents,
  loadEtsyConnection,
  loadListingTexts,
  loadProductListing,
  saveProductListing,
  setProductEtsy,
  setProductMedia,
} from '../lib/data'
import type { EtsyConnectionRow } from '../lib/data.types'
import { approvalHash, draftPayload, mergeTexts, parseTags, requiredBlocks, shippingProfileInfo, TAGS_MAX, TITLE_MAX, withBlocks, type ListingTexts } from '../lib/listing'
import { publishBlocker } from '../lib/etsy/listings'
import { productMargin } from '../lib/productPrice'
import { toRateSet } from '../lib/data.types'

interface Form {
  listing_title: string
  description_md: string
  tags: string
  price: string
  made_to_order: boolean
  listing_quantity: string
  processing_days: string
  has_magnets: boolean
  uses_copernicus: boolean
  etsy_taxonomy_id: string
  etsy_shipping_profile_id: string
  etsy_readiness_state_id: string
  etsy_return_policy_id: string
  media: string
  material_id: string
  printer_id: string
  grams_per_unit: string
  print_hours_per_unit: string
  finishing_hours_per_unit: string
  weight_packed_g: string
  package_l_mm: string
  package_w_mm: string
  package_h_mm: string
}

const toForm = (p: ProductListing): Form => ({
  listing_title: p.listing_title ?? '',
  description_md: p.description_md ?? '',
  tags: p.tags.join(', '),
  price: p.price == null ? '' : String(p.price),
  made_to_order: p.made_to_order,
  listing_quantity: p.listing_quantity == null ? '' : String(p.listing_quantity),
  processing_days: p.processing_days == null ? '' : String(p.processing_days),
  has_magnets: p.has_magnets,
  uses_copernicus: p.uses_copernicus,
  etsy_taxonomy_id: p.etsy_taxonomy_id ?? '',
  etsy_shipping_profile_id: p.etsy_shipping_profile_id ?? '',
  etsy_readiness_state_id: p.etsy_readiness_state_id ?? '',
  etsy_return_policy_id: p.etsy_return_policy_id ?? '',
  media: p.media.map((m) => `${m.kind}: ${m.path}`).join('\n'),
  material_id: p.material_id ?? '',
  printer_id: p.printer_id ?? '',
  grams_per_unit: p.grams_per_unit == null ? '' : String(p.grams_per_unit),
  print_hours_per_unit: p.print_hours_per_unit == null ? '' : String(p.print_hours_per_unit),
  finishing_hours_per_unit: p.finishing_hours_per_unit == null ? '' : String(p.finishing_hours_per_unit),
  weight_packed_g: p.weight_packed_g == null ? '' : String(p.weight_packed_g),
  package_l_mm: p.package_l_mm == null ? '' : String(p.package_l_mm),
  package_w_mm: p.package_w_mm == null ? '' : String(p.package_w_mm),
  package_h_mm: p.package_h_mm == null ? '' : String(p.package_h_mm),
})

/** "photo: /path", one per line; a bare path is a photo. */
function parseMedia(text: string): { kind: ProductMediaKind; path: string }[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^(photo|video|handout)\s*:\s*(.+)$/i.exec(l)
      return m ? { kind: m[1]!.toLowerCase() as ProductMediaKind, path: m[2]!.trim() } : { kind: 'photo' as const, path: l }
    })
}

const n = (s: string) => (s.trim() === '' ? null : Number(s))

export default function EtsyListing({ ctx, productId, unitCost, onChanged }: { ctx: ShopContext; productId: string; unitCost: number | null; onChanged?: () => void }) {
  const shopId = ctx.shop.id
  const [p, setP] = useState<ProductListing | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [texts, setTexts] = useState<ListingTexts | null>(null)
  const [conn, setConn] = useState<EtsyConnectionRow | null>(null)
  const [channels, setChannels] = useState<ChannelRow[]>([])
  const [events, setEvents] = useState<ProductEventRow[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

  const load = async () => {
    const [prod, t, c, ch, ev] = await Promise.all([
      loadProductListing(shopId, productId),
      loadListingTexts(shopId),
      loadEtsyConnection(shopId),
      listChannels(shopId),
      listProductEvents(shopId, productId, 20),
    ])
    setP(prod)
    setForm(toForm(prod))
    setTexts(mergeTexts(t as never))
    setConn(c)
    setChannels(ch)
    setEvents(ev)
  }

  useEffect(() => {
    void load().catch((e) => setError(e instanceof Error ? e.message : String(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, productId])

  const money = useMemo(() => new Intl.NumberFormat(ctx.shop.locale, { style: 'currency', currency: ctx.shop.currency }), [ctx.shop.locale, ctx.shop.currency])

  if (error && !p) return <div className="alert" style={{ marginTop: 10 }}><span>{error}</span></div>
  if (!p || !form || !texts) return <div className="hint" style={{ padding: 8 }}>Loading the Etsy listing…</div>

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v })
  const tags = parseTags(form.tags)
  const preview = { ...p, listing_title: form.listing_title, description_md: form.description_md, tags, price: n(form.price), made_to_order: form.made_to_order, listing_quantity: n(form.listing_quantity), has_magnets: form.has_magnets, uses_copernicus: form.uses_copernicus, etsy_taxonomy_id: form.etsy_taxonomy_id || null, etsy_shipping_profile_id: form.etsy_shipping_profile_id || null, etsy_readiness_state_id: form.etsy_readiness_state_id || null, etsy_return_policy_id: form.etsy_return_policy_id || null, weight_packed_g: n(form.weight_packed_g), package_l_mm: n(form.package_l_mm), package_w_mm: n(form.package_w_mm), package_h_mm: n(form.package_h_mm) }
  const shipping = shippingProfileInfo(preview.etsy_shipping_profile_id, conn?.shipping_profiles)
  const problems = draftPayload(preview, texts, shipping).problems
  const dirty = JSON.stringify(form) !== JSON.stringify(toForm(p))
  const approved = !!p.publish_approved_hash && p.publish_approved_hash === approvalHash(p)
  const blocker = publishBlocker(p)

  // What a sale at this price leaves, through the shop's Etsy channel.
  const etsyChannel = channels.find((c) => c.id === texts.etsy_channel_id) ?? channels.find((c) => c.name.toLowerCase() === 'etsy' && !c.archived) ?? null
  const ch = etsyChannel ? { id: etsyChannel.id, name: etsyChannel.name, feePct: Number(etsyChannel.fee_pct), feeFlat: Number(etsyChannel.fee_flat) } : null
  const price = n(form.price)
  let check: ReturnType<typeof productMargin> | null = null
  let checkWhy: string | null = null
  try {
    if (price != null && price > 0)
      check = productMargin({
        price,
        inputs: { grams_per_unit: n(form.grams_per_unit), print_hours_per_unit: n(form.print_hours_per_unit), finishing_hours_per_unit: n(form.finishing_hours_per_unit) },
        rates: toRateSet(ctx.rateCard, ctx.shop),
        material: ctx.materials.find((m) => m.id === form.material_id) ?? null,
        printer: ctx.printers.find((x) => x.id === form.printer_id) ?? null,
        channel: ch,
        shelfUnitCost: unitCost,
      })
  } catch (e) {
    checkWhy = e instanceof Error ? e.message : String(e)
  }

  const act = async (label: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(label)
    setError(null)
    setNote(null)
    try {
      await fn()
      setNote(done)
      await load()
      onChanged?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
      setConfirming(false)
    }
  }

  const save = () =>
    act('save', async () => {
      await saveProductListing(shopId, productId, {
        listing_title: form.listing_title || null,
        description_md: form.description_md || null,
        tags,
        made_to_order: form.made_to_order,
        listing_quantity: n(form.listing_quantity),
        processing_days: n(form.processing_days),
        has_magnets: form.has_magnets,
        uses_copernicus: form.uses_copernicus,
        etsy_taxonomy_id: form.etsy_taxonomy_id || null,
        etsy_shipping_profile_id: form.etsy_shipping_profile_id || null,
        etsy_readiness_state_id: form.etsy_readiness_state_id || null,
        etsy_return_policy_id: form.etsy_return_policy_id || null,
        material_id: form.material_id || null,
        printer_id: form.printer_id || null,
        grams_per_unit: n(form.grams_per_unit),
        print_hours_per_unit: n(form.print_hours_per_unit),
        finishing_hours_per_unit: n(form.finishing_hours_per_unit),
        weight_packed_g: n(form.weight_packed_g),
        package_l_mm: n(form.package_l_mm),
        package_w_mm: n(form.package_w_mm),
        package_h_mm: n(form.package_h_mm),
      })
      // The price is the person's, typed here. No tool can set it.
      if (n(form.price) !== p.price || check) await setProductEtsy(shopId, productId, { price: n(form.price), price_basis: check })
      await setProductMedia(shopId, productId, parseMedia(form.media))
      const fresh = await loadProductListing(shopId, productId)
      if (fresh.publish_approved_hash && fresh.publish_approved_hash !== approvalHash(fresh)) await approveProductForPublishing(shopId, productId, null)
    }, 'Saved.')

  const select = (k: 'etsy_shipping_profile_id' | 'etsy_readiness_state_id' | 'etsy_return_policy_id', list: { id: string; title: string; detail?: string }[], label: string) => (
    <div className="fld">
      <label className="lbl" htmlFor={`el-${k}-${p.id}`}>{label}</label>
      <select id={`el-${k}-${p.id}`} value={form[k]} onChange={(e) => set(k, e.target.value)}>
        <option value="">—</option>
        {list.map((x) => (
          <option key={x.id} value={x.id}>{x.title}{x.detail ? ` · ${x.detail}` : ''} (#{x.id})</option>
        ))}
        {form[k] && !list.some((x) => x.id === form[k]) && <option value={form[k]}>#{form[k]}</option>}
      </select>
    </div>
  )

  return (
    // Folded: a product is opened to sell one far more often than to edit
    // its listing, and this form is longer than everything else on the page.
    <details className="pane" style={{ margin: '10px 0 4px' }} aria-label="Etsy listing">
      <summary style={{ display: 'flex', gap: 10, alignItems: 'baseline', cursor: 'pointer' }}>
        <b style={{ fontSize: 13 }}>▸ Etsy listing</b>
        <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--txt-3)' }}>
          {p.etsy_listing_id ? `#${p.etsy_listing_id} · ${p.etsy_state}` : 'not on Etsy yet'}
          {p.etsy_last_synced_at ? ` · synced ${new Date(p.etsy_last_synced_at).toLocaleString()}` : ''}
          {dirty ? ' · unsaved changes' : problems.length > 0 && p.etsy_state !== 'active' ? ` · ${problems.length} thing${problems.length === 1 ? '' : 's'} to fill in` : ''}
        </span>
      </summary>
      {error && <div className="alert" style={{ marginBottom: 8 }}><span style={{ whiteSpace: 'pre-wrap' }}>{error}</span></div>}
      {note && <div className="hint" role="status" style={{ marginBottom: 8 }}>{note}</div>}

      <div className="fld">
        <label className="lbl" htmlFor={`el-title-${p.id}`}>Title <span style={{ color: [...form.listing_title].length > TITLE_MAX ? 'var(--neg)' : 'var(--txt-3)' }}>{[...form.listing_title].length}/{TITLE_MAX}</span></label>
        <input id={`el-title-${p.id}`} value={form.listing_title} onChange={(e) => set('listing_title', e.target.value)} placeholder={p.name} />
      </div>
      {/* Before the description: these two decide which texts it must carry. */}
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8, fontSize: 13 }}>
        <label><input type="checkbox" checked={form.has_magnets} onChange={(e) => set('has_magnets', e.target.checked)} /> Has magnets</label>
        <label><input type="checkbox" checked={form.uses_copernicus} onChange={(e) => set('uses_copernicus', e.target.checked)} /> Made from Copernicus data</label>
      </div>
      <div className="fld" style={{ marginTop: 8 }}>
        <label className="lbl" htmlFor={`el-desc-${p.id}`}>Description</label>
        <textarea id={`el-desc-${p.id}`} rows={8} value={form.description_md} onChange={(e) => set('description_md', e.target.value)} />
        <button type="button" className="linkbtn" style={{ width: 'auto', fontSize: 11 }} onClick={() => set('description_md', withBlocks(form.description_md, requiredBlocks({ has_magnets: form.has_magnets, uses_copernicus: form.uses_copernicus }, texts)))}>
          add the required texts that are missing
        </button>
      </div>
      <div className="grid2" style={{ marginTop: 8 }}>
        <div className="fld">
          <label className="lbl" htmlFor={`el-tags-${p.id}`}>Tags, comma-separated <span style={{ color: tags.length > TAGS_MAX ? 'var(--neg)' : 'var(--txt-3)' }}>{tags.length}/{TAGS_MAX}</span></label>
          <input id={`el-tags-${p.id}`} value={form.tags} onChange={(e) => set('tags', e.target.value)} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`el-price-${p.id}`}>Price ({ctx.shop.currency})</label>
          <input id={`el-price-${p.id}`} type="number" min="0" step="0.01" value={form.price} onChange={(e) => set('price', e.target.value)} />
          {price != null && price > 0 && (
            <div className="hint" style={{ color: check?.below_cost ? 'var(--neg)' : undefined }}>
              {check ? (
                <>
                  One piece costs {money.format(check.cost_per_piece)} · Etsy takes {money.format(check.fee)}
                  {ch ? ` (${ch.feePct}% + ${money.format(ch.feeFlat)}, ${ch.name} channel)` : ' (no Etsy channel on the Shelf)'} · you keep {money.format(check.kept)} ·{' '}
                  <b>{check.below_cost ? `${money.format(check.margin)}: below cost` : `${money.format(check.margin)} margin (${check.margin_pct}%)`}</b>
                  {check.missing_costs.length > 0 && <> · not counted yet: {check.missing_costs.join(', ')}</>}
                  {unitCost != null && <> · last Shelf batch cost {money.format(unitCost)} a piece</>}
                </>
              ) : (
                checkWhy
              )}
            </div>
          )}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0,1fr))', gap: 8, marginTop: 8 }}>
        <div className="fld">
          <label className="lbl" htmlFor={`el-mat-${p.id}`}>Material</label>
          <select id={`el-mat-${p.id}`} value={form.material_id} onChange={(e) => set('material_id', e.target.value)}>
            <option value="">—</option>
            {ctx.materials.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`el-prn-${p.id}`}>Printer</label>
          <select id={`el-prn-${p.id}`} value={form.printer_id} onChange={(e) => set('printer_id', e.target.value)}>
            <option value="">—</option>
            {ctx.printers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`el-g-${p.id}`}>Grams a piece</label>
          <input id={`el-g-${p.id}`} type="number" min="0" value={form.grams_per_unit} onChange={(e) => set('grams_per_unit', e.target.value)} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`el-h-${p.id}`}>Print hours a piece</label>
          <input id={`el-h-${p.id}`} type="number" min="0" step="0.05" value={form.print_hours_per_unit} onChange={(e) => set('print_hours_per_unit', e.target.value)} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`el-f-${p.id}`}>Finishing hours a piece</label>
          <input id={`el-f-${p.id}`} type="number" min="0" step="0.05" value={form.finishing_hours_per_unit} onChange={(e) => set('finishing_hours_per_unit', e.target.value)} />
        </div>
      </div>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8, fontSize: 13 }}>
        <label><input type="checkbox" checked={form.made_to_order} onChange={(e) => set('made_to_order', e.target.checked)} /> Made to order</label>
        {form.made_to_order ? (
          <label>Quantity to offer <input type="number" min="0" style={{ width: 70 }} value={form.listing_quantity} onChange={(e) => set('listing_quantity', e.target.value)} /></label>
        ) : (
          <span style={{ color: 'var(--txt-2)' }}>Quantity: {p.units_left} on the Shelf</span>
        )}
        <label>Processing days <input type="number" min="0" style={{ width: 60 }} value={form.processing_days} onChange={(e) => set('processing_days', e.target.value)} /></label>
      </div>
      <div className="grid2" style={{ marginTop: 8 }}>
        {select('etsy_shipping_profile_id', conn?.shipping_profiles ?? [], 'Shipping profile')}
        {select('etsy_readiness_state_id', conn?.readiness_states ?? [], 'Processing profile')}
        {select('etsy_return_policy_id', conn?.return_policies ?? [], 'Return policy')}
        <div className="fld">
          <label className="lbl" htmlFor={`el-tax-${p.id}`}>Etsy category number</label>
          <input id={`el-tax-${p.id}`} value={form.etsy_taxonomy_id} onChange={(e) => set('etsy_taxonomy_id', e.target.value.trim())} placeholder="Ask Claude to find it" />
        </div>
      </div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 8, fontSize: 13, alignItems: 'center' }}>
        <span className="lbl" style={{ margin: 0 }}>
          Parcel{shipping?.kind === 'calculated' ? ' (needed: calculated shipping)' : ''}
        </span>
        <label>Packed weight, g <input type="number" min="0" style={{ width: 70 }} value={form.weight_packed_g} onChange={(e) => set('weight_packed_g', e.target.value)} /></label>
        <label>Box L×W×H, mm{' '}
          <input type="number" min="0" aria-label="Box length, mm" style={{ width: 60 }} value={form.package_l_mm} onChange={(e) => set('package_l_mm', e.target.value)} />
          {' × '}
          <input type="number" min="0" aria-label="Box width, mm" style={{ width: 60 }} value={form.package_w_mm} onChange={(e) => set('package_w_mm', e.target.value)} />
          {' × '}
          <input type="number" min="0" aria-label="Box height, mm" style={{ width: 60 }} value={form.package_h_mm} onChange={(e) => set('package_h_mm', e.target.value)} />
        </label>
      </div>
      <div className="fld" style={{ marginTop: 8 }}>
        <label className="lbl" htmlFor={`el-media-${p.id}`}>Files, in order (first photo is the hero)</label>
        <textarea id={`el-media-${p.id}`} rows={4} style={{ fontFamily: 'var(--mono)', fontSize: 11 }} value={form.media} onChange={(e) => set('media', e.target.value)} placeholder={'photo: /Users/…/hero.jpg\nvideo: /Users/…/turntable.mp4\nhandout: /Users/…/maui.pdf'} />
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn sm primary" disabled={!!busy || !dirty} onClick={() => void save()}>Save listing</button>
        {dirty && <span className="hint">Unsaved changes.</span>}
      </div>

      {problems.length > 0 && (
        <div style={{ marginTop: 10, fontSize: 12 }}>
          <div className="lbl">Before it can go to Etsy</div>
          <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
            {problems.map((x) => <li key={x}>{x}</li>)}
          </ul>
        </div>
      )}

      <div style={{ borderTop: '1px solid var(--line)', marginTop: 12, paddingTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {p.etsy_listing_id && (
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => void act('read', async () => (await import('../lib/etsy/app')).readBack(shopId, productId), 'Read back from Etsy.')}>
            Read back from Etsy
          </button>
        )}
        {approved ? (
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => void act('unapprove', () => approveProductForPublishing(shopId, productId, null), 'Approval taken back.')}>
            ✓ Approved · take back
          </button>
        ) : (
          <button
            type="button"
            className="btn sm"
            disabled={!!busy || dirty || !p.etsy_listing_id || problems.length > 0}
            title={!p.etsy_listing_id ? 'Make the Etsy draft first.' : problems.length ? 'Fix the list above first.' : dirty ? 'Save first.' : ''}
            onClick={() => void act('approve', () => approveProductForPublishing(shopId, productId, approvalHash(p)), 'Approved for publishing. Change anything and the approval is taken back.')}
          >
            Approve for publishing
          </button>
        )}
        {confirming ? (
          <>
            <span style={{ fontSize: 12 }}>Publish “{p.listing_title}” at {p.price != null ? money.format(p.price) : '—'}? It goes live on Etsy and the $0.20 listing fee is charged.</span>
            <button type="button" className="btn sm primary" disabled={!!busy} onClick={() => void act('publish', async () => (await import('../lib/etsy/app')).publishFromApp(shopId, productId), 'Published on Etsy.')}>
              Yes, publish
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setConfirming(false)}>Cancel</button>
          </>
        ) : (
          <button type="button" className="btn sm primary" disabled={!!busy || dirty || !!blocker} title={blocker ?? ''} onClick={() => setConfirming(true)}>
            Publish on Etsy
          </button>
        )}
        {blocker && p.etsy_state !== 'active' && <span className="hint">{blocker}</span>}
      </div>

      {events.length > 0 && (
        <details style={{ marginTop: 10, fontSize: 12 }}>
          <summary>Activity ({events.length})</summary>
          <table style={{ marginTop: 6 }}>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td style={{ whiteSpace: 'nowrap', color: 'var(--txt-3)' }}>{new Date(e.at.endsWith('Z') ? e.at : `${e.at}Z`).toLocaleString()}</td>
                  <td style={{ fontFamily: 'var(--mono)', fontSize: 10 }}>{e.tool}</td>
                  <td>{e.result}</td>
                  <td>{e.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </details>
  )
}

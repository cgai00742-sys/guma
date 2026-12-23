/**
 * The Etsy work itself: read the shop, make a draft, change it, read it
 * back, and -- from the app only -- publish it.
 *
 * Shared by the MCP server and the desktop app. Everything outside is passed
 * in: the Etsy client, the data functions, and (for media) a way to read
 * files. Every Etsy call writes one line to the product's activity log --
 * the tool, the listing id, what happened -- so the person can see exactly
 * what Claude did (CG, 17 Dec 2026).
 *
 * WHAT IS NOT HERE: deleting a listing. There is no function for it, the
 * sign-in never asks for the listings_d scope, and tools.test.ts fails if a
 * tool ever gains it.
 */
import type * as Local from '../data.local'
import type { EtsyConnectionRow, ProductListing } from '../data.types'
import { profilesFrom } from '../data.types'
import {
  approvalHash,
  diff,
  draftPayload,
  listingQuantity,
  mediaProblems,
  mergeTexts,
  PARCEL_FIELDS,
  shippingProfileInfo,
  toForm,
  type ShippingProfileInfo,
  type ListingTexts,
  type MediaFacts,
} from '../listing'
import { EtsyError, type EtsyClient } from './client'

export type Data = Pick<
  typeof Local,
  | 'loadProductListing'
  | 'setProductEtsy'
  | 'logProductEvent'
  | 'loadEtsyConnection'
  | 'saveEtsyConnection'
  | 'loadListingTexts'
  | 'replaceEtsyTaxonomy'
  | 'searchEtsyTaxonomy'
  | 'linesOfProduct'
>

export interface Files {
  facts(path: string): Promise<MediaFacts>
  read(path: string): Promise<Uint8Array>
}

export interface Deps {
  client: EtsyClient
  data: Data
  shopId: string
  now?: () => Date
}

export const iso = (d: Deps) => (d.now ? d.now() : new Date()).toISOString()

export async function texts(d: Deps): Promise<ListingTexts> {
  return mergeTexts((await d.data.loadListingTexts(d.shopId)) as never)
}

export async function etsyShopId(d: Deps): Promise<string> {
  const c = await d.data.loadEtsyConnection(d.shopId)
  if (!c?.etsy_shop_id) throw new Error('Etsy is not connected yet. Connect it in Guma → Settings → Etsy.')
  return c.etsy_shop_id
}

/** Run one Etsy call and log it either way. */
async function logged<T>(d: Deps, productId: string, tool: string, listingId: string | null, what: string, run: () => Promise<T>): Promise<T> {
  try {
    const out = await run()
    await d.data.logProductEvent(d.shopId, productId, { tool, listingId, result: 'ok', detail: what })
    return out
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await d.data.logProductEvent(d.shopId, productId, { tool, listingId, result: 'error', detail: `${what}: ${msg}` })
    throw e
  }
}

/**
 * The product's shipping profile and whether it is calculated. When the
 * saved list cannot say (the profile is new, or was saved before Guma read
 * profile_type), the profiles are read from Etsy once more -- reads only --
 * so a calculated profile is never mistaken for a fixed-price one.
 */
export async function shippingOf(d: Deps, p: { etsy_shipping_profile_id: string | null }): Promise<ShippingProfileInfo | null> {
  const conn = await d.data.loadEtsyConnection(d.shopId)
  const info = shippingProfileInfo(p.etsy_shipping_profile_id, conn?.shipping_profiles)
  if (!info || info.kind !== null || !conn?.etsy_shop_id) return info
  const fresh = await syncShop(d)
  return shippingProfileInfo(p.etsy_shipping_profile_id, fresh.shipping_profiles)
}

/** A product in a product line is sold through the line's listing. */
async function refuseIfInLine(d: Deps, productId: string, tool: string) {
  const lines = await d.data.linesOfProduct(d.shopId, productId)
  if (!lines.length) return
  const why = `This product belongs to the product line "${lines[0]!.name}"${lines[0]!.etsy_listing_id ? ` (Etsy listing ${lines[0]!.etsy_listing_id})` : ''}. Its listing is the line's: use guma_etsy_line_sync.`
  await d.data.logProductEvent(d.shopId, productId, { tool, result: 'refused', detail: why })
  throw new Error(why)
}

/* ------------------------------------------------------------------ *
 * The shop
 * ------------------------------------------------------------------ */

/**
 * After sign-in, and whenever asked: who is signed in, which shop, and the
 * shipping profiles, processing profiles and return policies a listing
 * must name.
 */
export async function syncShop(d: Deps): Promise<EtsyConnectionRow> {
  const me = await d.client.request<{ user_id: number; shop_id: number | null }>('GET', '/users/me')
  if (!me.shop_id) throw new Error('This Etsy account has no shop.')
  const shopId = String(me.shop_id)
  const shop = await d.client.request<{ shop_name: string }>('GET', `/shops/${shopId}`)
  const [ship, ready, ret] = await Promise.all([
    d.client.request<{ results: any[] }>('GET', `/shops/${shopId}/shipping-profiles`),
    d.client.request<{ results: any[] }>('GET', `/shops/${shopId}/readiness-state-definitions`, { query: { limit: 100 } }),
    d.client.request<{ results: any[] }>('GET', `/shops/${shopId}/policies/return`),
  ])
  const row: Partial<EtsyConnectionRow> = {
    etsy_user_id: String(me.user_id),
    etsy_shop_id: shopId,
    etsy_shop_name: shop.shop_name ?? null,
    shipping_profiles: profilesFrom('shipping', (ship.results ?? []).filter((x: any) => !x.is_deleted)),
    readiness_states: profilesFrom('readiness', ready.results ?? []),
    return_policies: profilesFrom('returns', ret.results ?? []),
    synced_at: iso(d),
  }
  await d.data.saveEtsyConnection(d.shopId, row)
  return (await d.data.loadEtsyConnection(d.shopId))!
}

interface TaxNode {
  id: number
  level: number
  name: string
  parent_id: number | null
  children?: TaxNode[]
}

/** Etsy's seller taxonomy, flattened with full paths, cached. */
export async function refreshTaxonomy(d: Deps): Promise<number> {
  const res = await d.client.request<{ results: TaxNode[] }>('GET', '/seller-taxonomy/nodes', { auth: false })
  const rows: { taxonomy_id: string; parent_id: string | null; name: string; path: string; level: number }[] = []
  const walk = (n: TaxNode, trail: string[]) => {
    const path = [...trail, n.name]
    rows.push({ taxonomy_id: String(n.id), parent_id: n.parent_id == null ? null : String(n.parent_id), name: n.name, path: path.join(' > '), level: n.level })
    for (const c of n.children ?? []) walk(c, path)
  }
  for (const n of res.results ?? []) walk(n, [])
  await d.data.replaceEtsyTaxonomy(d.shopId, rows)
  return rows.length
}

/* ------------------------------------------------------------------ *
 * Drafts
 * ------------------------------------------------------------------ */

async function checkMedia(p: ProductListing, t: ListingTexts, files: Files): Promise<string[]> {
  const facts = new Map<string, MediaFacts>()
  for (const m of p.media) facts.set(m.path, await files.facts(m.path))
  return mediaProblems(p.media, facts, t)
}

export function refuse(problems: string[]): never {
  throw new Error(`Not sent to Etsy. Fix these first:\n- ${problems.join('\n- ')}`)
}

export const mimeOf = (path: string) => {
  const ext = path.toLowerCase().split('.').pop()
  return ext === 'png' ? 'image/png' : ext === 'mov' ? 'video/quicktime' : ext === 'mp4' ? 'video/mp4' : 'image/jpeg'
}
export const baseName = (path: string) => path.split(/[\\/]/).pop() || 'file'

async function uploadMedia(d: Deps, files: Files, p: ProductListing, shop: string, listingId: string, tool: string) {
  const photos = p.media.filter((m) => m.kind === 'photo')
  const videos = p.media.filter((m) => m.kind === 'video')
  const images: { rank: number; path: string; listing_image_id: number }[] = []
  for (const [i, m] of photos.entries()) {
    const form = new FormData()
    const bytes = await files.read(m.path)
    form.set('image', new Blob([bytes as BlobPart], { type: mimeOf(m.path) }), baseName(m.path))
    form.set('rank', String(i + 1))
    const img = await logged(d, p.id, tool, listingId, `upload photo ${i + 1} ${baseName(m.path)}`, () =>
      d.client.request<{ listing_image_id: number }>('POST', `/shops/${shop}/listings/${listingId}/images`, { multipart: form }),
    )
    images.push({ rank: i + 1, path: m.path, listing_image_id: img.listing_image_id })
  }
  const vids: { path: string; video_id: number }[] = []
  for (const m of videos) {
    const form = new FormData()
    const bytes = await files.read(m.path)
    form.set('video', new Blob([bytes as BlobPart], { type: mimeOf(m.path) }), baseName(m.path))
    form.set('name', baseName(m.path))
    const v = await logged(d, p.id, tool, listingId, `upload video ${baseName(m.path)}`, () =>
      d.client.request<{ video_id: number }>('POST', `/shops/${shop}/listings/${listingId}/videos`, { multipart: form }),
    )
    vids.push({ path: m.path, video_id: v.video_id })
  }
  return { images, videos: vids }
}

/**
 * A draft listing from a product. state = draft, always: createDraftListing
 * cannot make anything else, and nothing here sets a state.
 */
export async function createDraft(d: Deps, files: Files, productId: string, opts: { dryRun?: boolean } = {}) {
  const p = await d.data.loadProductListing(d.shopId, productId)
  await refuseIfInLine(d, productId, 'guma_etsy_create_draft')
  if (p.etsy_listing_id)
    throw new Error(
      `This product already has Etsy listing ${p.etsy_listing_id}. Use guma_etsy_update_draft to change it; a second listing would be a duplicate.`,
    )
  const t = await texts(d)
  const built = draftPayload(p, t, await shippingOf(d, p))
  const problems = [...(built.payload ? [] : built.problems), ...(await checkMedia(p, t, files))]
  if (problems.length) {
    await d.data.logProductEvent(d.shopId, productId, { tool: 'guma_etsy_create_draft', result: 'refused', detail: problems.join(' | ') })
    refuse(problems)
  }
  const payload = built.payload!
  const media = {
    photos_in_order: p.media.filter((m) => m.kind === 'photo').map((m, i) => ({ rank: i + 1, path: m.path })),
    videos: p.media.filter((m) => m.kind === 'video').map((m) => m.path),
  }
  if (opts.dryRun) {
    const conn = await d.data.loadEtsyConnection(d.shopId)
    await d.data.logProductEvent(d.shopId, productId, { tool: 'guma_etsy_create_draft', result: 'dry_run', detail: 'payload checked, nothing sent' })
    return {
      dry_run: true,
      request: { method: 'POST', path: `/v3/application/shops/${conn?.etsy_shop_id ?? '{shop_id}'}/listings`, content_type: 'application/x-www-form-urlencoded', body: payload },
      then_uploads: media,
    }
  }
  const shop = await etsyShopId(d)
  const listing = await logged(d, productId, 'guma_etsy_create_draft', null, 'create draft listing', () =>
    d.client.request<{ listing_id: number; state: string; url?: string }>('POST', `/shops/${shop}/listings`, { form: toForm(payload as never) }),
  )
  const listingId = String(listing.listing_id)
  // Saved before the uploads, so a failed upload cannot leave a listing
  // Guma does not know about -- and a second create is refused.
  await d.data.setProductEtsy(d.shopId, productId, { etsy_listing_id: listingId, etsy_state: 'draft', etsy_last_synced_at: iso(d) })
  let uploaded: Awaited<ReturnType<typeof uploadMedia>> | null = null
  let uploadError: string | null = null
  try {
    uploaded = await uploadMedia(d, files, p, shop, listingId, 'guma_etsy_create_draft')
  } catch (e) {
    uploadError = e instanceof Error ? e.message : String(e)
  }
  return {
    listing_id: listingId,
    state: listing.state ?? 'draft',
    url: listing.url ?? null,
    sent: payload,
    uploaded,
    upload_error: uploadError,
    note: uploadError
      ? 'The draft exists on Etsy and is saved on the product, but not every file went up. Fix the file and run guma_etsy_update_draft with media: true.'
      : 'Draft only. Publishing is done by the person in Guma, on the product page.',
  }
}

/** Etsy returns the description with &#39; and friends; compare it as text. */
export const unescapeHtml = (s: unknown) =>
  typeof s === 'string'
    ? s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    : s

/** The listing as Etsy has it, in the shape the payload uses. */
async function readListing(d: Deps, listingId: string) {
  return d.client.request<any>('GET', `/listings/${listingId}`, { query: { includes: 'Images,Videos' } })
}

function priceOf(l: any): number | null {
  const pr = l?.price
  if (pr == null) return null
  if (typeof pr === 'number') return pr
  return pr.divisor ? pr.amount / pr.divisor : null
}

/**
 * Push a product's changes to its existing Etsy listing. Text and tags go
 * through updateListing (PATCH); price, quantity and the processing profile
 * go through the inventory call, which is the only place Etsy lets them
 * change. Media is re-sent only with media: true.
 */
export async function updateDraft(d: Deps, files: Files, productId: string, opts: { dryRun?: boolean; media?: boolean } = {}) {
  const p = await d.data.loadProductListing(d.shopId, productId)
  await refuseIfInLine(d, productId, 'guma_etsy_update_draft')
  if (!p.etsy_listing_id) throw new Error('This product has no Etsy listing yet. Use guma_etsy_create_draft first.')
  // One price and one quantity would wipe variations (CG, 19 Dec 2026):
  // a listing with them is a line's, changed only by guma_etsy_line_sync.
  const inv = await logged(d, productId, 'guma_etsy_update_draft', p.etsy_listing_id, 'read inventory for variations', () =>
    d.client.request<any>('GET', `/listings/${p.etsy_listing_id}/inventory`),
  )
  if ((inv.products ?? []).length > 1 || (inv.products ?? []).some((x: any) => (x.property_values ?? []).length)) {
    const why = `Etsy listing ${p.etsy_listing_id} has variations. guma_etsy_update_draft sends one price and quantity, which would wipe them: make it a product line and use guma_etsy_line_sync.`
    await d.data.logProductEvent(d.shopId, productId, { tool: 'guma_etsy_update_draft', listingId: p.etsy_listing_id, result: 'refused', detail: why })
    throw new Error(why)
  }
  const t = await texts(d)
  const built = draftPayload(p, t, await shippingOf(d, p))
  const problems = [...(built.payload ? [] : built.problems), ...(opts.media ? await checkMedia(p, t, files) : [])]
  if (problems.length) {
    await d.data.logProductEvent(d.shopId, productId, { tool: 'guma_etsy_update_draft', listingId: p.etsy_listing_id, result: 'refused', detail: problems.join(' | ') })
    refuse(problems)
  }
  const x = built.payload!
  const listingFields = {
    title: x.title,
    description: x.description,
    tags: x.tags,
    who_made: x.who_made,
    when_made: x.when_made,
    taxonomy_id: x.taxonomy_id,
    shipping_profile_id: x.shipping_profile_id,
    return_policy_id: x.return_policy_id,
    is_supply: x.is_supply,
    // The parcel, only with calculated shipping (draftPayload decides).
    ...Object.fromEntries(PARCEL_FIELDS.filter((k) => x[k] !== undefined).map((k) => [k, x[k]])),
  }
  const inventoryFields = { price: x.price, quantity: x.quantity, readiness_state_id: x.readiness_state_id }

  const shop = opts.dryRun ? ((await d.data.loadEtsyConnection(d.shopId))?.etsy_shop_id ?? '{shop_id}') : await etsyShopId(d)
  const current = await logged(d, productId, 'guma_etsy_update_draft', p.etsy_listing_id, 'read listing for diff', () => readListing(d, p.etsy_listing_id!))
  const before = {
    title: unescapeHtml(current.title),
    description: unescapeHtml(current.description),
    tags: current.tags ?? [],
    who_made: current.who_made,
    when_made: current.when_made,
    taxonomy_id: current.taxonomy_id,
    shipping_profile_id: current.shipping_profile_id,
    return_policy_id: current.return_policy_id,
    is_supply: current.is_supply,
    ...Object.fromEntries(PARCEL_FIELDS.map((k) => [k, current[k] ?? null])),
    price: priceOf(current),
    quantity: current.quantity,
    readiness_state_id: current.readiness_state_id,
  }
  const changes = diff(before, { ...listingFields, ...inventoryFields })
  const listingChanged = changes.some((c) => c.field in listingFields)
  const inventoryChanged = changes.some((c) => c.field in inventoryFields)

  if (opts.dryRun) {
    await d.data.logProductEvent(d.shopId, productId, { tool: 'guma_etsy_update_draft', listingId: p.etsy_listing_id, result: 'dry_run', detail: `${changes.length} change(s), nothing sent` })
    return {
      dry_run: true,
      diff: changes,
      requests: [
        listingChanged ? { method: 'PATCH', path: `/v3/application/shops/${shop}/listings/${p.etsy_listing_id}`, content_type: 'application/x-www-form-urlencoded', body: listingFields } : null,
        inventoryChanged ? { method: 'PUT', path: `/v3/application/listings/${p.etsy_listing_id}/inventory`, content_type: 'application/json', body: '(current inventory with price, quantity and readiness_state_id replaced)', values: inventoryFields } : null,
      ].filter(Boolean),
      media: opts.media ? p.media.filter((m) => m.kind !== 'handout').map((m) => `${m.kind}: ${m.path}`) : 'unchanged (pass media: true to re-send)',
    }
  }

  if (listingChanged)
    await logged(d, productId, 'guma_etsy_update_draft', p.etsy_listing_id, 'update listing text and tags', () =>
      d.client.request('PATCH', `/shops/${shop}/listings/${p.etsy_listing_id}`, { form: toForm(listingFields) }),
    )
  if (inventoryChanged) {
    const products = (inv.products ?? []).map((pr: any) => ({
      sku: pr.sku ?? '',
      property_values: (pr.property_values ?? []).map((v: any) => ({
        property_id: v.property_id,
        value_ids: v.value_ids,
        scale_id: v.scale_id,
        property_name: v.property_name,
        values: v.values,
      })),
      offerings: (pr.offerings ?? []).map((o: any) => ({
        price: inventoryFields.price,
        quantity: inventoryFields.quantity,
        is_enabled: o.is_enabled ?? true,
        readiness_state_id: inventoryFields.readiness_state_id,
      })),
    }))
    if ((inv.products ?? []).length > 1)
      throw new Error('This listing has variations on Etsy. Guma sets one price and quantity, so change variation listings on Etsy itself.')
    await logged(d, productId, 'guma_etsy_update_draft', p.etsy_listing_id, 'update price, quantity, processing profile', () =>
      d.client.request('PUT', `/listings/${p.etsy_listing_id}/inventory`, {
        json: {
          products: products.length ? products : [{ sku: '', property_values: [], offerings: [{ ...inventoryFields, is_enabled: true }] }],
          price_on_property: inv.price_on_property ?? [],
          quantity_on_property: inv.quantity_on_property ?? [],
          sku_on_property: inv.sku_on_property ?? [],
          readiness_state_on_property: inv.readiness_state_on_property ?? [],
        },
      }),
    )
  }
  let uploaded = null
  if (opts.media) {
    // New files go up after the ones already there. Etsy keeps the old
    // images until the person removes them on Etsy; Guma never deletes.
    uploaded = await uploadMedia(d, files, p, shop, p.etsy_listing_id, 'guma_etsy_update_draft')
  }
  await d.data.setProductEtsy(d.shopId, productId, { etsy_last_synced_at: iso(d) })
  return {
    listing_id: p.etsy_listing_id,
    diff: changes,
    sent: { listing: listingChanged, inventory: inventoryChanged, media: !!opts.media },
    uploaded,
    note: changes.length || opts.media ? null : 'Etsy already matches the product; nothing was sent.',
  }
}

/** Read a listing back and bring the product's etsy_state up to date. */
export async function getListing(d: Deps, productId: string) {
  const p = await d.data.loadProductListing(d.shopId, productId)
  if (!p.etsy_listing_id) throw new Error('This product has no Etsy listing yet.')
  let l: any
  try {
    l = await logged(d, productId, 'guma_etsy_get_listing', p.etsy_listing_id, 'read listing', () => readListing(d, p.etsy_listing_id!))
  } catch (e) {
    if (e instanceof EtsyError && e.status === 404) {
      // The number goes too: while the product kept it, a new draft was
      // refused as a duplicate of a listing that no longer exists. The
      // activity log still has it.
      await d.data.setProductEtsy(d.shopId, productId, { etsy_listing_id: null, etsy_state: 'none', etsy_last_synced_at: iso(d) })
      throw new Error(`Etsy has no listing ${p.etsy_listing_id} any more (removed on Etsy?), so this product can have a new draft. Etsy said: ${e.etsyMessage}`)
    }
    throw e
  }
  const state = ['draft', 'active', 'inactive', 'sold_out'].includes(l.state) ? l.state : 'none'
  await d.data.setProductEtsy(d.shopId, productId, {
    etsy_state: state,
    etsy_last_synced_at: iso(d),
    ...(state === 'active' ? { listing_status: 'listed' as const } : {}),
  })
  return {
    listing_id: String(l.listing_id),
    state: l.state,
    url: l.url ?? null,
    title: l.title,
    price: priceOf(l),
    quantity: l.quantity,
    tags: l.tags ?? [],
    images: (l.images ?? []).map((i: any) => ({ id: i.listing_image_id, rank: i.rank, url: i.url_570xN ?? i.url_fullxfull ?? null })),
    videos: (l.videos ?? []).map((v: any) => ({ id: v.video_id, state: v.video_state ?? null, url: v.video_url ?? null })),
  }
}

/* ------------------------------------------------------------------ *
 * Publishing: the app's button, never a tool
 * ------------------------------------------------------------------ */

/** Why the Publish button is not ready, or null when it is. */
export function publishBlocker(p: ProductListing): string | null {
  if (!p.etsy_listing_id) return 'Make the Etsy draft first.'
  if (p.etsy_state === 'active') return 'Already active on Etsy.'
  if (!p.publish_approved_hash) return 'Approve it for publishing first.'
  if (p.publish_approved_hash !== approvalHash(p)) return 'The listing changed since you approved it. Look it over and approve again.'
  if (listingQuantity(p) == null) return 'Nothing to sell: quantity is 0.'
  return null
}

const squash = (v: unknown) => String(unescapeHtml(v) ?? '').replace(/\s+/g, ' ').trim()
const tagSet = (v: unknown) => (Array.isArray(v) ? v.map((t) => squash(t).toLowerCase()).sort().join(', ') : '')

/** What the buyer would see that is not what was approved, in words. */
export function draftDiffers(want: { title: unknown; description: unknown; tags: unknown; price: unknown; quantity: unknown }, etsy: any): string[] {
  const out: string[] = []
  if (squash(want.title) !== squash(etsy.title)) out.push(`title: Etsy has "${squash(etsy.title)}"`)
  if (squash(want.description) !== squash(etsy.description)) out.push('description: Etsy has different words')
  if (tagSet(want.tags) !== tagSet(etsy.tags)) out.push(`tags: Etsy has ${tagSet(etsy.tags) || 'none'}`)
  const price = priceOf(etsy)
  if (price == null || Math.round(price * 100) !== Math.round(Number(want.price) * 100))
    out.push(`price: Etsy has ${price == null ? 'none' : `$${price.toFixed(2)}`}, you approved $${Number(want.price).toFixed(2)}`)
  if (Number(etsy.quantity) !== Number(want.quantity)) out.push(`quantity: Etsy has ${etsy.quantity}, you approved ${want.quantity}`)
  return out
}

/**
 * Set a draft to active. Called ONLY by the Publish button on the product
 * page, after the person approved this exact listing. Etsy requires an image
 * and a shipping profile; it says so if either is missing.
 */
export async function publish(d: Deps, productId: string) {
  const p = await d.data.loadProductListing(d.shopId, productId)
  const blocker = publishBlocker(p)
  if (blocker) throw new Error(blocker)
  await refuseIfInLine(d, productId, 'publish (Guma app)')
  // The approval is of what Guma holds. Changed here and never sent, the
  // draft on Etsy would go live at the old price.
  const built = draftPayload(p, await texts(d), await shippingOf(d, p))
  if (!built.payload) refuse(built.problems)
  const onEtsy = await logged(d, productId, 'publish (Guma app)', p.etsy_listing_id, 'read draft before publishing', () => readListing(d, p.etsy_listing_id!))
  const stale = draftDiffers(built.payload as never, onEtsy)
  if (stale.length) {
    await d.data.logProductEvent(d.shopId, productId, { tool: 'publish (Guma app)', listingId: p.etsy_listing_id, result: 'refused', detail: stale.join(' | ') })
    throw new Error(`Not published: the draft on Etsy is not what you approved.\n- ${stale.join('\n- ')}\nAsk Claude to update the Etsy draft, then publish.`)
  }
  const shop = await etsyShopId(d)
  const l = await logged(d, productId, 'publish (Guma app)', p.etsy_listing_id, 'set state active', () =>
    d.client.request<any>('PATCH', `/shops/${shop}/listings/${p.etsy_listing_id}`, { form: toForm({ state: 'active' }) }),
  )
  await d.data.setProductEtsy(d.shopId, productId, { etsy_state: 'active', listing_status: 'listed', etsy_last_synced_at: iso(d) })
  return { listing_id: p.etsy_listing_id, state: l?.state ?? 'active', url: l?.url ?? null }
}

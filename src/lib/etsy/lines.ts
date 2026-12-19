/**
 * A product line on Etsy: one listing, one product per choice (CG, 19 Dec
 * 2026). The pure parts -- the inventory body, the conflict check, photo
 * links -- are in ../lineListing.ts; this file makes the calls.
 *
 * Never sets a listing's state: an active listing stays active, a draft
 * stays a draft. Never deletes a listing. Removes images only through
 * removeImages, with confirm: true, never the last one.
 */
import type * as Local from '../data.local'
import type { ProductLine } from '../data.types'
import { diff, mediaProblems, toForm, draftPayload, type MediaFacts } from '../listing'
import {
  inventoryBody,
  inventoryConflict,
  inventoryDiff,
  inventorySeen,
  lineAsListing,
  lineListingFields,
  lineProblems,
  quantityWarnings,
  valueIdsFrom,
  variationImages,
  axisProperty,
  ETSY_MAX_IMAGES,
} from '../lineListing'
import { baseName, etsyShopId, iso, mimeOf, refuse, shippingOf, texts, type Data as ListingData, type Deps as ListingDeps, type Files } from './listings'

export type LineData = ListingData &
  Pick<typeof Local, 'loadProductLine' | 'setProductLineEtsy' | 'setLineMediaImageId' | 'clearLineImageId' | 'logLineEvent'>

export interface LineDeps extends Omit<ListingDeps, 'data'> {
  data: LineData
}

const TOOL = 'guma_etsy_line_sync'

async function loggedLine<T>(d: LineDeps, lineId: string, tool: string, listingId: string | null, what: string, run: () => Promise<T>): Promise<T> {
  try {
    const out = await run()
    await d.data.logLineEvent(d.shopId, lineId, { tool, listingId, result: 'ok', detail: what })
    return out
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await d.data.logLineEvent(d.shopId, lineId, { tool, listingId, result: 'error', detail: `${what}: ${msg}` })
    throw e
  }
}

async function facts(line: ProductLine, files: Files) {
  const out = new Map<string, MediaFacts>()
  for (const m of line.media) out.set(m.path, await files.facts(m.path))
  return out
}

/** Etsy returns the description with &#39; and friends; compare it as text. */
export const unescapeHtml = (s: unknown) =>
  typeof s === 'string'
    ? s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    : s

/** The listing as Etsy has it, in the shape a draft payload uses. */
function listingBefore(l: any): Record<string, unknown> {
  return {
    title: unescapeHtml(l.title),
    description: unescapeHtml(l.description),
    tags: l.tags ?? [],
    who_made: l.who_made,
    when_made: l.when_made,
    taxonomy_id: l.taxonomy_id,
    shipping_profile_id: l.shipping_profile_id,
    return_policy_id: l.return_policy_id,
    is_supply: l.is_supply,
    item_weight: l.item_weight ?? null,
    item_weight_unit: l.item_weight_unit ?? null,
    item_length: l.item_length ?? null,
    item_width: l.item_width ?? null,
    item_height: l.item_height ?? null,
    item_dimensions_unit: l.item_dimensions_unit ?? null,
  }
}

/**
 * Which of the line's photos are already on the listing, and which go up.
 * A photo whose saved image id is no longer on the listing goes up again.
 * When none is known yet and the listing holds exactly as many images as the
 * line has photos -- the single listing the line grew from -- they are the
 * same photos in the same order, and are adopted rather than uploaded twice.
 */
function photoPlan(line: ProductLine, listingImages: { listing_image_id: number; rank: number }[]) {
  const photos = line.media.filter((m) => m.kind === 'photo')
  const onEtsy = new Set(listingImages.map((i) => String(i.listing_image_id)))
  const known = photos.filter((p) => p.etsy_image_id && onEtsy.has(p.etsy_image_id))
  const byRank = [...listingImages].sort((a, b) => a.rank - b.rank)
  if (!known.length && photos.length && byRank.length === photos.length)
    return { adopt: photos.map((p, i) => ({ path: p.path, image_id: String(byRank[i]!.listing_image_id) })), upload: [] as { rank: number; path: string }[], kept: [] as { path: string; image_id: string }[] }
  const upload = photos.map((p, i) => ({ rank: i + 1, path: p.path, id: p.etsy_image_id })).filter((p) => !p.id || !onEtsy.has(p.id)).map(({ rank, path }) => ({ rank, path }))
  return { adopt: [] as { path: string; image_id: string }[], upload, kept: known.map((p) => ({ path: p.path, image_id: p.etsy_image_id! })) }
}

/**
 * Push a line to its Etsy listing: words and profiles (PATCH), photos not yet
 * on it, then the whole inventory -- one offering per member -- then the
 * photos linked to options. A line with no listing yet gets a draft first.
 */
export async function syncLine(
  d: LineDeps,
  files: Files,
  lineId: string,
  opts: { dryRun?: boolean; forceInventory?: boolean; videos?: boolean } = {},
) {
  const line = await d.data.loadProductLine(d.shopId, lineId)
  const t = await texts(d as unknown as ListingDeps)
  const shipping = await shippingOf(d as unknown as ListingDeps, line)
  const problems = [...lineProblems(line, t, shipping), ...mediaProblems(line.media, await facts(line, files), t)]
  if (problems.length) {
    await d.data.logLineEvent(d.shopId, lineId, { tool: TOOL, listingId: line.etsy_listing_id, result: 'refused', detail: problems.join(' | ') })
    refuse(problems)
  }
  const payload = draftPayload(lineAsListing(line), t, shipping).payload!
  const fields = lineListingFields(payload)
  const readiness = payload.readiness_state_id
  const shop = opts.dryRun ? ((await d.data.loadEtsyConnection(d.shopId))?.etsy_shop_id ?? '{shop_id}') : await etsyShopId(d as unknown as ListingDeps)

  // No listing yet: a draft first, with the line's lowest price and total
  // stock; the inventory call right after sets each choice.
  let listingId = line.etsy_listing_id
  let created = false
  if (!listingId) {
    if (opts.dryRun) {
      const next = inventoryBody(line, readiness, null)
      await d.data.logLineEvent(d.shopId, lineId, { tool: TOOL, result: 'dry_run', detail: 'new draft listing, nothing sent' })
      return {
        dry_run: true,
        state: 'a new DRAFT listing',
        requests: [
          { method: 'POST', path: `/v3/application/shops/${shop}/listings`, content_type: 'application/x-www-form-urlencoded', body: payload },
          { method: 'POST (each)', path: `/v3/application/shops/${shop}/listings/{new}/images`, files: line.media.filter((m) => m.kind === 'photo').map((m, i) => ({ rank: i + 1, path: m.path })) },
          { method: 'PUT', path: '/v3/application/listings/{new}/inventory', content_type: 'application/json', body: next },
        ],
        inventory: inventoryDiff(null, next),
        variation_images: plannedVariationImages(line),
      }
    }
    const made = await loggedLine(d, lineId, TOOL, null, 'create draft listing for the line', () =>
      d.client.request<{ listing_id: number; state: string }>('POST', `/shops/${shop}/listings`, { form: toForm(payload as never) }),
    )
    listingId = String(made.listing_id)
    created = true
    await d.data.setProductLineEtsy(d.shopId, lineId, { etsy_listing_id: listingId, etsy_state: 'draft', etsy_last_synced_at: iso(d as unknown as ListingDeps) })
  }

  const current = await loggedLine(d, lineId, TOOL, listingId, 'read listing', () =>
    d.client.request<any>('GET', `/listings/${listingId}`, { query: { includes: 'Images,Videos' } }),
  )
  const inv = await loggedLine(d, lineId, TOOL, listingId, 'read inventory', () => d.client.request<any>('GET', `/listings/${listingId}/inventory`))
  const next = inventoryBody(line, readiness, inv)
  const conflict = created ? [] : inventoryConflict(inv, line.etsy_inventory_seen, next)
  const warnings = quantityWarnings(line, inv)
  const listingChanges = diff(listingBefore(current), fields)
  const images: { listing_image_id: number; rank: number }[] = current.images ?? []
  const plan = photoPlan(line, images)
  const othersOnListing = images.filter((i) => ![...plan.kept, ...plan.adopt].some((k) => k.image_id === String(i.listing_image_id)))
  if (othersOnListing.length + plan.kept.length + plan.adopt.length + plan.upload.length > ETSY_MAX_IMAGES)
    problems.push(
      `The listing would hold ${othersOnListing.length + plan.kept.length + plan.adopt.length + plan.upload.length} images; Etsy allows ${ETSY_MAX_IMAGES}. Remove old ones first with guma_etsy_remove_images (ids: ${othersOnListing.map((i) => i.listing_image_id).join(', ')}).`,
    )

  if (opts.dryRun) {
    await d.data.logLineEvent(d.shopId, lineId, { tool: TOOL, listingId, result: 'dry_run', detail: `${listingChanges.length} listing change(s), ${next.products.length} offering(s), nothing sent` })
    return {
      dry_run: true,
      listing_id: listingId,
      state: `${current.state ?? 'unknown'} (unchanged: this tool never publishes or unpublishes)`,
      refused: conflict.length && !opts.forceInventory ? 'yes: the inventory was changed on Etsy (see conflict); pass force_inventory: true to replace it' : problems.length ? problems : null,
      conflict,
      warnings,
      listing: {
        diff: listingChanges,
        request: listingChanges.length ? { method: 'PATCH', path: `/v3/application/shops/${shop}/listings/${listingId}`, content_type: 'application/x-www-form-urlencoded', body: fields } : null,
      },
      photos: {
        adopt_existing: plan.adopt,
        kept: plan.kept,
        upload: plan.upload,
        other_images_on_listing: othersOnListing.map((i) => ({ listing_image_id: i.listing_image_id, rank: i.rank })),
      },
      inventory: {
        ...inventoryDiff(inv, next),
        request: { method: 'PUT', path: `/v3/application/listings/${listingId}/inventory`, content_type: 'application/json', body: next },
      },
      variation_images: plannedVariationImages(line),
    }
  }

  if (conflict.length && !opts.forceInventory) {
    await d.data.logLineEvent(d.shopId, lineId, { tool: TOOL, listingId, result: 'refused', detail: `inventory changed on Etsy: ${conflict.join(' ')}` })
    throw new Error(
      `Not sent: the listing's variations were changed on Etsy since Guma last synced them.\n- ${conflict.join('\n- ')}\nRun the dry run to see what would replace them, then pass force_inventory: true if that is intended.`,
    )
  }
  if (problems.length) refuse(problems)

  if (listingChanges.length)
    await loggedLine(d, lineId, TOOL, listingId, `update listing (${listingChanges.map((c) => c.field).join(', ')})`, () =>
      d.client.request('PATCH', `/shops/${shop}/listings/${listingId}`, { form: toForm(fields) }),
    )

  const imageIdByPath = new Map<string, string>([...plan.kept, ...plan.adopt].map((k) => [k.path, k.image_id]))
  for (const a of plan.adopt) await d.data.setLineMediaImageId(d.shopId, lineId, a.path, a.image_id)
  if (plan.adopt.length) await d.data.logLineEvent(d.shopId, lineId, { tool: TOOL, listingId, result: 'ok', detail: `matched ${plan.adopt.length} photo(s) already on the listing, by order` })
  const uploaded: { rank: number; path: string; listing_image_id: number }[] = []
  for (const u of plan.upload) {
    const form = new FormData()
    form.set('image', new Blob([(await files.read(u.path)) as BlobPart], { type: mimeOf(u.path) }), baseName(u.path))
    form.set('rank', String(u.rank))
    const img = await loggedLine(d, lineId, TOOL, listingId, `upload photo ${u.rank} ${baseName(u.path)}`, () =>
      d.client.request<{ listing_image_id: number }>('POST', `/shops/${shop}/listings/${listingId}/images`, { multipart: form }),
    )
    await d.data.setLineMediaImageId(d.shopId, lineId, u.path, String(img.listing_image_id))
    imageIdByPath.set(u.path, String(img.listing_image_id))
    uploaded.push({ ...u, listing_image_id: img.listing_image_id })
  }
  const videos: { path: string; video_id: number }[] = []
  if (opts.videos || created)
    for (const m of line.media.filter((x) => x.kind === 'video')) {
      const form = new FormData()
      form.set('video', new Blob([(await files.read(m.path)) as BlobPart], { type: mimeOf(m.path) }), baseName(m.path))
      form.set('name', baseName(m.path))
      const v = await loggedLine(d, lineId, TOOL, listingId, `upload video ${baseName(m.path)}`, () =>
        d.client.request<{ video_id: number }>('POST', `/shops/${shop}/listings/${listingId}/videos`, { multipart: form }),
      )
      videos.push({ path: m.path, video_id: v.video_id })
    }

  await loggedLine(d, lineId, TOOL, listingId, `update inventory (${next.products.length} offerings)`, () =>
    d.client.request('PUT', `/listings/${listingId}/inventory`, { json: next }),
  )
  const after = await loggedLine(d, lineId, TOOL, listingId, 'read inventory back', () => d.client.request<any>('GET', `/listings/${listingId}/inventory`))

  let linked: { property_id: number; value_id: number; image_id: number }[] = []
  let notLinked: string[] = []
  if (line.photo_axis && line.members.some((m) => m.photo_path)) {
    const vi = variationImages(line, imageIdByPath, valueIdsFrom(after))
    linked = vi.body
    notLinked = vi.missing
    if (linked.length)
      await loggedLine(d, lineId, TOOL, listingId, `link ${linked.length} photo(s) to ${line.photo_axis === 1 ? line.axis1_name : line.axis2_name} options`, () =>
        d.client.request('POST', `/shops/${shop}/listings/${listingId}/variation-images`, { json: { variation_images: linked } }),
      )
  }
  await d.data.setProductLineEtsy(d.shopId, lineId, {
    etsy_inventory_seen: inventorySeen(after),
    etsy_last_synced_at: iso(d as unknown as ListingDeps),
    ...(current.state === 'active' || current.state === 'draft' || current.state === 'inactive' || current.state === 'sold_out' ? { etsy_state: current.state } : {}),
  })
  return {
    listing_id: listingId,
    created_draft: created,
    state: current.state ?? null,
    listing_changes: listingChanges,
    photos: { adopted: plan.adopt, uploaded },
    videos,
    inventory: inventoryDiff(inv, next),
    variation_images: { linked, not_linked: notLinked },
    forced: !!(conflict.length && opts.forceInventory),
    warnings,
  }
}

function plannedVariationImages(line: ProductLine) {
  if (!line.photo_axis) return null
  const axis = line.photo_axis
  return {
    property_id: axisProperty(line, axis),
    follows: axis === 1 ? line.axis1_name : line.axis2_name,
    links: [...new Map(line.members.filter((m) => m.photo_path).map((m) => [(axis === 1 ? m.axis1_value : m.axis2_value) ?? '', m.photo_path!])).entries()].map(([value, photo]) => ({
      value,
      photo,
    })),
    note: 'Sent after the inventory, once Etsy has given the values their ids. Replaces any photo links already on the listing.',
  }
}

/**
 * Remove images from a listing (CG, 19 Dec 2026: "so old photos can be
 * removed after a re-upload"). Only with confirm: true, never the last
 * image, every removal logged. Etsy keeps a copy: an image removed by
 * mistake can be put back by its id (uploadListingImage listing_image_id).
 */
export async function removeImages(
  d: LineDeps,
  target: { lineId?: string; productId?: string },
  imageIds: string[],
  confirm: boolean,
) {
  const line = target.lineId ? await d.data.loadProductLine(d.shopId, target.lineId) : null
  const product = !line && target.productId ? await d.data.loadProductListing(d.shopId, target.productId) : null
  const listingId = line?.etsy_listing_id ?? product?.etsy_listing_id
  if (!line && !product) throw new Error('Name the line (line_id) or the product (product_id) whose listing the images are on.')
  if (!listingId) throw new Error('That has no Etsy listing.')
  const log = (result: string, detail: string) =>
    line
      ? d.data.logLineEvent(d.shopId, line.id, { tool: 'guma_etsy_remove_images', listingId, result, detail })
      : d.data.logProductEvent(d.shopId, product!.id, { tool: 'guma_etsy_remove_images', listingId, result, detail })
  const ids = [...new Set(imageIds.map((x) => String(x).trim()).filter(Boolean))]
  if (!ids.length) throw new Error('Give the listing_image_ids to remove.')
  const shop = await etsyShopId(d as unknown as ListingDeps)
  const current = await d.client.request<{ results?: { listing_image_id: number; rank: number }[] }>('GET', `/listings/${listingId}/images`)
  const on = (current.results ?? []).map((i) => String(i.listing_image_id))
  const missing = ids.filter((x) => !on.includes(x))
  const problems: string[] = []
  if (missing.length) problems.push(`Not on listing ${listingId}: ${missing.join(', ')}.`)
  if (on.filter((x) => !ids.includes(x)).length < 1) problems.push('That would remove every image; a listing keeps at least one. Upload the new photos first.')
  if (!confirm) problems.push(`Removing ${ids.length} image(s) from listing ${listingId} needs confirm: true.`)
  if (problems.length) {
    await log('refused', problems.join(' | '))
    refuse(problems)
  }
  const removed: string[] = []
  for (const id of ids) {
    try {
      await d.client.request('DELETE', `/shops/${shop}/listings/${listingId}/images/${id}`)
      await log('ok', `removed image ${id}`)
      await d.data.clearLineImageId(d.shopId, id)
      removed.push(id)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      await log('error', `remove image ${id}: ${msg}`)
      return { listing_id: listingId, removed, failed: { id, error: msg } }
    }
  }
  return { listing_id: listingId, removed, note: 'Etsy keeps a copy of each removed image; it can be put back by its id.' }
}

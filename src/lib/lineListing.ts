/**
 * One Etsy listing for a product line (CG, 19 Dec 2026): one line per
 * island, the buyer picks Color and Size, and each choice is a Shelf product with its own
 * stock, price and photo. Pure: no Etsy calls, no database.
 *
 * Etsy's side, as checked against the Open API v3 spec and the listings
 * tutorial (developers.etsy.com, 19 Dec 2026):
 *  - custom variations use property_id 513, 514 (and 516); Guma uses 513
 *    for the first axis and 514 for the second.
 *  - updateListingInventory takes the WHOLE set of products: every
 *    combination of the variations' values, each with offerings
 *    {price, quantity, is_enabled, readiness_state_id}.
 *  - the *_on_property lists name the properties that change price,
 *    quantity, sku; "If an *_on_property field has all properties, then
 *    all other *_on_property fields have to be either empty or have all
 *    properties." Guma varies price, quantity and sku on all of them and
 *    leaves readiness_state_on_property empty (one processing profile).
 *  - variation images can hang on ONE property only, and updateVariationImages
 *    replaces them all.
 *  - a listing holds up to 20 images.
 * Not settled by the docs: whether a NEW custom value may be sent with an
 * empty value_ids list (Guma sends [] for a value Etsy has not seen, and the
 * id Etsy gave it once it has), and whether Etsy accepts quantity 0 on a
 * disabled offering.
 */
import { ETSY_VARIATION_PROPERTIES, type LineMember, type ProductLine } from './data.types'
import { draftPayload, requiredBlocks, type DraftPayload, type ListingFields, type ListingTexts, type ShippingProfileInfo } from './listing'

export const CUSTOM_PROPERTY_IDS = [513, 514, 516] as const
const isCustom = (id: number) => (CUSTOM_PROPERTY_IDS as readonly number[]).includes(id)
/** The Etsy property of variation 1 or 2. */
export const axisProperty = (line: Pick<ProductLine, 'axis1_property_id' | 'axis2_property_id'>, axis: 1 | 2) =>
  axis === 1 ? line.axis1_property_id : line.axis2_property_id
export const ETSY_MAX_IMAGES = 20

/* ------------------------------------------------------------------ *
 * The listing's words, profiles and photos
 * ------------------------------------------------------------------ */

/** The line as the single-listing checks see it: blocks from every member. */
export function lineAsListing(line: ProductLine): ListingFields {
  const priced = line.members.map((m) => m.price).filter((p): p is number => p != null && p > 0)
  const max = (k: 'weight_packed_g' | 'package_l_mm' | 'package_w_mm' | 'package_h_mm') => {
    const v = line.members.map((m) => m[k]).filter((x): x is number => x != null && x > 0)
    return v.length === line.members.length && v.length ? Math.max(...v) : null
  }
  return {
    id: line.id,
    name: line.name,
    listing_title: line.listing_title,
    description_md: line.description_md,
    tags: line.tags,
    price: priced.length ? Math.min(...priced) : null,
    made_to_order: false,
    listing_quantity: null,
    units_left: line.members.reduce((a, m) => a + m.units_left, 0),
    processing_days: null,
    has_magnets: line.members.some((m) => m.has_magnets),
    uses_copernicus: line.members.some((m) => m.uses_copernicus),
    when_made: line.when_made,
    etsy_taxonomy_id: line.etsy_taxonomy_id,
    etsy_shipping_profile_id: line.etsy_shipping_profile_id,
    etsy_readiness_state_id: line.etsy_readiness_state_id,
    etsy_return_policy_id: line.etsy_return_policy_id,
    etsy_listing_id: line.etsy_listing_id,
    // One parcel for the listing: the largest any member needs.
    weight_packed_g: max('weight_packed_g'),
    package_l_mm: max('package_l_mm'),
    package_w_mm: max('package_w_mm'),
    package_h_mm: max('package_h_mm'),
    media: line.media,
  }
}

/** Required blocks: the union of the members' (magnets on any, Copernicus on any). */
export function lineRequiredBlocks(line: ProductLine, t: ListingTexts) {
  return requiredBlocks(lineAsListing(line), t)
}

/** What stops the line going to Etsy, short of the files themselves. */
export function lineProblems(line: ProductLine, t: ListingTexts, shipping?: ShippingProfileInfo | null): string[] {
  const out: string[] = []
  const built = draftPayload(lineAsListing(line), t, shipping)
  // The listing price and quantity are per member here, so the single-price
  // and Shelf-stock messages are replaced by the member checks below.
  out.push(...built.problems.filter((p) => !/^No price yet|^Nothing on the Shelf/.test(p)))
  if (!line.members.length) out.push('The line has no members yet: add Shelf products with guma_line_add_member.')
  for (const m of line.members) {
    if (!(m.price != null && m.price > 0))
      out.push(`${label(line, m)} (${m.product_name}) has no price: the person sets it on the product page in Guma, then guma_line_price checks it.`)
    if (line.axis2_name && !m.axis2_value) out.push(`${label(line, m)} needs a ${line.axis2_name}.`)
    if (!line.axis2_name && m.axis2_value) out.push(`${label(line, m)} has a second value but the line has only ${line.axis1_name}.`)
    if (/[()]/.test(`${m.axis1_value}${m.axis2_value ?? ''}`)) out.push(`${label(line, m)}: Etsy does not allow ( or ) in variation values.`)
  }
  if (line.axis2_name && line.axis1_property_id === line.axis2_property_id) out.push('The two variations use the same Etsy property; give the second its own (e.g. 514).')
  if (line.members.length && line.members.every((m) => m.units_left <= 0)) out.push('Every member is at 0 stock, so the listing would sell out. Record stock on the Shelf first.')
  out.push(...photoLinkProblems(line))
  // The photo count against the shop's limit is checked with the files
  // (mediaProblems); this is Etsy's own ceiling, whatever the setting says.
  const photos = line.media.filter((m) => m.kind === 'photo').length
  if (photos > ETSY_MAX_IMAGES) out.push(`The line has ${photos} photos; an Etsy listing holds ${ETSY_MAX_IMAGES}.`)
  return out
}

const label = (line: ProductLine, m: Pick<LineMember, 'axis1_value' | 'axis2_value'>) =>
  line.axis2_name ? `${m.axis1_value} / ${m.axis2_value ?? '?'}` : m.axis1_value

/* ------------------------------------------------------------------ *
 * Photos linked to options
 * ------------------------------------------------------------------ */

/** Etsy shows a photo per option of ONE variation; members must agree on it. */
export function photoLinkProblems(line: ProductLine): string[] {
  const linked = line.members.filter((m) => m.photo_path)
  if (!linked.length) return []
  const out: string[] = []
  const photos = new Set(line.media.filter((m) => m.kind === 'photo').map((m) => m.path))
  for (const m of linked) if (!photos.has(m.photo_path!)) out.push(`${label(line, m)} links a photo that is not one of the line's photos: ${m.photo_path}`)
  if (!line.photo_axis) {
    out.push(`Members link photos, but the line does not say which variation the photos follow. Set photo_axis to 1 (${line.axis1_name}) or 2 (${line.axis2_name ?? 'none'}).`)
    return out
  }
  if (line.photo_axis === 2 && !line.axis2_name) out.push('photo_axis is 2 but the line has only one variation.')
  const byValue = new Map<string, Set<string>>()
  for (const m of linked) {
    const v = (line.photo_axis === 1 ? m.axis1_value : m.axis2_value) ?? ''
    byValue.set(v, new Set([...(byValue.get(v) ?? []), m.photo_path!]))
  }
  for (const [v, paths] of byValue)
    if (paths.size > 1) out.push(`Etsy shows one photo per ${axisName(line, line.photo_axis)} option, but members with "${v}" link ${paths.size} different photos.`)
  return out
}

const axisName = (line: ProductLine, axis: 1 | 2) => (axis === 1 ? line.axis1_name : (line.axis2_name ?? 'second variation'))

/** The variation photos, once Etsy has given the images and values their ids. */
export function variationImages(
  line: ProductLine,
  imageIdByPath: Map<string, string>,
  valueIdOf: (propertyId: number, value: string) => number | null,
): { body: { property_id: number; value_id: number; image_id: number }[]; missing: string[] } {
  const body: { property_id: number; value_id: number; image_id: number }[] = []
  const missing: string[] = []
  if (!line.photo_axis) return { body, missing }
  const propertyId = axisProperty(line, line.photo_axis)
  const seen = new Set<string>()
  for (const m of line.members) {
    if (!m.photo_path) continue
    const value = (line.photo_axis === 1 ? m.axis1_value : m.axis2_value) ?? ''
    if (seen.has(value)) continue
    seen.add(value)
    const image = imageIdByPath.get(m.photo_path)
    const valueId = valueIdOf(propertyId, value)
    if (!image || !valueId) {
      missing.push(`${value}: ${!image ? 'photo not on Etsy yet' : 'Etsy has not given this value an id yet'}`)
      continue
    }
    body.push({ property_id: propertyId, value_id: valueId, image_id: Number(image) })
  }
  return { body, missing }
}

/* ------------------------------------------------------------------ *
 * The inventory
 * ------------------------------------------------------------------ */

export interface EtsyPropertyValue {
  property_id: number
  property_name?: string
  scale_id?: number | null
  value_ids: number[]
  values: string[]
}
export interface EtsyOffering {
  price: number
  quantity: number
  is_enabled: boolean
  readiness_state_id: number | null
}
export interface EtsyInventoryProduct {
  sku: string
  property_values: EtsyPropertyValue[]
  offerings: EtsyOffering[]
}
export interface EtsyInventoryBody {
  products: EtsyInventoryProduct[]
  price_on_property: number[]
  quantity_on_property: number[]
  sku_on_property: number[]
  readiness_state_on_property: number[]
}

/** Etsy's money object or a number, as a number. */
export function moneyOf(p: unknown): number | null {
  if (p == null) return null
  if (typeof p === 'number') return p
  const m = p as { amount?: number; divisor?: number }
  return m.amount != null && m.divisor ? m.amount / m.divisor : null
}

/** The value ids Etsy already knows, by property and value name. */
export function valueIdsFrom(current: any): (propertyId: number, value: string) => number | null {
  const map = new Map<string, number>()
  for (const p of current?.products ?? [])
    for (const v of p.property_values ?? [])
      (v.values ?? []).forEach((name: string, i: number) => {
        const id = v.value_ids?.[i]
        if (id) map.set(`${v.property_id}|${String(name).trim().toLowerCase()}`, Number(id))
      })
  return (propertyId, value) => map.get(`${propertyId}|${value.trim().toLowerCase()}`) ?? null
}

/**
 * The updateListingInventory body: every combination of the line's values,
 * one product each. A combination no member stands for goes in disabled at
 * 0 (Etsy wants the whole grid); a member at 0 stock is disabled, never left
 * out, so its sku and value survive.
 */
export function inventoryBody(line: ProductLine, readinessStateId: number | null, current?: any): EtsyInventoryBody {
  const ids = valueIdsFrom(current)
  const axes = [
    { id: line.axis1_property_id, name: line.axis1_name, values: unique(line.members.map((m) => m.axis1_value)) },
    ...(line.axis2_name ? [{ id: line.axis2_property_id, name: line.axis2_name, values: unique(line.members.map((m) => m.axis2_value ?? '')) }] : []),
  ]
  const find = (v1: string, v2: string | null) =>
    line.members.find((m) => same(m.axis1_value, v1) && (v2 === null || same(m.axis2_value ?? '', v2)))
  const fillerPrice = (v1: string) => {
    const sameFirst = line.members.filter((m) => same(m.axis1_value, v1) && m.price != null).map((m) => m.price!)
    const all = line.members.filter((m) => m.price != null).map((m) => m.price!)
    return Math.min(...(sameFirst.length ? sameFirst : all.length ? all : [0]))
  }
  const products: EtsyInventoryProduct[] = []
  const combos: [string, string | null][] = axes.length === 2 ? axes[0]!.values.flatMap((a) => axes[1]!.values.map((b): [string, string] => [a, b])) : axes[0]!.values.map((a): [string, null] => [a, null])
  for (const [v1, v2] of combos) {
    const m = find(v1, v2)
    const pv = (axis: (typeof axes)[number], value: string): EtsyPropertyValue => {
      const id = ids(axis.id, value)
      // Etsy wants property_name on every value (a 400 without it, 19 Dec
      // 2026): its own name for its own properties, Guma's for a custom one.
      const name = isCustom(axis.id) ? axis.name : (ETSY_VARIATION_PROPERTIES.get(axis.id) ?? axis.name)
      return { property_id: axis.id, property_name: name, value_ids: id ? [id] : [], values: [value] }
    }
    products.push({
      sku: m?.sku ?? '',
      property_values: [pv(axes[0]!, v1), ...(v2 !== null ? [pv(axes[1]!, v2)] : [])],
      offerings: [
        m
          ? { price: m.price ?? 0, quantity: m.units_left, is_enabled: m.units_left > 0, readiness_state_id: readinessStateId }
          : { price: fillerPrice(v1), quantity: 0, is_enabled: false, readiness_state_id: readinessStateId },
      ],
    })
  }
  const all = axes.map((a) => a.id)
  return { products, price_on_property: all, quantity_on_property: all, sku_on_property: all, readiness_state_on_property: [] }
}

const unique = (xs: string[]) => xs.filter((x, i) => xs.findIndex((y) => same(x, y)) === i)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** One product of an inventory, the way two inventories are compared. */
export interface InventoryRow {
  sku: string
  choice: string
  price: number | null
  quantity: number | null
  enabled: boolean
}

/** An inventory (Etsy's reply or Guma's body) as comparable rows. */
export function inventoryRows(inv: any): InventoryRow[] {
  return (inv?.products ?? [])
    .map((p: any) => {
      const o = p.offerings?.[0] ?? {}
      // The values alone: Etsy calls property 200 "Primary color" where Guma
      // may say "Color", and a choice is the same choice either way.
      const choice = (p.property_values ?? []).map((v: any) => (v.values ?? []).join('/')).join(' / ')
      return { sku: String(p.sku ?? ''), choice, price: moneyOf(o.price), quantity: o.quantity == null ? null : Number(o.quantity), enabled: o.is_enabled !== false }
    })
    .sort((a: InventoryRow, b: InventoryRow) => a.choice.localeCompare(b.choice) || a.sku.localeCompare(b.sku))
}

/** What to remember of an inventory: its shape and prices, not the counts sales change. */
export function inventorySeen(inv: any): { sku: string; choice: string; price: number | null }[] {
  return inventoryRows(inv).map(({ sku, choice, price }) => ({ sku, choice, price }))
}

/**
 * Was the listing's inventory changed on Etsy since Guma last saw it?
 * Quantities are left out: sales move them. With nothing remembered, a
 * plain listing (no variations) is Guma's own single listing and may be
 * turned into a line; variations Guma never saw are someone else's work.
 */
export function inventoryConflict(current: any, seen: unknown, next?: EtsyInventoryBody): string[] {
  const now = inventorySeen(current)
  if (!seen) {
    const hasVariations = (current?.products ?? []).length > 1 || (current?.products ?? []).some((p: any) => (p.property_values ?? []).length)
    // Variations made by hand on Etsy that are the line's own choices, on the
    // same Etsy properties, are adopted: the sync adds skus and stock to them.
    if (hasVariations && next && sameChoices(current, next)) return []
    return hasVariations ? [`The listing already has variations on Etsy that Guma did not make: ${now.map((r) => r.choice || r.sku || '(no variation)').join('; ')}.`] : []
  }
  const before = (Array.isArray(seen) ? seen : []) as { sku: string; choice: string; price: number | null }[]
  const key = (r: { sku: string; choice: string }) => `${r.choice}#${r.sku}`
  const out: string[] = []
  const was = new Map(before.map((r) => [key(r), r]))
  const is = new Map(now.map((r) => [key(r), r]))
  for (const [k, r] of is) {
    const b = was.get(k)
    if (!b) out.push(`Added on Etsy: ${r.choice || '(no variation)'}${r.sku ? ` (${r.sku})` : ''}.`)
    else if (b.price !== r.price) out.push(`Price changed on Etsy for ${r.choice}: ${b.price} → ${r.price}.`)
  }
  for (const [k, r] of was) if (!is.has(k)) out.push(`Removed on Etsy: ${r.choice || '(no variation)'}${r.sku ? ` (${r.sku})` : ''}.`)
  return out
}

/** The same properties and the same values, ignoring order, case, prices and counts. */
export function sameChoices(a: any, b: any): boolean {
  const key = (inv: any) =>
    (inv?.products ?? [])
      .map((p: any) =>
        (p.property_values ?? [])
          .map((v: any) => `${v.property_id}:${(v.values ?? []).join('/').trim().toLowerCase()}`)
          .sort()
          .join('|'),
      )
      .sort()
      .join('#')
  return key(a) === key(b)
}

/** Before and after, row by row, for the dry run. */
export function inventoryDiff(current: any, next: EtsyInventoryBody) {
  const before = inventoryRows(current)
  const after = inventoryRows(next)
  // Matched by sku, else by the choice itself (a hand-made variation has no sku yet).
  const match = (a: InventoryRow) => before.find((b) => (a.sku && b.sku === a.sku) || b.choice.toLowerCase() === a.choice.toLowerCase()) ?? null
  const rows = after.map((r) => ({ after: r, before: match(r) }))
  const gone = before.filter((b) => !rows.some((r) => r.before === b))
  return { rows, replaced: gone }
}

/**
 * Members whose Etsy quantity is below the Shelf's: most likely an Etsy sale
 * not yet recorded in Guma. Syncing would put that unit back on sale.
 */
export function quantityWarnings(line: ProductLine, current: any): string[] {
  const rows = inventoryRows(current)
  const out: string[] = []
  for (const m of line.members) {
    const choice = [m.axis1_value, ...(line.axis2_name ? [m.axis2_value ?? ''] : [])].join(' / ').toLowerCase()
    const q = (rows.find((r) => r.sku && r.sku === m.sku) ?? rows.find((r) => r.choice.toLowerCase() === choice))?.quantity
    if (q != null && q < m.units_left)
      out.push(`${label(line, m)} (${m.sku}): Etsy shows ${q}, the Shelf ${m.units_left}. If that is an Etsy sale not yet recorded in Guma, record it first, or this sync puts the unit back on sale.`)
  }
  return out
}

/** The PATCH fields of a line's listing (no price or quantity: those are the inventory's). */
export function lineListingFields(p: DraftPayload): Record<string, unknown> {
  const { quantity: _q, price: _p, readiness_state_id: _r, type: _t, ...rest } = p
  void _q
  void _p
  void _r
  void _t
  return rest
}

/**
 * A stable sku from the island and the two values: MAUI-GRE-465K. A colour
 * gives the first three letters of its last word (Forest green → GRE); a
 * size gives its first figure, after any "1:" (1:465k → 465K).
 */
export function suggestSku(prefix: string, v1: string, v2?: string | null): string {
  const part = (s: string) => {
    const plain = s.normalize('NFKD').replace(/[^A-Za-z0-9:. ]/g, ' ').trim().toUpperCase()
    const figure = plain.split(/\s+/).find((w) => /\d/.test(w))
    if (figure) return figure.split(':').pop()!.replace(/[^A-Z0-9]/g, '').slice(0, 6)
    return (plain.split(/\s+/).pop() ?? '').replace(/[^A-Z0-9]/g, '').slice(0, 3)
  }
  return [prefix.trim().toUpperCase(), part(v1), v2 ? part(v2) : ''].filter(Boolean).join('-')
}

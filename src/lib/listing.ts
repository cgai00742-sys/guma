/**
 * What an Etsy listing must be before Guma sends it anywhere.
 *
 * Pure, like pricing.ts and selling.ts: a product, its media facts and the
 * shop's listing texts in; a verdict, a payload or a diff out. No network,
 * no database, no clock. That is what lets the MCP tools, the app's product
 * page and the tests all read one answer.
 *
 * THE RULES COME FROM TWO PLACES, and the comments say which.
 *
 *   Etsy's API (developer.etsy.com, OpenAPI 3.0.0, read 16 Dec 2026):
 *   the characters a title and a tag may hold, %, :, & and + at most once
 *   each in a title, up to 20 images and 2 videos a listing, and the
 *   who_made / when_made values.
 *
 *   Etsy's seller rules, which the API docs do not state: a title of up to
 *   140 characters, up to 13 tags of up to 20 characters. These are enforced
 *   because Chach asked for them and Etsy's listing form enforces them.
 *
 *   The shop's own rules (CG, 17 Dec 2026): every description carries the
 *   data credits, the AI disclosure and "not for navigation", plus the
 *   Copernicus notice and the magnet warning where they apply. The words are
 *   settings (listing_texts), not code; DEFAULT_TEXTS below is only what a
 *   shop that never opened Settings gets.
 */

export const TITLE_MAX = 140
export const TAGS_MAX = 13
export const TAG_MAX_CHARS = 20

/** Etsy's regex for characters NOT allowed in a title (OpenAPI, createDraftListing.title). */
const TITLE_BAD = /[^\p{L}\p{Nd}\p{P}\p{Sm}\p{Zs}™©®]/gu
/** ...and in a tag (createDraftListing.tags). */
const TAG_BAD = /[^\p{L}\p{Nd}\p{Zs}\-'™©®]/gu

export const WHO_MADE = ['i_did', 'someone_else', 'collective'] as const
export const WHEN_MADE = [
  'made_to_order', '2020_2026', '2010_2019', '2007_2009', 'before_2007', '2000_2006', '1990s', '1980s',
  '1970s', '1960s', '1950s', '1940s', '1930s', '1920s', '1910s', '1900s', '1800s', '1700s', 'before_1700',
] as const

/* ------------------------------------------------------------------ *
 * Listing texts (settings)
 * ------------------------------------------------------------------ */

export interface ListingTexts {
  credits_all: string
  pacioos_ack: string
  copernicus_attribution: string
  copernicus_notice: string
  ai_disclosure: string
  magnet_warning: string
  not_navigation: string
  photo_min_long_px: number
  photo_max_count: number
  video_min_seconds: number
  video_max_seconds: number
  video_max_mb: number
  video_max_count: number
  default_shipping_cost: number
  etsy_channel_id: string | null
}

/**
 * What a shop gets before it edits anything. The PacIOOS and Copernicus
 * wording is deliberately EMPTY: those are legal acknowledgements with
 * exact required wording (and, for PacIOOS, a grant number that changes),
 * and a plausible-looking guess on a public listing is worse than a refusal
 * that says "fill this in under Settings".
 */
export const DEFAULT_TEXTS: ListingTexts = {
  credits_all:
    'Data credits: bathymetry and elevation from NOAA, USGS and the University of Hawaiʻi Hawaiʻi Mapping Research Group (HMRG).',
  pacioos_ack: '',
  copernicus_attribution: '',
  copernicus_notice: '',
  ai_disclosure:
    'Designed by Oceania Creations from public survey data using AI-assisted modeling tools, then 3D printed and finished by hand on Maui.',
  magnet_warning:
    'Warning: contains small, strong magnets. Keep away from children and pets; swallowed magnets can cause serious injury. Keep away from pacemakers and other medical devices.',
  not_navigation: 'For display and education only; not for navigation.',
  // Seller-help figures, not API ones: see the header.
  photo_min_long_px: 2000,
  photo_max_count: 20,
  video_min_seconds: 5,
  video_max_seconds: 15,
  video_max_mb: 100,
  video_max_count: 2,
  default_shipping_cost: 10,
  etsy_channel_id: null,
}

/** A stored row holds only what the shop changed; null reads the default. */
export function mergeTexts(row: Partial<Record<keyof ListingTexts, unknown>> | null | undefined): ListingTexts {
  const out = { ...DEFAULT_TEXTS }
  if (!row) return out
  for (const k of Object.keys(DEFAULT_TEXTS) as (keyof ListingTexts)[]) {
    const v = row[k]
    if (v === null || v === undefined) continue
    const d = DEFAULT_TEXTS[k]
    ;(out as Record<string, unknown>)[k] = typeof d === 'number' ? Number(v) : String(v)
  }
  return out
}

/* ------------------------------------------------------------------ *
 * The listing a product describes
 * ------------------------------------------------------------------ */

export interface ListingMedia {
  id?: string
  kind: 'photo' | 'video' | 'handout'
  path: string
  sort?: number
}

/** The listing fields of a Shelf product. Mirrors products (0053). */
export interface ListingFields {
  id: string
  name: string
  listing_title: string | null
  description_md: string | null
  tags: string[]
  price: number | null
  made_to_order: boolean
  listing_quantity: number | null
  /** Shelf stock: units free to sell. Null when it was not read. */
  units_left: number | null
  processing_days: number | null
  has_magnets: boolean
  uses_copernicus: boolean
  when_made: string | null
  etsy_taxonomy_id: string | null
  etsy_shipping_profile_id: string | null
  etsy_readiness_state_id: string | null
  etsy_return_policy_id: string | null
  etsy_listing_id: string | null
  /** The parcel, for calculated shipping. Optional so older callers and
   *  tests that never ship by weight need not carry them. */
  weight_packed_g?: number | null
  package_l_mm?: number | null
  package_w_mm?: number | null
  package_h_mm?: number | null
  media: ListingMedia[]
}

export interface Block {
  key: keyof ListingTexts
  label: string
  text: string
}

/** The text blocks this product's description must carry. */
export function requiredBlocks(p: Pick<ListingFields, 'has_magnets' | 'uses_copernicus'>, t: ListingTexts): Block[] {
  const out: Block[] = [
    { key: 'credits_all', label: 'Data credits (NOAA / USGS / UH HMRG)', text: t.credits_all },
    { key: 'pacioos_ack', label: 'PacIOOS acknowledgement', text: t.pacioos_ack },
  ]
  if (p.uses_copernicus) {
    out.push({ key: 'copernicus_attribution', label: 'Copernicus attribution', text: t.copernicus_attribution })
    out.push({ key: 'copernicus_notice', label: 'Copernicus no-liability notice', text: t.copernicus_notice })
  }
  out.push({ key: 'ai_disclosure', label: 'AI disclosure', text: t.ai_disclosure })
  if (p.has_magnets) out.push({ key: 'magnet_warning', label: 'Magnet safety warning', text: t.magnet_warning })
  out.push({ key: 'not_navigation', label: '"Not for navigation"', text: t.not_navigation })
  return out
}

/** Whitespace and Markdown emphasis do not change what a block says. */
function norm(s: string): string {
  return s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Every problem with the blocks, in words a person can act on. A block whose
 * settings text is empty is a problem too: it cannot be checked, and a
 * listing that should carry it must not go out without it.
 */
export function blockProblems(description: string | null, blocks: Block[]): string[] {
  const body = norm(description ?? '')
  const out: string[] = []
  for (const b of blocks) {
    if (!b.text.trim()) out.push(`${b.label}: no wording is set. Fill it in under Settings → Etsy listing texts.`)
    else if (!body.includes(norm(b.text))) out.push(`${b.label}: the description must contain this text exactly: "${b.text}"`)
  }
  return out
}

/** Append whichever required blocks a description is missing. For the
 *  product page's "Add required texts" button; never applied silently. */
export function withBlocks(description: string | null, blocks: Block[]): string {
  let body = (description ?? '').trimEnd()
  for (const b of blocks) {
    if (!b.text.trim() || norm(body).includes(norm(b.text))) continue
    body += (body ? '\n\n' : '') + b.text
  }
  return body
}

export function titleProblems(title: string | null): string[] {
  const t = (title ?? '').trim()
  if (!t) return ['The listing needs a title.']
  const out: string[] = []
  if ([...t].length > TITLE_MAX) out.push(`Title is ${[...t].length} characters; Etsy allows ${TITLE_MAX}.`)
  const bad = [...new Set(t.match(TITLE_BAD) ?? [])]
  if (bad.length) out.push(`Title has characters Etsy refuses: ${bad.map((c) => JSON.stringify(c)).join(' ')}.`)
  for (const c of ['%', ':', '&', '+']) {
    const n = t.split(c).length - 1
    if (n > 1) out.push(`Title uses "${c}" ${n} times; Etsy allows it once.`)
  }
  return out
}

export function tagProblems(tags: string[]): string[] {
  const out: string[] = []
  if (tags.length > TAGS_MAX) out.push(`${tags.length} tags; Etsy allows ${TAGS_MAX}.`)
  const seen = new Set<string>()
  for (const raw of tags) {
    const tag = raw.trim()
    if (!tag) { out.push('A tag is empty.'); continue }
    if ([...tag].length > TAG_MAX_CHARS) out.push(`Tag "${tag}" is ${[...tag].length} characters; Etsy allows ${TAG_MAX_CHARS}.`)
    const bad = [...new Set(tag.match(TAG_BAD) ?? [])]
    if (bad.length) out.push(`Tag "${tag}" has characters Etsy refuses in tags: ${bad.map((c) => JSON.stringify(c)).join(' ')} (only letters, numbers, spaces, - and ').`)
    if (seen.has(tag.toLowerCase())) out.push(`Tag "${tag}" is there twice.`)
    seen.add(tag.toLowerCase())
  }
  return out
}

/** Tags as typed: a JSON array, or a comma-separated line. */
export function parseTags(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  if (typeof v !== 'string' || !v.trim()) return []
  const s = v.trim()
  if (s.startsWith('[')) {
    try {
      return parseTags(JSON.parse(s))
    } catch {
      /* fall through: a line that happens to start with [ */
    }
  }
  return s.split(',').map((x) => x.trim()).filter(Boolean)
}

/* ------------------------------------------------------------------ *
 * Media
 * ------------------------------------------------------------------ */

/** What Guma could find out about a file without changing it. */
export interface MediaFacts {
  path: string
  exists: boolean
  bytes: number
  /** Lower-case, no dot. */
  ext: string
  width?: number | null
  height?: number | null
  durationSeconds?: number | null
}

export const PHOTO_EXTS = ['jpg', 'jpeg', 'png']
export const VIDEO_EXTS = ['mp4', 'mov']

export function photoProblems(f: MediaFacts, t: ListingTexts): string[] {
  if (!f.exists) return [`Photo not found: ${f.path}`]
  if (!PHOTO_EXTS.includes(f.ext)) return [`Photo ${f.path}: only JPG or PNG.`]
  if (!f.width || !f.height) return [`Photo ${f.path}: could not read its size; is it a real ${f.ext.toUpperCase()}?`]
  const long = Math.max(f.width, f.height)
  if (long < t.photo_min_long_px)
    return [`Photo ${f.path} is ${f.width}×${f.height}; its long side should be at least ${t.photo_min_long_px} px.`]
  return []
}

export function videoProblems(f: MediaFacts, t: ListingTexts): string[] {
  if (!f.exists) return [`Video not found: ${f.path}`]
  if (!VIDEO_EXTS.includes(f.ext)) return [`Video ${f.path}: only MP4 or MOV.`]
  const out: string[] = []
  const mb = f.bytes / (1024 * 1024)
  if (mb > t.video_max_mb) out.push(`Video ${f.path} is ${mb.toFixed(1)} MB; the limit is ${t.video_max_mb} MB.`)
  const s = f.durationSeconds
  if (s == null) out.push(`Video ${f.path}: could not read its length.`)
  else if (s < t.video_min_seconds || s > t.video_max_seconds)
    out.push(`Video ${f.path} is ${s.toFixed(1)} s; it must be ${t.video_min_seconds}–${t.video_max_seconds} s. Trim it with ffmpeg first; Guma does not transcode.`)
  return out
}

/** Every reason the media cannot go to Etsy, given the facts of each file. */
export function mediaProblems(media: ListingMedia[], facts: Map<string, MediaFacts>, t: ListingTexts): string[] {
  const photos = media.filter((m) => m.kind === 'photo')
  const videos = media.filter((m) => m.kind === 'video')
  const out: string[] = []
  if (!photos.length) out.push('At least one photo is needed; the first is the hero image.')
  if (photos.length > t.photo_max_count) out.push(`${photos.length} photos; Etsy allows ${t.photo_max_count}.`)
  if (videos.length > t.video_max_count) out.push(`${videos.length} videos; Etsy allows ${t.video_max_count}.`)
  for (const m of photos) out.push(...photoProblems(facts.get(m.path) ?? missing(m.path), t))
  for (const m of videos) out.push(...videoProblems(facts.get(m.path) ?? missing(m.path), t))
  for (const m of media.filter((x) => x.kind === 'handout')) {
    const f = facts.get(m.path)
    if (!f?.exists) out.push(`Handout not found: ${m.path}`)
  }
  return out
}

function missing(path: string): MediaFacts {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  return { path, exists: false, bytes: 0, ext }
}

/* ------------------------------------------------------------------ *
 * The payload
 * ------------------------------------------------------------------ */

export interface DraftPayload {
  quantity: number
  title: string
  description: string
  price: number
  who_made: 'i_did'
  when_made: string
  taxonomy_id: number
  shipping_profile_id: number
  readiness_state_id: number
  return_policy_id: number
  type: 'physical'
  is_supply: false
  tags: string[]
  /** Only with a calculated-shipping profile: the parcel, in the units Guma
   *  keeps (createDraftListing accepts g and mm as they are). */
  item_weight?: number
  item_weight_unit?: 'g'
  item_length?: number
  item_width?: number
  item_height?: number
  item_dimensions_unit?: 'mm'
}

/** The parcel fields of a payload, in the order Etsy lists them. */
export const PARCEL_FIELDS = ['item_weight', 'item_weight_unit', 'item_length', 'item_width', 'item_height', 'item_dimensions_unit'] as const

/** What Guma knows about the product's shipping profile: its kind from
 *  Etsy's profile_type, or null when the saved profile list does not say
 *  (not found, or saved before Guma read profile_type). */
export interface ShippingProfileInfo {
  id: string
  kind: 'manual' | 'calculated' | null
}

/** The shipping profile a product points at, looked up in the saved list. */
export function shippingProfileInfo(
  profileId: string | null,
  profiles: { id: string; kind?: 'manual' | 'calculated' }[] | null | undefined,
): ShippingProfileInfo | null {
  if (!profileId) return null
  const found = (profiles ?? []).find((x) => x.id === profileId.trim())
  return { id: profileId.trim(), kind: found?.kind ?? null }
}

/**
 * The parcel a calculated-shipping listing needs, or what is missing.
 * Etsy prices the label from it, so a draft without it would show buyers no
 * shipping price -- refused before anything is sent.
 */
export function parcelProblems(p: Pick<ListingFields, 'weight_packed_g' | 'package_l_mm' | 'package_w_mm' | 'package_h_mm'>): string[] {
  const missing: string[] = []
  const pos = (v: number | null | undefined) => v != null && Number.isFinite(v) && v > 0
  if (!pos(p.weight_packed_g)) missing.push('weight_packed_g (the packed weight, grams)')
  if (!pos(p.package_l_mm)) missing.push('package length (package_mm[0])')
  if (!pos(p.package_w_mm)) missing.push('package width (package_mm[1])')
  if (!pos(p.package_h_mm)) missing.push('package height (package_mm[2])')
  return missing.length
    ? [`The shipping profile uses calculated shipping, so Etsy needs the parcel's weight and size. Missing: ${missing.join(', ')}. Set them with guma_product_upsert (weight_packed_g, package_mm) or on the product page in Guma.`]
    : []
}

/** How many Etsy should show: Shelf stock, or the typed quantity for
 *  made-to-order work, which has no stock. */
export function listingQuantity(p: Pick<ListingFields, 'made_to_order' | 'listing_quantity' | 'units_left'>): number | null {
  if (p.made_to_order) return p.listing_quantity && p.listing_quantity > 0 ? Math.floor(p.listing_quantity) : null
  return p.units_left && p.units_left > 0 ? Math.floor(p.units_left) : null
}

const toId = (v: string | null) => (v && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null)

/**
 * The createDraftListing body, or every reason there is not one yet.
 * Media is checked separately (mediaProblems) because it needs the files.
 */
export function draftPayload(
  p: ListingFields,
  t: ListingTexts,
  /** The product's shipping profile as Guma last saw it. Leave out only
   *  where shipping is not being checked (older tests); a null kind is a
   *  problem, because Guma cannot tell whether the parcel is needed. */
  shippingProfile?: ShippingProfileInfo | null,
): { payload: DraftPayload; problems: [] } | { payload: null; problems: string[] } {
  const problems: string[] = []
  const title = (p.listing_title ?? '').trim()
  problems.push(...titleProblems(title))
  problems.push(...tagProblems(p.tags))
  if (!(p.description_md ?? '').trim()) problems.push('The listing needs a description.')
  problems.push(...blockProblems(p.description_md, requiredBlocks(p, t)))
  if (!(p.price != null && p.price > 0)) problems.push('No price yet: the person sets it on the product page in Guma (Shelf → product → Etsy listing).')
  const quantity = listingQuantity(p)
  if (quantity == null)
    problems.push(
      p.made_to_order
        ? 'Made to order needs a quantity to offer (listing_quantity).'
        : 'Nothing on the Shelf to sell: record a batch first, or mark it made to order.',
    )
  const whenMade = p.when_made ?? (p.made_to_order ? 'made_to_order' : '2020_2026')
  if (!(WHEN_MADE as readonly string[]).includes(whenMade)) problems.push(`when_made "${whenMade}" is not one Etsy accepts.`)
  const taxonomy = toId(p.etsy_taxonomy_id)
  const shipping = toId(p.etsy_shipping_profile_id)
  const readiness = toId(p.etsy_readiness_state_id)
  const returns = toId(p.etsy_return_policy_id)
  if (taxonomy == null) problems.push('No Etsy category: find one with guma_etsy_taxonomy_search and set etsy_taxonomy_id.')
  if (shipping == null) problems.push('No shipping profile: pick one from guma_etsy_status.')
  if (readiness == null) problems.push('No processing profile (readiness state): pick one from guma_etsy_status.')
  if (returns == null) problems.push('No return policy: pick one from guma_etsy_status.')
  const calculated = shippingProfile?.kind === 'calculated'
  if (shipping != null && shippingProfile !== undefined) {
    if (!shippingProfile || shippingProfile.kind === null)
      problems.push(
        `Guma does not know whether shipping profile ${p.etsy_shipping_profile_id} uses calculated shipping. Read the profiles again: guma_etsy_status with refresh: true, or Refresh profiles in Settings → Etsy.`,
      )
    else if (calculated) problems.push(...parcelProblems(p))
  }
  if (problems.length) return { payload: null, problems }
  return {
    payload: {
      quantity: quantity!,
      title,
      description: (p.description_md ?? '').trim(),
      price: p.price!,
      who_made: 'i_did',
      when_made: whenMade,
      taxonomy_id: taxonomy!,
      shipping_profile_id: shipping!,
      readiness_state_id: readiness!,
      return_policy_id: returns!,
      type: 'physical',
      is_supply: false,
      tags: p.tags.map((x) => x.trim()),
      ...(calculated
        ? {
            item_weight: p.weight_packed_g!,
            item_weight_unit: 'g' as const,
            item_length: p.package_l_mm!,
            item_width: p.package_w_mm!,
            item_height: p.package_h_mm!,
            item_dimensions_unit: 'mm' as const,
          }
        : {}),
    },
    problems: [],
  }
}

/** Etsy takes these bodies form-encoded; arrays go comma-separated. */
export function toForm(body: Record<string, unknown>): URLSearchParams {
  const f = new URLSearchParams()
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined || v === null) continue
    f.set(k, Array.isArray(v) ? v.join(',') : String(v))
  }
  return f
}

/* ------------------------------------------------------------------ *
 * Diff and approval
 * ------------------------------------------------------------------ */

export interface Change {
  field: string
  before: unknown
  after: unknown
}

export function diff(before: Record<string, unknown>, after: Record<string, unknown>): Change[] {
  const out: Change[] = []
  for (const k of Object.keys(after)) {
    const a = after[k]
    const b = before[k]
    const same = Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a ?? []) === JSON.stringify(b ?? []) : String(a ?? '') === String(b ?? '')
    if (!same) out.push({ field: k, before: b ?? null, after: a ?? null })
  }
  return out
}

/**
 * A fingerprint of what the person approved. Not security -- the approval
 * itself never leaves the app -- just a way to notice that the listing
 * changed after they looked at it. FNV-1a over a stable JSON.
 */
export function approvalHash(p: ListingFields): string {
  const shape = {
    title: p.listing_title ?? '',
    description: p.description_md ?? '',
    tags: p.tags,
    price: p.price,
    quantity: listingQuantity(p),
    media: p.media.filter((m) => m.kind !== 'handout').map((m) => `${m.kind}:${m.path}`),
    ids: [p.etsy_taxonomy_id, p.etsy_shipping_profile_id, p.etsy_readiness_state_id, p.etsy_return_policy_id],
    // Only when set, so an approval made before the parcel existed holds.
    ...(p.weight_packed_g != null || p.package_l_mm != null || p.package_w_mm != null || p.package_h_mm != null
      ? { parcel: [p.weight_packed_g ?? null, p.package_l_mm ?? null, p.package_w_mm ?? null, p.package_h_mm ?? null] }
      : {}),
  }
  let h = 0x811c9dc5
  for (const ch of JSON.stringify(shape)) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

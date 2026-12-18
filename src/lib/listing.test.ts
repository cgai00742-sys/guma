import { describe, expect, it } from 'vitest'
import { profilesFrom } from './data.types'
import {
  DEFAULT_TEXTS,
  approvalHash,
  blockProblems,
  diff,
  draftPayload,
  mediaProblems,
  mergeTexts,
  parseTags,
  requiredBlocks,
  shippingProfileInfo,
  tagProblems,
  titleProblems,
  withBlocks,
  type ListingFields,
  type MediaFacts,
} from './listing'

const texts = mergeTexts({ pacioos_ack: 'PacIOOS ack text.', copernicus_attribution: 'Contains Copernicus data.', copernicus_notice: 'No liability.' })

function product(over: Partial<ListingFields> = {}): ListingFields {
  const base: ListingFields = {
    id: 'p1',
    name: 'Maui hang magnet',
    listing_title: 'Maui – hang + magnet, 1:465k',
    description_md: '',
    tags: ['maui', 'bathymetry', 'fridge magnet'],
    price: 7,
    made_to_order: false,
    listing_quantity: null,
    units_left: 3,
    processing_days: 3,
    has_magnets: true,
    uses_copernicus: false,
    when_made: null,
    etsy_taxonomy_id: '1234',
    etsy_shipping_profile_id: '11',
    etsy_readiness_state_id: '22',
    etsy_return_policy_id: '33',
    etsy_listing_id: null,
    media: [{ kind: 'photo', path: '/a/hero.jpg' }],
  }
  const p = { ...base, ...over }
  if (over.description_md === undefined) p.description_md = withBlocks('A map of Maui you can hang.', requiredBlocks(p, texts))
  return p
}

describe('titles', () => {
  it('allows Chach\'s own example, with one + and one :', () => {
    expect(titleProblems('Maui – hang + magnet, 1:465k')).toEqual([])
  })
  it('refuses over 140 characters, a second colon, and emoji', () => {
    expect(titleProblems('x'.repeat(141))[0]).toMatch(/141 characters/)
    expect(titleProblems('Maui 1:465k: magnet').join()).toMatch(/":" 2 times/)
    expect(titleProblems('Maui 🌋 magnet').join()).toMatch(/refuses/)
    expect(titleProblems('  ')).toEqual(['The listing needs a title.'])
  })
})

describe('tags', () => {
  it('allows 13 tags of up to 20 characters, okina included', () => {
    expect(tagProblems(['Hawaiʻi', 'ocean floor map', ...Array.from({ length: 11 }, (_, i) => `tag ${i}`)])).toEqual([])
  })
  it('refuses a 14th tag, a 21-character tag, a colon, and a duplicate', () => {
    expect(tagProblems(Array.from({ length: 14 }, (_, i) => `t${i}`)).join()).toMatch(/14 tags/)
    expect(tagProblems(['a'.repeat(21)]).join()).toMatch(/21 characters/)
    expect(tagProblems(['1:465k']).join()).toMatch(/refuses/)
    expect(tagProblems(['Maui', 'maui']).join()).toMatch(/twice/)
  })
  it('reads tags as a list or a comma line', () => {
    expect(parseTags('maui, magnet ,')).toEqual(['maui', 'magnet'])
    expect(parseTags('["a","b"]')).toEqual(['a', 'b'])
  })
})

describe('required text blocks', () => {
  it('needs credits, PacIOOS, AI disclosure and navigation on every listing; magnets and Copernicus only where they apply', () => {
    const plain = requiredBlocks({ has_magnets: false, uses_copernicus: false }, texts).map((b) => b.key)
    expect(plain).toEqual(['credits_all', 'pacioos_ack', 'ai_disclosure', 'not_navigation'])
    const all = requiredBlocks({ has_magnets: true, uses_copernicus: true }, texts).map((b) => b.key)
    expect(all).toContain('magnet_warning')
    expect(all).toContain('copernicus_notice')
  })
  it('refuses a description missing a block, and names it', () => {
    const blocks = requiredBlocks({ has_magnets: true, uses_copernicus: false }, texts)
    const problems = blockProblems('Just a map.', blocks)
    expect(problems.some((p) => p.startsWith('Magnet safety warning'))).toBe(true)
    expect(problems.some((p) => p.startsWith('AI disclosure'))).toBe(true)
  })
  it('ignores line breaks and Markdown emphasis inside a block', () => {
    const blocks = requiredBlocks({ has_magnets: false, uses_copernicus: false }, texts)
    const body = withBlocks('', blocks).replace(DEFAULT_TEXTS.not_navigation, '**For display and education only;\nnot for navigation.**')
    expect(blockProblems(body, blocks)).toEqual([])
  })
  it('refuses while a block\'s wording is still empty in Settings, rather than guess at legal text', () => {
    const blocks = requiredBlocks({ has_magnets: false, uses_copernicus: false }, DEFAULT_TEXTS)
    expect(blockProblems('anything', blocks).join()).toMatch(/PacIOOS acknowledgement: no wording is set/)
  })
})

describe('media limits', () => {
  const facts = (f: Partial<MediaFacts> & { path: string }): MediaFacts => ({ exists: true, bytes: 1000, ext: f.path.split('.').pop()!, ...f })
  it('passes a 3000 px JPG and a 10 s MP4', () => {
    const m = new Map([
      ['/a/hero.jpg', facts({ path: '/a/hero.jpg', width: 3000, height: 2000 })],
      ['/a/clip.mp4', facts({ path: '/a/clip.mp4', durationSeconds: 10, bytes: 20 * 1024 * 1024 })],
    ])
    expect(mediaProblems([{ kind: 'photo', path: '/a/hero.jpg' }, { kind: 'video', path: '/a/clip.mp4' }], m, texts)).toEqual([])
  })
  it('refuses a small photo, a GIF, a missing file, a 30 s video, a 120 MB video and a third video', () => {
    const m = new Map([
      ['/a/small.png', facts({ path: '/a/small.png', width: 1200, height: 800 })],
      ['/a/x.gif', facts({ path: '/a/x.gif', width: 3000, height: 3000 })],
      ['/a/long.mov', facts({ path: '/a/long.mov', durationSeconds: 30 })],
      ['/a/big.mp4', facts({ path: '/a/big.mp4', durationSeconds: 10, bytes: 120 * 1024 * 1024 })],
    ])
    const out = mediaProblems(
      [
        { kind: 'photo', path: '/a/small.png' },
        { kind: 'photo', path: '/a/x.gif' },
        { kind: 'photo', path: '/a/gone.jpg' },
        { kind: 'video', path: '/a/long.mov' },
        { kind: 'video', path: '/a/big.mp4' },
        { kind: 'video', path: '/a/big.mp4' },
      ],
      m,
      texts,
    ).join('\n')
    expect(out).toMatch(/1200×800/)
    expect(out).toMatch(/only JPG or PNG/)
    expect(out).toMatch(/not found: \/a\/gone.jpg/)
    expect(out).toMatch(/30.0 s/)
    expect(out).toMatch(/120.0 MB/)
    expect(out).toMatch(/3 videos/)
  })
  it('refuses a listing with no photo', () => {
    expect(mediaProblems([], new Map(), texts)[0]).toMatch(/At least one photo/)
  })
  it('reads the limits from settings, not code', () => {
    const t = mergeTexts({ video_max_seconds: 60 })
    const m = new Map([['/a/long.mov', facts({ path: '/a/long.mov', durationSeconds: 30 })]])
    expect(mediaProblems([{ kind: 'photo', path: '/a/hero.jpg' }, { kind: 'video', path: '/a/long.mov' }], new Map([...m, ['/a/hero.jpg', facts({ path: '/a/hero.jpg', width: 2400, height: 2400 })]]), t)).toEqual([])
  })
})

describe('the draft payload', () => {
  it('is a physical i_did draft with every id Etsy needs, quantity from Shelf stock', () => {
    const r = draftPayload(product(), texts)
    expect(r.problems).toEqual([])
    expect(r.payload).toMatchObject({ quantity: 3, who_made: 'i_did', when_made: '2020_2026', taxonomy_id: 1234, shipping_profile_id: 11, readiness_state_id: 22, return_policy_id: 33, type: 'physical', price: 7 })
  })
  it('uses the typed quantity and made_to_order for made-to-order work', () => {
    const r = draftPayload(product({ made_to_order: true, listing_quantity: 10, units_left: 0 }), texts)
    expect(r.payload).toMatchObject({ quantity: 10, when_made: 'made_to_order' })
  })
  it('lists every reason at once when it cannot be built', () => {
    const r = draftPayload(product({ price: null, units_left: 0, etsy_taxonomy_id: null, description_md: 'short' }), texts)
    expect(r.payload).toBeNull()
    const all = r.problems.join('\n')
    expect(all).toMatch(/No price yet/)
    expect(all).toMatch(/Nothing on the Shelf/)
    expect(all).toMatch(/No Etsy category/)
    expect(all).toMatch(/AI disclosure/)
  })
})

describe('diff and approval', () => {
  it('shows only what changed', () => {
    expect(diff({ title: 'a', tags: ['x'], price: 7 }, { title: 'a', tags: ['x', 'y'], price: 8 })).toEqual([
      { field: 'tags', before: ['x'], after: ['x', 'y'] },
      { field: 'price', before: 7, after: 8 },
    ])
  })
  it('changes the approval fingerprint when anything the person approved changes', () => {
    const p = product()
    expect(approvalHash(p)).toBe(approvalHash({ ...p }))
    expect(approvalHash({ ...p, price: 8 })).not.toBe(approvalHash(p))
    expect(approvalHash({ ...p, media: [{ kind: 'photo', path: '/a/other.jpg' }] })).not.toBe(approvalHash(p))
  })
})

describe('the parcel for calculated shipping (CG, 18 Dec 2026)', () => {
  const base = {
    id: 'p1', name: 'Maui', listing_title: 'Maui relief magnet', description_md: '', tags: ['maui'], price: 10,
    made_to_order: false, listing_quantity: null, units_left: 2, processing_days: 3, has_magnets: false, uses_copernicus: false,
    when_made: null, etsy_taxonomy_id: '1075', etsy_shipping_profile_id: '12', etsy_readiness_state_id: '22',
    etsy_return_policy_id: '33', etsy_listing_id: null, media: [],
  }
  const texts = { ...DEFAULT_TEXTS, pacioos_ack: 'Data provided by PacIOOS.' }
  const withText = { ...base, description_md: withBlocks('A map.', requiredBlocks(base, texts)) }
  const parcel = { weight_packed_g: 140, package_l_mm: 180, package_w_mm: 130, package_h_mm: 40 }

  it('adds item_* in g and mm with a calculated profile', () => {
    const r = draftPayload({ ...withText, ...parcel }, texts, { id: '12', kind: 'calculated' })
    expect(r.problems).toEqual([])
    expect(r.payload).toMatchObject({ item_weight: 140, item_weight_unit: 'g', item_length: 180, item_width: 130, item_height: 40, item_dimensions_unit: 'mm' })
  })
  it('leaves them out with a manual profile, even when set', () => {
    const r = draftPayload({ ...withText, ...parcel }, texts, { id: '12', kind: 'manual' })
    expect(Object.keys(r.payload!).filter((k) => k.startsWith('item_'))).toEqual([])
  })
  it('names every missing part', () => {
    const r = draftPayload({ ...withText, package_w_mm: 130 }, texts, { id: '12', kind: 'calculated' })
    expect(r.problems.join(' ')).toMatch(/Missing: weight_packed_g \(the packed weight, grams\), package length \(package_mm\[0\]\), package height/)
  })
  it('refuses when the profile kind is not known', () => {
    expect(draftPayload(withText, texts, { id: '12', kind: null }).problems.join(' ')).toMatch(/does not know whether shipping profile 12/)
    expect(draftPayload(withText, texts, shippingProfileInfo('12', [{ id: '11', kind: 'manual' }])).problems).toHaveLength(1)
  })
  it('reads profile_type from Etsy', () => {
    const [m, c, u] = profilesFrom('shipping', [
      { shipping_profile_id: 1, title: 'A', origin_country_iso: 'US', profile_type: 'manual' },
      { shipping_profile_id: 2, title: 'B', origin_country_iso: 'US', profile_type: 'calculated' },
      { shipping_profile_id: 3, title: 'C', origin_country_iso: 'US' },
    ])
    expect([m!.kind, c!.kind, u!.kind]).toEqual(['manual', 'calculated', undefined])
    expect(c!.detail).toBe('US · calculated shipping')
  })
})

/**
 * Product lines on Etsy (CG, 19 Dec 2026): the inventory body, the check
 * for variations changed on Etsy, and photos linked to options.
 */
import { describe, expect, it } from 'vitest'
import type { LineMember, ProductLine } from './data.types'
import { mergeTexts } from './listing'
import {
  inventoryBody,
  inventoryConflict,
  inventorySeen,
  lineProblems,
  lineRequiredBlocks,
  photoLinkProblems,
  quantityWarnings,
  suggestSku,
  valueIdsFrom,
  variationImages,
} from './lineListing'

function member(over: Partial<LineMember>): LineMember {
  return {
    id: 'm', product_id: 'p', product_name: 'Maui', batch_label: null, color_id: null, axis1_value: 'Maui', axis2_value: 'Forest green',
    sku: 'HI465-MAUI-GRN', photo_path: null, units_left: 1, price: 10, price_basis: null, has_magnets: false, uses_copernicus: false,
    weight_packed_g: null, package_l_mm: null, package_w_mm: null, package_h_mm: null, ...over,
  }
}
function line(members: LineMember[], over: Partial<ProductLine> = {}): ProductLine {
  return {
    id: 'l1', name: 'Hawaiian Islands – hang + magnet, 1:465k', scale: '1:465k', format: 'hang + magnet', series_id: null, family_id: null,
    listing_title: 'Hawaiian Islands relief magnet', description_md: '', tags: ['hawaii'], when_made: null, etsy_taxonomy_id: '1075',
    etsy_shipping_profile_id: '11', etsy_readiness_state_id: '22', etsy_return_policy_id: '33', etsy_listing_id: '4643681547',
    etsy_state: 'active', etsy_last_synced_at: null, etsy_inventory_seen: null, axis1_name: 'Island', axis2_name: 'Color', axis1_property_id: 513, axis2_property_id: 514, photo_axis: null,
    archived: false, created_at: '', updated_at: null, media: [{ id: 'a', kind: 'photo', path: '/p/maui-green.jpg', sort: 1, etsy_image_id: '901' }, { id: 'b', kind: 'photo', path: '/p/maui-blue.jpg', sort: 2, etsy_image_id: '902' }],
    members, ...over,
  }
}
const green = member({ id: 'g', units_left: 1 })
const blue = member({ id: 'b', axis2_value: 'Ocean blue', sku: 'HI465-MAUI-BLU', units_left: 0 })
const kauai = member({ id: 'k', axis1_value: 'Kauaʻi', axis2_value: 'Forest green', sku: 'HI465-KAUA-GRN', units_left: 2, price: 8 })

describe('the inventory body', () => {
  it('sends one product per choice, custom properties 513 and 514, and varies price, quantity and sku on both', () => {
    const b = inventoryBody(line([green, blue]), 22)
    expect(b.products).toHaveLength(2)
    expect(b.products[0]).toEqual({
      sku: 'HI465-MAUI-GRN',
      property_values: [
        { property_id: 513, property_name: 'Island', value_ids: [], values: ['Maui'] },
        { property_id: 514, property_name: 'Color', value_ids: [], values: ['Forest green'] },
      ],
      offerings: [{ price: 10, quantity: 1, is_enabled: true, readiness_state_id: 22 }],
    })
    expect([b.price_on_property, b.quantity_on_property, b.sku_on_property, b.readiness_state_on_property]).toEqual([[513, 514], [513, 514], [513, 514], []])
  })
  it('disables a member at 0 stock instead of dropping it', () => {
    const b = inventoryBody(line([green, blue]), 22)
    expect(b.products.find((p) => p.sku === 'HI465-MAUI-BLU')!.offerings[0]).toMatchObject({ quantity: 0, is_enabled: false, price: 10 })
  })
  it('fills the grid: a combination no member stands for goes in disabled, at that island\'s price', () => {
    const b = inventoryBody(line([green, blue, kauai]), 22)
    expect(b.products).toHaveLength(4)
    const gap = b.products.find((p) => p.property_values.map((v) => v.values[0]).join('/') === 'Kauaʻi/Ocean blue')!
    expect(gap.sku).toBe('')
    expect(gap.offerings[0]).toEqual({ price: 8, quantity: 0, is_enabled: false, readiness_state_id: 22 })
  })
  it('reuses the value ids Etsy already gave', () => {
    const current = { products: [{ sku: 'HI465-MAUI-GRN', property_values: [{ property_id: 513, value_ids: [777], values: ['Maui'] }, { property_id: 514, value_ids: [888], values: ['Forest green'] }], offerings: [] }] }
    const b = inventoryBody(line([green, blue]), 22, current)
    expect(b.products[0]!.property_values.map((v) => v.value_ids)).toEqual([[777], [888]])
    expect(b.products[1]!.property_values.map((v) => v.value_ids)).toEqual([[777], []])
  })
  it('one variation only: property 513 alone', () => {
    const b = inventoryBody(line([member({ axis2_value: null })], { axis2_name: null }), 22)
    expect(b.products[0]!.property_values.map((v) => v.property_id)).toEqual([513])
    expect(b.price_on_property).toEqual([513])
  })
})

describe('variations changed on Etsy', () => {
  const plain = { products: [{ sku: '', property_values: [], offerings: [{ price: { amount: 1000, divisor: 100 }, quantity: 2, is_enabled: true }] }] }
  const ours = { products: inventoryBody(line([green, blue]), 22).products }
  it('lets a plain single listing become a line', () => {
    expect(inventoryConflict(plain, null)).toEqual([])
  })
  it('refuses variations Guma never saw', () => {
    expect(inventoryConflict(ours, null).join(' ')).toMatch(/already has variations on Etsy that Guma did not make/)
  })
  it('adopts variations made by hand on Etsy when they are the line\'s own choices on the same property', () => {
    // CG set Maui up on Etsy by hand: Primary color (200) Green and Blue, no skus.
    const byHand = { products: [
      { sku: '', property_values: [{ property_id: 200, property_name: 'Primary color', value_ids: [49974750678], values: ['Green'] }], offerings: [{ price: { amount: 1000, divisor: 100 }, quantity: 1, is_enabled: true }] },
      { sku: '', property_values: [{ property_id: 200, property_name: 'Primary color', value_ids: [49928889192], values: ['Blue'] }], offerings: [{ price: { amount: 1000, divisor: 100 }, quantity: 1, is_enabled: true }] },
    ] }
    const maui = line([member({ axis1_value: 'Green', axis2_value: null, sku: 'MAUI-GRN-465K' }), member({ id: 'b', axis1_value: 'Blue', axis2_value: null, sku: 'MAUI-BLU-465K' })], { axis1_name: 'Color', axis2_name: null, axis1_property_id: 200 })
    const next = inventoryBody(maui, 22, byHand)
    expect(next.products.map((p) => p.property_values[0])).toEqual([
      { property_id: 200, property_name: 'Primary color', value_ids: [49974750678], values: ['Green'] },
      { property_id: 200, property_name: 'Primary color', value_ids: [49928889192], values: ['Blue'] },
    ])
    expect(inventoryConflict(byHand, null, next)).toEqual([])
    // Same colors as custom variations would be a different listing: refused.
    expect(inventoryConflict(byHand, null, inventoryBody({ ...maui, axis1_property_id: 513 }, 22, byHand))).not.toEqual([])
  })
  it('ignores quantities (sales move them) but not prices, added or removed choices', () => {
    const seen = inventorySeen(ours)
    const sold = structuredClone(ours)
    sold.products[0]!.offerings[0]!.quantity = 0
    expect(inventoryConflict(sold, seen)).toEqual([])
    const edited = structuredClone(ours)
    edited.products[0]!.offerings[0]!.price = 12
    edited.products.pop()
    const c = inventoryConflict(edited, seen)
    expect(c.join(' ')).toMatch(/Price changed on Etsy for Maui \/ Forest green: 10 → 12/)
    expect(c.join(' ')).toMatch(/Removed on Etsy: Maui \/ Ocean blue/)
  })
  it('warns when Etsy shows fewer than the Shelf: a sale not yet recorded', () => {
    const current = { products: [{ sku: 'HI465-MAUI-GRN', property_values: [], offerings: [{ quantity: 0 }] }] }
    expect(quantityWarnings(line([green]), current)[0]).toMatch(/Etsy shows 0, the Shelf 1/)
  })
})

describe('photos linked to options', () => {
  it('needs photo_axis once a member links a photo, and a photo from the line', () => {
    expect(photoLinkProblems(line([member({ photo_path: '/p/maui-green.jpg' })])).join(' ')).toMatch(/which variation the photos follow/)
    expect(photoLinkProblems(line([member({ photo_path: '/elsewhere.jpg' })], { photo_axis: 2 })).join(' ')).toMatch(/not one of the line's photos/)
  })
  it('refuses two photos for one option of the followed variation', () => {
    const l = line([member({ photo_path: '/p/maui-green.jpg' }), member({ id: 'b', axis2_value: 'Ocean blue', sku: 'B', photo_path: '/p/maui-blue.jpg' })], { photo_axis: 1 })
    expect(photoLinkProblems(l).join(' ')).toMatch(/one photo per Island option.*"Maui" link 2 different photos/)
    expect(photoLinkProblems({ ...l, photo_axis: 2 })).toEqual([])
  })
  it('builds updateVariationImages from Etsy\'s image and value ids, one property only', () => {
    const l = line([member({ photo_path: '/p/maui-green.jpg' }), member({ id: 'b', axis2_value: 'Ocean blue', sku: 'B', photo_path: '/p/maui-blue.jpg' })], { photo_axis: 2 })
    const after = { products: [{ property_values: [{ property_id: 514, value_ids: [41], values: ['Forest green'] }] }, { property_values: [{ property_id: 514, value_ids: [42], values: ['Ocean blue'] }] }] }
    const r = variationImages(l, new Map([['/p/maui-green.jpg', '901'], ['/p/maui-blue.jpg', '902']]), valueIdsFrom(after))
    expect(r.body).toEqual([
      { property_id: 514, value_id: 41, image_id: 901 },
      { property_id: 514, value_id: 42, image_id: 902 },
    ])
    expect(r.missing).toEqual([])
  })
})

describe('the line as one listing', () => {
  const texts = mergeTexts({ pacioos_ack: 'PacIOOS ack.' })
  it('requires the magnet warning when any member has magnets', () => {
    const labels = (ms: LineMember[]) => lineRequiredBlocks(line(ms), texts).map((b) => b.key)
    expect(labels([green, blue])).not.toContain('magnet_warning')
    expect(labels([green, member({ id: 'x', sku: 'X', has_magnets: true })])).toContain('magnet_warning')
  })
  it('names a member with no price, and a missing second value', () => {
    const p = lineProblems(line([member({ price: null }), member({ id: 'z', sku: 'Z', axis2_value: null })]), texts)
    expect(p.join(' ')).toMatch(/Maui \/ Forest green \(Maui\) has no price/)
    expect(p.join(' ')).toMatch(/needs a Color/)
  })
  it('makes stable skus', () => {
    expect(suggestSku('MAUI', 'Forest green', '1:465k – 6.3 in')).toBe('MAUI-GRE-465K')
    expect(suggestSku('KAUA', 'Ocean blue')).toBe('KAUA-BLU')
  })
})

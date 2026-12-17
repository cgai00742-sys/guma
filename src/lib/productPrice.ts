/**
 * The margin check for a product's Etsy price (CG, 17 Dec 2026: "a set for
 * $25 all in for now and a single piece for $7, not including shipping").
 *
 * The person sets the price. The engine does not: a retail price is a
 * decision about the market, and priceQuote is built for client jobs (it
 * applies the shop minimum, deposits and tax, which a $7 magnet never sees).
 * What the engine DOES own is the arithmetic of what that price leaves:
 *
 *   cost of one piece   priceQuote's own cost lines for ONE piece printed
 *                       from the product's grams, hours and finishing --
 *                       material at cost, power, wear, overhead, the failed
 *                       plate allowance and your hands-on hours
 *   Etsy's cut          feeFor() on the shop's Etsy sales channel, the same
 *                       function recorded sales use
 *   what you keep       price - Etsy's cut
 *   margin              what you keep - cost of one piece
 *
 * Shipping is not here: the buyer pays it through Etsy's shipping profile.
 * Nothing in this file is a rate; every number comes from the rate card,
 * the material, the printer or the channel.
 */
import { priceQuote, round2, type MaterialRef, type PrinterRef, type RateSet } from './pricing'
import { feeFor, type Channel } from './selling'

export interface ProductCostInputs {
  grams_per_unit: number | null
  print_hours_per_unit: number | null
  finishing_hours_per_unit: number | null
}

export interface MarginLine {
  label: string
  basis: string
  amount: number
}

export interface ProductMargin {
  price: number
  cost_lines: MarginLine[]
  cost_per_piece: number
  /** Costs Guma cannot measure yet: the cost is understated while any are listed. */
  missing_costs: string[]
  fee: number
  fee_basis: string
  kept: number
  margin: number
  margin_pct: number
  below_cost: boolean
  /** Also returned: what the shop's last Shelf batch says one piece cost. */
  shelf_unit_cost: number | null
  checked_at: string
}

export function productMargin(args: {
  price: number
  inputs: ProductCostInputs
  rates: RateSet
  material: MaterialRef | null
  printer: PrinterRef | null
  channel: Channel | null
  shelfUnitCost?: number | null
  now?: Date
}): ProductMargin {
  const { price, inputs, rates, material, printer, channel } = args
  if (!(price > 0)) throw new Error('Set a price on the product page first. The margin is worked out from it.')
  if (inputs.grams_per_unit == null && inputs.print_hours_per_unit == null)
    throw new Error('The product needs grams_per_unit and print_hours_per_unit (and finishing_hours_per_unit) before its cost can be worked out.')
  const q = priceQuote(
    {
      assetOrigin: 'ready',
      designBilling: 'hourly',
      designQty: 0,
      revisions: 0,
      quantity: 1,
      unitsPerPart: inputs.grams_per_unit ?? 0,
      printHrsPerPart: inputs.print_hours_per_unit ?? 0,
      finishingHrs: inputs.finishing_hours_per_unit ?? 0,
      rush: false,
      flatEach: 0,
      discountPct: 0,
    },
    rates,
    material,
    printer,
  )
  const hrs = (h: number | null) => `${h ?? 0} h`
  const cost_lines: MarginLine[] = [
    { label: 'Material at cost', basis: `${inputs.grams_per_unit ?? 0} g of ${material?.name ?? 'no material set'}`, amount: round2(q.materialCost) },
    { label: 'Power', basis: `${hrs(inputs.print_hours_per_unit)} on ${printer?.name ?? 'no printer set'}`, amount: round2(q.electricityCost) },
    { label: 'Machine wear', basis: `${hrs(inputs.print_hours_per_unit)} × ${printer?.wearPerHour ?? 0}/h`, amount: round2(q.wearAmt) },
    { label: 'Overhead', basis: 'the shop’s monthly overhead per productive hour', amount: round2(q.overheadCost) },
    { label: 'Failed plate allowance', basis: 'the shop’s failure rate', amount: round2(q.failureCost) },
    { label: 'Your hands-on time', basis: `${hrs(inputs.finishing_hours_per_unit)} at the finishing rate`, amount: round2(q.yourHours) },
  ]
  const cost = round2(q.totalCost)
  const fee = channel ? feeFor(channel, 1, price) : 0
  const kept = round2(price - fee)
  const margin = round2(kept - cost)
  return {
    price,
    cost_lines,
    cost_per_piece: cost,
    missing_costs: q.missingCosts.map((m) => m.label),
    fee,
    fee_basis: channel ? `${channel.name}: ${channel.feePct}% of ${price} + ${channel.feeFlat} = ${fee}` : 'no Etsy channel on the Shelf, so no fee counted',
    kept,
    margin,
    margin_pct: Math.round((margin / price) * 100),
    below_cost: margin < 0,
    shelf_unit_cost: args.shelfUnitCost ?? null,
    checked_at: (args.now ?? new Date()).toISOString(),
  }
}

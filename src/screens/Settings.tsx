/**
 * Shop settings. Rates, Identity and Quote terms are real; Machines is real
 * for editing what's already there; Materials is still designed only, not in
 * this build, and stays a disabled tab stop so the shape of the screen is
 * honest rather than hidden.
 *
 * Every field on the Rates tab is a column on `rate_cards`. Identity and
 * Quote terms are columns on `shops` that have existed since the first
 * migration — this screen just never grew the UI to reach them until now.
 * Nothing here is a constant in the code — that is the whole point.
 */
import BulkQty, { bulkUnit, toBase } from '../components/BulkQty'
import { EquipmentPane, HardwarePane } from './EquipmentHardware'
import EtsySettings from './EtsySettings'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { isDemo, switchWorkspace } from '../lib/workspace'
import { Link, useSearchParams } from 'react-router-dom'
import {
  priceQuote,
  makeMoney,
  trimPct,
  type QuoteInputs,
  type RateSet,
} from '../lib/pricing'
import {
  listJobs,
  saveRateCard,
  saveShopIdentity,
  saveShopCosts,
  saveShopQuoteTerms,
  savePrinter,
  setPrinterRetired,
  deletePrinter,
  listMaterials,
  listMaterialRuns,
  listSpools,
  listStockHolds,
  saveMaterial,
  recordMaterialPurchase,
  listMaterialPurchases,
  recordStockCount,
  listMaterialLedger,
  type StockEntry,
  deleteMaterialPurchase,
  updateMaterialPurchase,
  toRateSet,
  type ShopContext,
  type ShopIdentityInput,
  type ShopCostsInput,
  type ShopQuoteTermsInput,
  type PrinterRow,
  type PrinterInput,
  type MaterialRow,
  type MaterialPurchaseRow,
  type MaterialPurchaseInput,
  resetWorkspace,
} from '../lib/data'
import { todayISO } from '../lib/dates'
import { taxHintFor, US_STATES } from '../lib/taxHelp'
import {
  currencyOptions,
  currencySymbol,
  osCurrency,
  osLocale,
  paperForRegion,
  regionOf,
} from '../lib/locale'
import TaxNameHint from '../components/TaxNameHint'
import { Flash, SaveButton, useFlash, useSaver } from '../components/Saving'
import SearchField from '../components/SearchField'
import { asSearchItem } from '../lib/searchItems'
import { filterBy } from '../lib/search'
import type { MaterialRunAt, SpoolRow, StockHoldRow } from '../lib/data.types'
import AddStock from '../components/AddStock'
import { MaterialSpools, SpoolFlagsNote } from '../components/SpoolLog'
import { nextSpoolNumber, spoolFlags } from '../lib/spools'
import { useRowAnchor } from '../lib/rowAnchor'
import FieldGuide, { benchmarkGroup, makeBenchmarkFormatter } from '../components/FieldGuide'
import { benchmarksFor, hasLocalRates, ratedCurrencies } from '../lib/benchmarks'
import { rateImplies } from '../lib/derive'
import { summarizeHistory, type ShopHistory } from '../lib/history'
import { findModel, MACHINE_MODELS, RATE_BANDS, suggestionsFor, wearFrom } from '../lib/machines'

/**
 * The sample job from the design: four brackets, six hours modeling, PA-CF,
 * five print hours each, two hours finishing. It re-prices on every keystroke
 * and is what turns an abstract rate into a decision.
 */
const SAMPLE: QuoteInputs = {
  assetOrigin: 'model',
  designBilling: 'hourly',
  designQty: 6,
  revisions: 2,
  quantity: 4,
  unitsPerPart: 185,
  printHrsPerPart: 5,
  finishingHrs: 2,
  rush: false,
  flatEach: 0,
  discountPct: 0,
}

interface Draft {
  design_hourly: number
  finishing_hourly: number
  rush_pct: number
  minimum_order: number
  deposit_pct: number
  deposit_when: 'design' | 'print' | 'none'
  deposit_waive_below: number
  material_markup: number
  revisions_incl: number
  revision_hourly: number | null
}

const DEPOSIT_HINTS: Record<Draft['deposit_when'], string> = {
  design:
    'You model before anything prints — that is your time at risk with nothing to repossess. This is the right setting for a shop that designs.',
  print:
    'Safer for the client, riskier for you: a project canceled after modeling leaves you unpaid for the largest line on the quote.',
  none: "Only if every client is someone you'd lend a truck to.",
}

const TABS = ['rates', 'costs', 'identity', 'terms', 'machines', 'materials', 'etsy', 'workspace'] as const
type Tab = (typeof TABS)[number]

export default function Settings({ ctx, onSaved }: { ctx: ShopContext; onSaved: () => void }) {
  /**
   * The open tab lives in the URL.
   *
   * Not for the browser's back button -- this is a desktop app -- but so
   * that something else can send you here. Search a machine in the top bar
   * and the result has to land on the machines tab with the machine on
   * screen, not on the rate card with a note saying "it is in settings
   * somewhere". A tab held only in useState cannot be linked to.
   */
  const [params, setParams] = useSearchParams()
  const fromUrl = params.get('tab')
  const tab: Tab = (TABS as readonly string[]).includes(fromUrl ?? '') ? (fromUrl as Tab) : 'rates'
  const setTab = (next: Tab) => {
    const p = new URLSearchParams(params)
    p.delete('field')
    if (next === 'rates') p.delete('tab')
    else p.set('tab', next)
    setParams(p, { replace: true })
  }
  /**
   * `field` puts you in one input, by its id: the setup notice names what
   * is blank and links straight to it. Used once, then taken out of the
   * URL, so a save that reloads the shop does not pull you back there.
   */
  const field = params.get('field')
  useEffect(() => {
    if (!field) return
    const el = document.getElementById(field)
    el?.scrollIntoView?.({ block: 'center' })
    el?.focus()
    const p = new URLSearchParams(params)
    p.delete('field')
    setParams(p, { replace: true })
  }, [field, params, setParams])
  const card = ctx.rateCard
  // Currency comes from the shop record, not from the code.
  const { money } = useMemo(
    () => makeMoney(ctx.shop.currency || osCurrency(), ctx.shop.locale || osLocale()),
    [ctx.shop.currency, ctx.shop.locale],
  )
  /**
   * The shop's own finished jobs, folded into what they say about the shop.
   * Loaded once per visit rather than subscribed: these are medians over
   * delivered work, so they cannot change while somebody is looking at a
   * rate field, and a failure here must never stop the rate card loading —
   * guidance is the first thing to go when something is wrong, not the
   * last.
   */
  const [history, setHistory] = useState<ShopHistory | null>(null)
  useEffect(() => {
    let cancelled = false
    listJobs(ctx.shop.id)
      .then((rows) => {
        if (!cancelled) setHistory(summarizeHistory(rows))
      })
      .catch(() => {
        if (!cancelled) setHistory(null)
      })
    return () => {
      cancelled = true
    }
  }, [ctx.shop.id])

  const currency = ctx.shop.currency || osCurrency()
  const fmtBench = useMemo(() => makeBenchmarkFormatter(money), [money])
  const noRates = hasLocalRates(currency)
    ? null
    : {
        tag: 'Published',
        rows: [],
        note: `No published rates for ${currency}. Guma holds ${ratedCurrencies().join(', ')} only, and will not convert them.`,
      }
  const bench = (field: Parameters<typeof benchmarksFor>[0]) =>
    benchmarkGroup(benchmarksFor(field, currency), fmtBench)

  /** The shop's own finished work, as rows. Only once there is enough of it
   *  to mean anything -- see MIN_SAMPLE in history.ts. */
  const past = (rows: (h: ShopHistory) => { label: string; value: string }[]) =>
    history?.enough ? { tag: 'Your jobs', own: true, rows: rows(history) } : null

  const [draft, setDraft] = useState<Draft>({
    design_hourly: Number(card.design_hourly),
    finishing_hourly: Number(card.finishing_hourly),
    rush_pct: Number(card.rush_pct),
    minimum_order: Number(card.minimum_order),
    deposit_pct: Number(card.deposit_pct),
    deposit_when: card.deposit_when,
    deposit_waive_below: Number(card.deposit_waive_below),
    material_markup: Number(card.material_markup),
    revisions_incl: card.revisions_incl,
    revision_hourly: card.revision_hourly == null ? null : Number(card.revision_hourly),
  })
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // What the design rate on screen actually comes to in a day and a year.
  const designImplied = rateImplies(draft.design_hourly)

  const num = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = parseFloat(e.target.value)
    setDraft((d) => ({ ...d, [k]: isNaN(v) ? 0 : v }))
    setDirty(true)
  }

  // The live rate set the sample panel prices against — the draft, not the
  // saved row, so the number moves as you type.
  const liveRates: RateSet = useMemo(
    () => ({
      ...toRateSet({ ...card, ...draft }, ctx.shop),
    }),
    [card, draft, ctx.shop],
  )

  // The design's sample is PA-CF on the shop's machine. Fall back to whatever
  // the shop actually has rather than inventing a material.
  const material = useMemo(
    () => ctx.materials.find((m) => m.name.includes('PA-CF')) ?? ctx.materials[0] ?? null,
    [ctx.materials],
  )
  const printer = ctx.printers[0] ?? null

  const q = useMemo(
    () => priceQuote(SAMPLE, liveRates, material, printer),
    [liveRates, material, printer],
  )

  const marginInk =
    q.margin < 0 ? 'var(--red)' : q.marginPctOfTotal < 0.15 ? 'var(--warn)' : 'var(--ok)'

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await saveRateCard(ctx.shop.id, draft)
      setDirty(false)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const owner = ctx.profile.role === 'owner'

  return (
    <div className="wrap" style={{ paddingTop: 20, paddingBottom: 48 }}>
      <div className="section-head">
        <div>
          <h2>Shop settings</h2>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)', marginTop: 3 }}>
            {ctx.shop.name} · {ctx.shop.address} · every number here is yours to change
          </div>
        </div>
        {tab === 'rates' && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: dirty ? 'var(--warn)' : 'var(--txt-3)' }}>
              {dirty ? 'Unsaved changes' : 'All saved'}
            </span>
            <button
              type="button"
              className="btn primary"
              onClick={save}
              disabled={!dirty || saving || !owner}
              title={owner ? undefined : 'Only the shop owner can change rates.'}
            >
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        )}
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        <button type="button" className="tab" aria-selected={tab === 'rates'} onClick={() => setTab('rates')}>
          Rates
        </button>
        <button type="button" className="tab" aria-selected={tab === 'machines'} onClick={() => setTab('machines')}>
          Machines
        </button>
        <button
          type="button"
          className="tab"
          aria-selected={tab === 'materials'}
          onClick={() => setTab('materials')}
        >
          Materials
        </button>
        <button type="button" className="tab" aria-selected={tab === 'costs'} onClick={() => setTab('costs')}>
          What it costs you
        </button>
        <button type="button" className="tab" aria-selected={tab === 'terms'} onClick={() => setTab('terms')}>
          Quote terms
        </button>
        <button type="button" className="tab" aria-selected={tab === 'identity'} onClick={() => setTab('identity')}>
          Identity
        </button>
        <button type="button" className="tab" aria-selected={tab === 'etsy'} onClick={() => setTab('etsy')}>
          Etsy
        </button>
        <button
          type="button"
          className="tab"
          aria-selected={tab === 'workspace'}
          onClick={() => setTab('workspace')}
        >
          Workspace
        </button>
      </div>

      {tab === 'costs' && <CostsPane ctx={ctx} onSaved={onSaved} />}
      {tab === 'identity' && <IdentityPane ctx={ctx} onSaved={onSaved} />}
      {tab === 'terms' && <QuoteTermsPane ctx={ctx} onSaved={onSaved} />}
      {tab === 'machines' && (
        <>
          <MachinesPane ctx={ctx} onSaved={onSaved} />
          <EquipmentPane ctx={ctx} />
        </>
      )}
      {tab === 'materials' && (
        <>
          <MaterialsPane ctx={ctx} onSaved={onSaved} />
          <HardwarePane ctx={ctx} />
        </>
      )}
      {tab === 'etsy' && <EtsySettings ctx={ctx} />}
      {tab === 'workspace' && <WorkspacePane ctx={ctx} />}

      {tab === 'rates' && error && (
        <div className="alert">
          <span>{error}</span>
        </div>
      )}

      {tab === 'rates' && (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) 340px',
          gap: 16,
          alignItems: 'start',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="pane" style={{ margin: 0 }}>
            <h3>
              Labor
              <span
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 10,
                  color: 'var(--txt-3)',
                  textTransform: 'none',
                  letterSpacing: 0,
                }}
              >
                your time
              </span>
            </h3>
            <div className="grid2">
              <div className="fld">
                <label className="lbl" htmlFor="s-design">
                  Design and modeling, per hour
                </label>
                <input id="s-design" type="number" min="0" value={draft.design_hourly} onChange={num('design_hourly')} />
                <div className="hint">
                  The biggest line on most of your quotes. Set it where an eight-hour modeling day pays what a day of
                  your time is worth.
                </div>
                <FieldGuide
                  groups={[
                    designImplied && {
                      tag: 'Yours',
                      own: true,
                      rows: [
                        { label: `A day (${designImplied.dayHours} h)`, value: money(designImplied.perDay) },
                        {
                          label: `A year (${designImplied.billableHoursPerWeek} billable h/wk)`,
                          value: money(designImplied.perYear),
                        },
                      ],
                    },
                    past((h) =>
                      h.revenuePerHour
                        ? [
                            {
                              label: `Earned per hour worked (${h.revenuePerHour.n} jobs)`,
                              value: money(h.revenuePerHour.median),
                            },
                            {
                              label: 'Middle half',
                              value: `${money(h.revenuePerHour.low)} \u2013 ${money(h.revenuePerHour.high)}`,
                            },
                          ]
                        : [],
                    ),
                    bench('designHourly'),
                    noRates,
                  ]}
                />
              </div>
              <div className="fld">
                <label className="lbl" htmlFor="s-post">
                  Finishing labor, per hour
                </label>
                <input
                  id="s-post"
                  type="number"
                  min="0"
                  value={draft.finishing_hourly}
                  onChange={num('finishing_hourly')}
                />
                <div className="hint">
                  Support removal, sanding, wash and cure, assembly. Lower than design because it is hands, not
                  judgment.
                </div>
                <FieldGuide groups={[bench('finishingHourly')]} />
              </div>
            </div>
          </div>

          <div className="pane" style={{ margin: 0 }}>
            <h3>Floor and surcharges</h3>
            <div className="grid3">
              <div className="fld">
                <label className="lbl" htmlFor="s-min">
                  Shop minimum
                </label>
                <input id="s-min" type="number" min="0" value={draft.minimum_order} onChange={num('minimum_order')} />
                <div className="hint">No project leaves for less. Covers the setup you do regardless of size.</div>
                <FieldGuide
                  groups={[
                    past((h) =>
                      h.jobValue
                        ? [
                            {
                              label: `Median delivered job (${h.jobValue.n})`,
                              value: money(h.jobValue.median),
                            },
                            {
                              label: 'Middle half',
                              value: `${money(h.jobValue.low)} \u2013 ${money(h.jobValue.high)}`,
                            },
                          ]
                        : [],
                    ),
                    bench('minimumOrder'),
                  ]}
                />
              </div>
              <div className="fld">
                <label className="lbl" htmlFor="s-rush">
                  Rush surcharge %
                </label>
                <input id="s-rush" type="number" min="0" max="200" value={draft.rush_pct} onChange={num('rush_pct')} />
                <div className="hint">
                  Charged for jumping the queue and taking a machine off what it was doing.
                </div>
              </div>
              <div className="fld">
                <label className="lbl" htmlFor="s-tax">
                  {ctx.shop.tax_label} %
                </label>
                {/* Read-only here: the tax rate lives on `shops`, edited on the
                    Quote terms tab, which is not in this build. */}
                <input id="s-tax" type="number" value={ctx.shop.tax_pct} readOnly disabled />
                <div className="hint">
                  Applied last — after any discount. Lives on the shop record, not the rate card, and moves on the Quote
                  terms tab.
                </div>
              </div>
            </div>
          </div>

          <div className="pane" style={{ margin: 0 }}>
            <h3>
              Deposit
              <span className="badge" style={{ background: 'var(--warn)', color: 'var(--ink)' }}>
                MONEY AT RISK
              </span>
            </h3>
            <div className="grid2">
              <div className="fld">
                <label className="lbl" htmlFor="s-dep">
                  Deposit %
                </label>
                <input id="s-dep" type="number" min="0" max="100" value={draft.deposit_pct} onChange={num('deposit_pct')} />
                <div className="hint">Of the quote total, collected before you start.</div>
                <FieldGuide groups={[bench('depositPct')]} />
              </div>
              <div className="fld">
                <label className="lbl" htmlFor="s-depwhen">
                  Collected
                </label>
                <select
                  id="s-depwhen"
                  value={draft.deposit_when}
                  onChange={(e) => {
                    setDraft((d) => ({ ...d, deposit_when: e.target.value as Draft['deposit_when'] }))
                    setDirty(true)
                  }}
                >
                  <option value="design">Before design starts</option>
                  <option value="print">After approval, before printing</option>
                  <option value="none">No deposit</option>
                </select>
                <div className="hint">{DEPOSIT_HINTS[draft.deposit_when]}</div>
              </div>
            </div>
            <div className="fld" style={{ marginTop: 10 }}>
              <label className="lbl" htmlFor="s-depthresh">
                Waive below
              </label>
              <input
                id="s-depthresh"
                type="number"
                min="0"
                value={draft.deposit_waive_below}
                onChange={num('deposit_waive_below')}
              />
              <div className="hint">
                Small projects skip the deposit — chasing $30 costs more than it collects. Set to 0 to always take one.
              </div>
            </div>
          </div>

          <div className="pane" style={{ margin: 0 }}>
            <h3>Materials</h3>
            <div className="grid2">
              <div className="fld">
                <label className="lbl" htmlFor="s-markup">
                  Markup multiplier on cost
                </label>
                <input
                  id="s-markup"
                  type="number"
                  step="0.1"
                  min="0"
                  value={draft.material_markup}
                  onChange={num('material_markup')}
                />
                <div className="hint">
                  Every material's sell price is cost × this, unless that material pins its own. The sample below
                  re-prices as you move it.
                </div>
                <FieldGuide groups={[bench('markup')]} />
              </div>
              <div className="fld">
                <label className="lbl">What that does to your stock</label>
                <div
                  className="kv"
                  style={{ gridTemplateColumns: '1fr auto', gap: '4px 12px', marginTop: 2 }}
                >
                  {ctx.materials.map((m) => (
                    <span key={m.id} style={{ display: 'contents' }}>
                      <span className="k" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <i
                          style={{
                            width: 9,
                            height: 9,
                            borderRadius: 2,
                            background: m.swatch,
                            boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.18)',
                            flex: 'none',
                          }}
                        />
                        {m.name}
                      </span>
                      <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right' }}>
                        {money(m.costPerUnit * 1000)} →{' '}
                        {money(
                          (m.sellOverride ?? m.costPerUnit * draft.material_markup) * 1000,
                        )}
                        /kg
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="pane" style={{ margin: 0 }}>
            <h3>Revisions</h3>
            <div className="grid2">
              <div className="fld">
                <label className="lbl" htmlFor="s-rev">
                  Rounds included by default
                </label>
                <input id="s-rev" type="number" min="0" value={draft.revisions_incl} onChange={num('revisions_incl')} />
              </div>
              <div className="fld">
                <label className="lbl" htmlFor="s-revrate">
                  Beyond that, per hour
                </label>
                <input
                  id="s-revrate"
                  type="number"
                  min="0"
                  value={draft.revision_hourly ?? ''}
                  onChange={num('revision_hourly')}
                />
                <div className="hint">
                  Usually the same as your design rate. Lower it only if you want to encourage fiddling.
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Sticky live sample. Calm register — the one lit element is the card
            border, and the total in --biolum because it is genuinely live. */}
        <div style={{ position: 'sticky', top: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--lit-edge)',
              borderRadius: 8,
              padding: '14px 16px',
            }}
          >
            <div
              style={{
                fontSize: 11,
                textTransform: 'uppercase',
                letterSpacing: '.06em',
                color: 'var(--txt-3)',
              }}
            >
              What this does to a typical project
            </div>
            <div style={{ fontSize: 12, lineHeight: '17px', color: 'var(--txt-2)', marginTop: 6 }}>
              Four brackets. Six hours modeling, {material ? material.name : 'material'}, five print hours each, two
              hours finishing.
            </div>
            <div
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 32,
                lineHeight: '36px',
                fontWeight: 650,
                color: 'var(--biolum)',
                marginTop: 12,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {money(q.total)}
            </div>
            <div style={{ fontSize: 11, color: 'var(--txt-3)', marginTop: 2 }}>
              {money(q.perUnit)} per bracket · {q.deposit > 0 ? `${money(q.deposit)} due up front` : 'no deposit'}
            </div>
            <div style={{ height: 1, background: 'var(--line)', margin: '13px 0' }} />
            <div className="kv" style={{ gridTemplateColumns: '1fr auto', gap: '5px 12px' }}>
              <span className="k">Design</span>
              <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right' }}>
                {money(q.designAmt)}
              </span>
              <span className="k">Material</span>
              <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right' }}>
                {money(q.materialSell)}
              </span>
              <span className="k">Machine + wear</span>
              <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right' }}>
                {money(q.machineAmt + q.wearAmt)}
              </span>
              <span className="k">Finishing</span>
              <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right' }}>
                {money(q.finishingAmt)}
              </span>
              <span className="k">
                {ctx.shop.tax_label} · {trimPct(Number(ctx.shop.tax_pct), ctx.shop.locale)}%
              </span>
              <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right' }}>
                {money(q.tax)}
              </span>
              <span className="k" style={{ color: 'var(--txt-2)' }}>
                Your margin {q.costsIncomplete ? '(estimate)' : ''}
              </span>
              <span className="v" style={{ fontFamily: 'var(--mono)', textAlign: 'right', color: marginInk }}>
                {money(q.margin)}
              </span>
            </div>
            <div className="hint">
              {q.costsIncomplete
                ? 'This treats machine time as break-even because either the printer\'s wattage or your electricity rate isn\'t set yet (Machines and Identity tabs) — the real number could be higher.'
                : "Margin counts your own hours as already paid. If this number is thin, the rates above are the reason."}
            </div>
          </div>

          <div className="notice" style={{ margin: 0 }}>
            <span>
              <b>Rates are versioned.</b> A quote keeps the numbers it was priced with. Saving here writes a new rate
              card and affects new quotes only — nothing a client already holds moves.
            </span>
          </div>
        </div>
      </div>
      )}
    </div>
  )
}

/** Optional identity: who the shop is, where it is, and its own electricity
 *  rate. None of it blocks anything — see Setup.tsx for why — it just makes
 *  the margin estimate on the Rates tab an actual number instead of a guess. */
function IdentityPane({ ctx, onSaved }: { ctx: ShopContext; onSaved: () => void }) {
  const shop = ctx.shop
  const [draft, setDraft] = useState<ShopIdentityInput>({
    name: shop.name ?? '',
    legal_name: shop.legal_name ?? '',
    address: shop.address ?? '',
    state: shop.state ?? '',
    email: shop.email ?? '',
    phone: shop.phone ?? '',
    license_no: shop.license_no ?? '',
    electricity_rate_kwh: shop.electricity_rate_kwh,
    currency: shop.currency ?? '',
    locale: shop.locale ?? '',
    paper: shop.paper ?? '',
  })
  // A shop can bill in a currency that isn't its region's, and can move. Both
  // are editable here; neither is asked twice, and neither has a US default.
  const region = regionOf(draft.locale || osLocale())
  const currencies = useMemo(() => currencyOptions(draft.locale), [draft.locale])
  const derivedPaper = paperForRegion(region)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const owner = ctx.profile.role === 'owner'

  const str = (k: keyof Omit<ShopIdentityInput, 'electricity_rate_kwh'>) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setDraft((d) => ({ ...d, [k]: e.target.value }))
      setDirty(true)
    }

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await saveShopIdentity(shop.id, draft)
      setDirty(false)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  // Same rule as the setup notice (setupPlan.ts): a shop that quotes needs
  // one way to be reached. Calling both boxes "optional" here is why the
  // notice could not be cleared by anybody who believed them.
  const needsContact = shop.sell_branch !== 'selling' && !draft.email.trim() && !draft.phone.trim()

  const missing = [
    !draft.name.trim() && 'shop name',
    !draft.address.trim() && 'address',
    // The electricity rate moved to "What it costs you" — every number that
    // decides what a job COSTS now lives on one screen, because a shop
    // cannot tell whether its cost figure is trustworthy when the things
    // that make it trustworthy are scattered across three tabs.
  ].filter(Boolean) as string[]

  return (
    <div style={{ maxWidth: 640 }}>
      {error && (
        <div className="alert" style={{ marginBottom: 12 }}>
          <span>{error}</span>
        </div>
      )}

      {missing.length > 0 && (
        <div className="notice" style={{ marginBottom: 14 }}>
          <span>
            <b>Not required.</b> {missing.join(', ')} {missing.length === 1 ? 'is' : 'are'} blank — Guma still works,
            it just can't give you an exact cost-of-goods number on machine time until they're filled in. Fill in
            what you have; skip the rest.
          </span>
        </div>
      )}

      <div className="pane" style={{ margin: 0 }}>
        <h3>Who you are</h3>
        <div className="grid2">
          <div className="fld">
            <label className="lbl" htmlFor="id-name">Shop name</label>
            <input id="id-name" value={draft.name} onChange={str('name')} />
            <div className="hint">What clients call you. Appears on every quote.</div>
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="id-legal">Legal name</label>
            <input id="id-legal" value={draft.legal_name} onChange={str('legal_name')} placeholder="optional" />
          </div>
        </div>
        <div className="grid2" style={{ marginTop: 10 }}>
          <div className="fld">
            <label className="lbl" htmlFor="id-addr">Mailing address</label>
            <input id="id-addr" value={draft.address} onChange={str('address')} placeholder="optional" />
          </div>
          {region === 'US' && (
            <div className="fld">
              <label className="lbl" htmlFor="id-state">State</label>
              <select
                id="id-state"
                value={draft.state}
                onChange={(e) => {
                  setDraft((d) => ({ ...d, state: e.target.value }))
                  setDirty(true)
                }}
              >
                <option value="">— not set —</option>
                {US_STATES.map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
              <div className="hint">Only used to suggest the right tax name on the Quote terms tab.</div>
            </div>
          )}
        </div>
        <div className="grid3" style={{ marginTop: 10 }}>
          <div className="fld">
            <label className="lbl" htmlFor="id-email">Email on quotes</label>
            <input id="id-email" type="email" value={draft.email} onChange={str('email')} placeholder={needsContact ? 'email or phone needed' : 'optional'} />
            {needsContact && (
              <div className="hint" style={{ color: 'var(--warn)' }}>
                Add this or a phone. Without one, quotes go out with no way to reply to them.
              </div>
            )}
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="id-phone">Phone</label>
            <input id="id-phone" value={draft.phone} onChange={str('phone')} placeholder={needsContact ? 'email or phone needed' : 'optional'} />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="id-lic">Tax / business license no.</label>
            <input id="id-lic" value={draft.license_no} onChange={str('license_no')} placeholder="optional" />
          </div>
        </div>
      </div>

      <div className="pane" style={{ margin: '12px 0 0' }}>
        <h3>Money, numbers and paper</h3>
        <div className="hint" style={{ marginBottom: 10, lineHeight: 1.55 }}>
          Set once, at setup, from this computer. Change them here if you bill in a currency that isn't your
          region's, or if you've moved. There is no timezone setting: Guma reads the clock, so "today" is
          always the same day your menu bar says it is.
        </div>
        <div className="grid3">
          <div className="fld">
            <label className="lbl" htmlFor="id-cur">Currency</label>
            <select
              id="id-cur"
              value={draft.currency}
              onChange={(e) => {
                setDraft((d) => ({ ...d, currency: e.target.value }))
                setDirty(true)
              }}
            >
              <option value="">— choose —</option>
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>{c.code} — {c.label}</option>
              ))}
            </select>
            <div className="hint">
              Changes how amounts are shown from now on. It does not convert anything already recorded.
            </div>
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="id-locale">Number and date format</label>
            <input
              id="id-locale"
              value={draft.locale}
              onChange={(e) => {
                setDraft((d) => ({ ...d, locale: e.target.value }))
                setDirty(true)
              }}
              placeholder={osLocale() || 'e.g. en-GB'}
            />
            <div className="hint">
              A language tag such as <code>en-GB</code>, <code>de-DE</code>, <code>ja-JP</code>. Taken from this
              computer at setup. Blank means follow the computer.
            </div>
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="id-paper">Paper</label>
            <select
              id="id-paper"
              value={draft.paper}
              onChange={(e) => {
                setDraft((d) => ({ ...d, paper: e.target.value }))
                setDirty(true)
              }}
            >
              <option value="">Follow my region — {derivedPaper === 'a4' ? 'A4' : 'US Letter'}</option>
              <option value="a4">A4</option>
              <option value="letter">US Letter</option>
              <option value="legal">US Legal</option>
            </select>
            <div className="hint">The size quotes and closeout sheets are laid out for.</div>
          </div>
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <button
          type="button"
          className="btn primary"
          onClick={save}
          disabled={!dirty || saving || !owner}
          title={owner ? undefined : 'Only the shop owner can change this.'}
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}

/** Tax, validity windows, and the fine print printed on every quote. */
function QuoteTermsPane({ ctx, onSaved }: { ctx: ShopContext; onSaved: () => void }) {
  const shop = ctx.shop
  const [draft, setDraft] = useState<ShopQuoteTermsInput>({
    tax_label: shop.tax_label ?? '',
    tax_pct: Number(shop.tax_pct) || 0,
    quote_valid_days: shop.quote_valid_days ?? 30,
    lead_days: shop.lead_days ?? 10,
    terms_text: shop.terms_text ?? '',
    revision_policy: shop.revision_policy ?? '',
    payment_info: shop.payment_info ?? '',
  })
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const owner = ctx.profile.role === 'owner'
  const taxHint = useMemo(() => taxHintFor(shop.state), [shop.state])

  function set<K extends keyof ShopQuoteTermsInput>(k: K, v: ShopQuoteTermsInput[K]) {
    setDraft((d) => ({ ...d, [k]: v }))
    setDirty(true)
  }

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await saveShopQuoteTerms(shop.id, draft)
      setDirty(false)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ maxWidth: 640 }}>
      {error && (
        <div className="alert" style={{ marginBottom: 12 }}>
          <span>{error}</span>
        </div>
      )}

      <div className="pane" style={{ margin: 0 }}>
        <h3>Tax</h3>
        <div className="grid2">
          <div className="fld">
            <label className="lbl" htmlFor="tt-label">Tax name</label>
            <input
              id="tt-label"
              value={draft.tax_label}
              onChange={(e) => set('tax_label', e.target.value)}
              placeholder="VAT · GST · Sales tax"
            />
            <div className="hint">Printed on the quote exactly as typed.</div>
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="tt-pct">Tax %</label>
            <input
              id="tt-pct"
              type="number"
              step="0.001"
              min="0"
              value={draft.tax_pct}
              onChange={(e) => set('tax_pct', e.target.value === '' ? 0 : Number(e.target.value))}
            />
            <div className="hint">Three decimals allowed — applied last, after any discount.</div>
          </div>
        </div>
        {taxHint && (
          <TaxNameHint hint={taxHint} onUseLabel={(label) => set('tax_label', label)} />
        )}
      </div>

      <div className="pane" style={{ margin: '12px 0 0' }}>
        <h3>Windows</h3>
        <div className="grid2">
          <div className="fld">
            <label className="lbl" htmlFor="tt-valid">Quote valid for, days</label>
            <input
              id="tt-valid"
              type="number"
              min="1"
              value={draft.quote_valid_days}
              onChange={(e) => set('quote_valid_days', Number(e.target.value) || 1)}
            />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="tt-lead">Typical lead time, days</label>
            <input
              id="tt-lead"
              type="number"
              min="0"
              value={draft.lead_days}
              onChange={(e) => set('lead_days', Number(e.target.value) || 0)}
            />
          </div>
        </div>
      </div>

      <div className="pane" style={{ margin: '12px 0 0' }}>
        <h3>Fine print</h3>
        <div className="fld">
          <label className="lbl" htmlFor="tt-terms">Terms</label>
          <textarea id="tt-terms" rows={3} value={draft.terms_text} onChange={(e) => set('terms_text', e.target.value)} placeholder="optional" />
        </div>
        <div className="fld" style={{ marginTop: 10 }}>
          <label className="lbl" htmlFor="tt-rev">Revision policy</label>
          <textarea id="tt-rev" rows={2} value={draft.revision_policy} onChange={(e) => set('revision_policy', e.target.value)} placeholder="optional" />
        </div>
        <div className="fld" style={{ marginTop: 10 }}>
          <label className="lbl" htmlFor="tt-pay">Payment info</label>
          <textarea id="tt-pay" rows={2} value={draft.payment_info} onChange={(e) => set('payment_info', e.target.value)} placeholder="optional" />
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <button
          type="button"
          className="btn primary"
          onClick={save}
          disabled={!dirty || saving || !owner}
          title={owner ? undefined : 'Only the shop owner can change this.'}
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}

/**
 * Machines — what you have, what each one costs to run, and how to stop
 * having one.
 *
 * Three things were wrong with this screen and the third is the one people
 * actually hit.
 *
 * It could not forget a machine. You could add printers forever and never
 * remove one, so a typo was permanent and a printer you sold stayed in
 * every quote dropdown for the life of the shop. Deleting is right for a
 * machine nothing points at, and wrong for one with build runs behind it —
 * that history is what made old projects cost what they cost. So: delete
 * when it is safe, retire when it is not, and say which is which before
 * anyone presses anything.
 *
 * It had no way to find anything. Fine at three machines. A farm with
 * twenty scrolls.
 *
 * And it silently threw saves away. `rows` was seeded from ctx.printerRows
 * with useState and never looked at ctx again, so after adding a machine
 * the list re-rendered from the stale copy and the new machine was not in
 * it. It was in the database the whole time — the only way to see it was to
 * leave the screen and come back, which is indistinguishable from the save
 * having failed. That is fixed below, and the fix is the boring one: this
 * list is a view of ctx, so it follows ctx.
 */
/**
 * The model field, with the common machines one keystroke away and the
 * figures for a known one offered -- never forced.
 *
 * A free-text input with a list rather than a select: a shop with a
 * machine nobody has heard of still types its name, and a select would
 * make it pick the nearest wrong one.
 */
function ModelField({
  id,
  value,
  onChange,
  current,
  onApply,
}: {
  id: string
  value: string
  onChange: (v: string) => void
  current: { watts: number | null; wear_hourly: number; rate_hourly: number }
  onApply: (p: { watts?: number; wear_hourly?: number; rate_hourly?: number; tech?: string }) => void
}) {
  const known = findModel(value)
  const offer = known ? suggestionsFor(known, current) : {}
  const band = known ? RATE_BANDS[known.class] : null
  return (
    <div className="fld">
      <label className="lbl" htmlFor={id}>
        Model
      </label>
      <input
        id={id}
        list="guma-machine-models"
        value={value}
        placeholder="Pick one or type your own"
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id="guma-machine-models">
        {MACHINE_MODELS.map((m) => (
          <option key={m.name} value={m.name} />
        ))}
      </datalist>
      {known && (
        <div className="hint" style={{ lineHeight: 1.5 }}>
          {known.watts
            ? `Draws about ${known.watts} W printing${
                known.wattsRange ? ` (${known.wattsRange[0]}–${known.wattsRange[1]} W)` : ''
              }. `
            : known.wattsRange
              ? `Draws ${known.wattsRange[0]}–${known.wattsRange[1]} W printing. `
              : ''}
          {known.listPriceUsd
            ? `List price about $${known.listPriceUsd.toLocaleString()} — wear ≈ $${wearFrom(known.listPriceUsd)}/h over 5,000 hours. `
            : ''}
          {band &&
            `Shops charge roughly $${band.low}–${band.high} an hour for this class of machine. ${band.note}`}
          {Object.keys(offer).length > 0 && (
            <>
              {' '}
              <button
                type="button"
                className="linkbtn"
                style={{ display: 'inline', width: 'auto', margin: 0 }}
                onClick={() => onApply({ ...offer, tech: known.tech })}
              >
                Use these for the empty fields
              </button>
            </>
          )}
          <div style={{ color: 'var(--txt-3)', marginTop: 2 }}>{known.source}</div>
        </div>
      )}
    </div>
  )
}

function MachinesPane({ ctx, onSaved }: { ctx: ShopContext; onSaved: () => void }) {
  const [rows, setRows] = useState<PrinterRow[]>(ctx.printerRows)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const [flash, setFlash] = useFlash()
  const [draftNew, setDraftNew] = useState<PrinterInput>({
    name: '', model: '', tech: 'fdm', rate_hourly: 0, wear_hourly: 0, watts: null,
  })
  const adder = useSaver()
  const owner = ctx.profile.role === 'owner'

  /**
   * Follow the shop context.
   *
   * This is the whole bug. onSaved() reloads the context, the context comes
   * back with the new machine in it, and without this line the list goes on
   * rendering the array it was handed the first time — so a machine you
   * just added does not appear, and a name you just changed snaps back to
   * what it was. Any edit in progress on another row is deliberately
   * dropped when this fires: what the database holds is the truth, and a
   * half-typed field is not.
   */
  useEffect(() => {
    setRows(ctx.printerRows)
  }, [ctx.printerRows])

  const live = rows.filter((r) => !Number(r.archived))
  const retired = rows.filter((r) => Number(r.archived))
  const shownLive = filterBy(live, query, asSearchItem.machine)
  const shownRetired = filterBy(retired, query, asSearchItem.machine)
  const hidden = live.length - shownLive.length + (retired.length - shownRetired.length)

  function patch(id: string, field: keyof PrinterRow, value: string) {
    setRows((rs) =>
      rs.map((r) =>
        r.id === id
          ? {
              ...r,
              [field]:
                field === 'name' || field === 'model' || field === 'tech'
                  ? value
                  : field === 'watts'
                    ? (value.trim() === '' ? null : Number(value))
                    : Number(value) || 0,
            }
          : r,
      ),
    )
  }

  async function addPrinter() {
    if (!draftNew.name.trim()) return
    const name = draftNew.name.trim()
    setError(null)
    const { ok, error: failed } = await adder.save(() => savePrinter(ctx.shop.id, draftNew))
    if (!ok) {
      setError(failed)
      return
    }
    setDraftNew({ name: '', model: '', tech: 'fdm', rate_hourly: 0, wear_hourly: 0, watts: null })
    setAdding(false)
    setFlash(`${name} added. It can be picked on a quote now.`)
    onSaved()
  }

  async function retire(row: PrinterRow, retired: boolean) {
    setError(null)
    try {
      await setPrinterRetired(ctx.shop.id, row.id, retired)
      setFlash(
        retired
          ? `${row.name} retired. Its build history is intact; it will not appear when you price new work.`
          : `${row.name} is back in service.`,
      )
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function remove(row: PrinterRow) {
    setError(null)
    try {
      await deletePrinter(ctx.shop.id, row.id)
      setFlash(`${row.name} deleted.`)
      onSaved()
    } catch (e) {
      // deletePrinter's refusal names the runs and quotes in the way and
      // tells you to retire instead. It is the message worth showing.
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div>
      {error && (
        <div className="alert" style={{ marginBottom: 12 }}>
          <span>{error}</span>
        </div>
      )}
      <Flash message={flash} />

      {(live.length + retired.length) > 3 && (
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Find a machine by name, model or technology"
          hidden={hidden}
          noun="machine"
        />
      )}

      {shownLive.map((r) => (
        <MachineRow
          key={r.id}
          row={r}
          shopId={ctx.shop.id}
          owner={owner}
          onPatch={patch}
          onSaved={onSaved}
          onRetire={() => void retire(r, true)}
          onDelete={() => void remove(r)}
          onError={setError}
        />
      ))}

      {query && shownLive.length === 0 && shownRetired.length === 0 && (
        <div className="pane" style={{ margin: '0 0 10px', color: 'var(--txt-3)', fontSize: 13 }}>
          No machine matches “{query}”.
        </div>
      )}

      {shownRetired.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <h3 style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--txt-3)', marginBottom: 8 }}>
            Retired
          </h3>
          <div className="hint" style={{ marginBottom: 8 }}>
            Out of the quote form, still on every project they built.
          </div>
          {shownRetired.map((r) => (
            <div key={r.id} className="pane" style={{ margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', opacity: 0.75 }}>
              <b style={{ color: 'var(--txt-2)' }}>{r.name}</b>
              <span style={{ fontSize: 12, color: 'var(--txt-3)' }}>{r.model}</span>
              <span style={{ marginLeft: 'auto' }} />
              <button type="button" className="btn sm" disabled={!owner} onClick={() => void retire(r, false)}>
                Put back in service
              </button>
            </div>
          ))}
        </div>
      )}

      {adding ? (
        <div className="pane" style={{ margin: 0 }}>
          <h3>New machine</h3>
          <div className="grid3">
            <div className="fld">
              <label className="lbl" htmlFor="mn-name">Name</label>
              <input id="mn-name" autoFocus value={draftNew.name} onChange={(e) => setDraftNew((d) => ({ ...d, name: e.target.value }))} placeholder="Bay 2" />
            </div>
            <ModelField
              id="mn-model"
              value={draftNew.model}
              onChange={(v) => setDraftNew((d) => ({ ...d, model: v }))}
              current={draftNew}
              onApply={(p) =>
                setDraftNew((d) => ({
                  ...d,
                  ...(p.watts != null ? { watts: p.watts } : {}),
                  ...(p.wear_hourly != null ? { wear_hourly: p.wear_hourly } : {}),
                  ...(p.rate_hourly != null ? { rate_hourly: p.rate_hourly } : {}),
                  ...(p.tech ? { tech: p.tech as PrinterRow['tech'] } : {}),
                }))
              }
            />
            <div className="fld">
              <label className="lbl" htmlFor="mn-tech">Technology</label>
              <select id="mn-tech" value={draftNew.tech} onChange={(e) => setDraftNew((d) => ({ ...d, tech: e.target.value as PrinterRow['tech'] }))}>
                <option value="fdm">FDM — filament</option>
                <option value="resin">Resin — MSLA / SLA</option>
                <option value="composite">Composite — continuous fiber</option>
                <option value="sls">SLS — powder</option>
              </select>
            </div>
          </div>
          <div className="grid3" style={{ marginTop: 10 }}>
            <div className="fld">
              <label className="lbl" htmlFor="mn-rate">Rate per hour</label>
              <input id="mn-rate" type="number" min="0" value={draftNew.rate_hourly} onChange={(e) => setDraftNew((d) => ({ ...d, rate_hourly: Number(e.target.value) || 0 }))} />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor="mn-wear">Wear per hour</label>
              <input id="mn-wear" type="number" min="0" value={draftNew.wear_hourly} onChange={(e) => setDraftNew((d) => ({ ...d, wear_hourly: Number(e.target.value) || 0 }))} />
            </div>
            <div className="fld">
              <label className="lbl" htmlFor="mn-watts">Power draw, watts</label>
              <input
                id="mn-watts"
                type="number"
                min="0"
                value={draftNew.watts ?? ''}
                onChange={(e) => setDraftNew((d) => ({ ...d, watts: e.target.value.trim() === '' ? null : Number(e.target.value) }))}
                placeholder="optional"
              />
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <SaveButton
              saver={adder}
              savedLabel="Added"
              disabled={!draftNew.name.trim() || !owner}
              onClick={() => void addPrinter()}
            >
              Add machine
            </SaveButton>
            <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn" onClick={() => setAdding(true)} disabled={!owner}>
          + Add a machine
        </button>
      )}
    </div>
  )
}

/**
 * One machine, editable in place.
 *
 * Its own component so its save state is its own: saving Bay 2 should not
 * make Bay 3's button say "Saving…", which is what a single savingId on the
 * parent did.
 *
 * Delete arms in two steps and states the case before it is pressed, the
 * same as a client does. The button is never disabled on the grounds that
 * deletion will be refused — the refusal from the data layer explains
 * itself and offers retiring; a greyed-out button explains nothing.
 */
function MachineRow({
  row,
  owner,
  onPatch,
  onSaved,
  onRetire,
  onDelete,
  onError,
  shopId,
}: {
  row: PrinterRow
  shopId: string
  owner: boolean
  onPatch: (id: string, field: keyof PrinterRow, value: string) => void
  onSaved: () => void
  onRetire: () => void
  onDelete: () => void
  onError: (message: string | null) => void
}) {
  const saver = useSaver()
  const [armed, setArmed] = useState(false)

  async function save() {
    onError(null)
    const { ok, error: failed } = await saver.save(() => savePrinter(shopId, row))
    if (ok) onSaved()
    else onError(failed)
  }

  return (
    <div className="pane" style={{ margin: '0 0 10px' }}>
      <div className="grid3">
        <div className="fld">
          <label className="lbl" htmlFor={`m-name-${row.id}`}>Name</label>
          <input id={`m-name-${row.id}`} value={row.name} onChange={(e) => onPatch(row.id, 'name', e.target.value)} />
        </div>
        <ModelField
          id={`m-model-${row.id}`}
          value={row.model}
          onChange={(v) => onPatch(row.id, 'model', v)}
          current={{
            watts: row.watts == null ? null : Number(row.watts),
            wear_hourly: Number(row.wear_hourly) || 0,
            rate_hourly: Number(row.rate_hourly) || 0,
          }}
          onApply={(p) => {
            if (p.watts != null) onPatch(row.id, 'watts', String(p.watts))
            if (p.wear_hourly != null) onPatch(row.id, 'wear_hourly', String(p.wear_hourly))
            if (p.rate_hourly != null) onPatch(row.id, 'rate_hourly', String(p.rate_hourly))
          }}
        />
        <div className="fld">
          <label className="lbl" htmlFor={`m-tech-${row.id}`}>Technology</label>
          <select id={`m-tech-${row.id}`} value={row.tech} onChange={(e) => onPatch(row.id, 'tech', e.target.value)}>
            <option value="fdm">FDM — filament</option>
            <option value="resin">Resin — MSLA / SLA</option>
            <option value="composite">Composite — continuous fiber</option>
            <option value="sls">SLS — powder</option>
          </select>
        </div>
      </div>
      <div className="grid3" style={{ marginTop: 10 }}>
        <div className="fld">
          <label className="lbl" htmlFor={`m-rate-${row.id}`}>Rate per hour</label>
          <input id={`m-rate-${row.id}`} type="number" min="0" value={row.rate_hourly} onChange={(e) => onPatch(row.id, 'rate_hourly', e.target.value)} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`m-wear-${row.id}`}>Wear per hour</label>
          <input id={`m-wear-${row.id}`} type="number" min="0" value={row.wear_hourly} onChange={(e) => onPatch(row.id, 'wear_hourly', e.target.value)} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`m-watts-${row.id}`}>Power draw, watts</label>
          <input
            id={`m-watts-${row.id}`}
            type="number"
            min="0"
            value={row.watts ?? ''}
            onChange={(e) => onPatch(row.id, 'watts', e.target.value)}
            placeholder="optional"
          />
          <div className="hint">With your electricity rate (What it costs you), prices real machine-time cost.</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <SaveButton saver={saver} className="btn primary sm" disabled={!owner} onClick={() => void save()} />
        <span style={{ marginLeft: 'auto' }} />
        {!armed ? (
          <button type="button" className="btn sm ghost" disabled={!owner} onClick={() => setArmed(true)}>
            Remove…
          </button>
        ) : (
          <>
            <span style={{ fontSize: 11, color: 'var(--txt-3)', maxWidth: '46ch' }}>
              Retiring keeps every project {row.name} built. Deleting is only possible if it has
              never been quoted on or run.
            </span>
            <button type="button" className="btn sm ghost" onClick={() => setArmed(false)}>
              Keep it
            </button>
            <button type="button" className="btn sm" onClick={onRetire}>
              Retire
            </button>
            <button type="button" className="btn sm danger" onClick={onDelete}>
              Delete
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

/**
 * Materials, and what they actually cost.
 *
 * Ported in spirit from Voltage's material purchase log (its phase 15),
 * because it solves a problem Guma had and had not noticed: cost_per_unit
 * was a number somebody typed once during setup, and every margin figure in
 * the tool rests on it. Filament prices move. Suppliers change. A shop buys
 * a ten-spool box at a discount. The quote goes on using last year's guess.
 *
 * So the screen shows two costs side by side and never pretends they are
 * the same kind of thing: what you typed, and what you have actually paid,
 * weighted across every purchase. Until the first purchase is logged the
 * typed figure stands and is labelled an estimate, so nothing breaks and
 * nobody has to backfill a year of receipts before the app is useful.
 */
function MaterialsPane({ ctx, onSaved }: { ctx: ShopContext; onSaved: () => void }) {
  const rates = useMemo(() => toRateSet(ctx.rateCard, ctx.shop), [ctx.rateCard, ctx.shop])
  const { money } = useMemo(() => makeMoney(rates.currency, rates.locale), [rates])
  const [rows, setRows] = useState<MaterialRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const holdRow = useRowAnchor(openId)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  /** Set aside by live projects, so "on hand" is not read as "free". */
  const [holds, setHolds] = useState<StockHoldRow[]>([])
  /** The row with "Add stock" open under it. */
  const [stockingId, setStockingId] = useState<string | null>(null)
  const [stocked, setStocked] = useState<string | null>(null)
  /** + add stock opened straight to "I opened a spool" (from a flag). */
  const [stockMode, setStockMode] = useState<'bought' | 'opened'>('bought')
  /** Opened spools and prints by material, for the spool log's flags. */
  const [spools, setSpools] = useState<SpoolRow[]>([])
  const [runs, setRuns] = useState<MaterialRunAt[]>([])
  const reload = () =>
    Promise.all([
      Promise.all([listMaterials(ctx.shop.id), listStockHolds(ctx.shop.id)])
        .then(([m, h]) => {
          setRows(m)
          setHolds(h)
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      // The spool log is a hint: if it cannot load, materials still work.
      Promise.resolve()
        .then(() => Promise.all([listSpools(ctx.shop.id), listMaterialRuns(ctx.shop.id)]))
        .then(
          ([sp, r]) => {
            setSpools(Array.isArray(sp) ? sp : [])
            setRuns(Array.isArray(r) ? r : [])
          },
          () => {},
        ),
    ])

  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.shop.id])

  function patch(id: string, field: keyof MaterialRow, value: string) {
    setRows((rs) =>
      (rs ?? []).map((r) =>
        r.id === id
          ? {
              ...r,
              [field]:
                field === 'name' || field === 'kind' || field === 'swatch' || field === 'unit'
                  ? value
                  : field === 'sellOverride'
                    ? value.trim() === ''
                      ? null
                      : Number(value)
                    : Number(value) || 0,
            }
          : r,
      ),
    )
  }

  async function saveRow(row: MaterialRow) {
    setSavingId(row.id)
    setError(null)
    try {
      await saveMaterial(ctx.shop.id, {
        id: row.id,
        name: row.name,
        kind: row.kind,
        swatch: row.swatch,
        unit: row.unit,
        costPerUnit: row.costPerUnit,
        sellOverride: row.sellOverride,
        // Never from this row. It was loaded when the screen opened; a
        // print since then took filament off the shelf, and saving a
        // rename used to put it back. Stock moves by purchase, print or
        // count -- see 0024_stock_counts.sql.
        onHand: null,
        reorderAt: row.reorderAt,
        archived: row.archived,
      })
      await reload()
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingId(null)
    }
  }

  if (!rows) {
    return <div style={{ fontSize: 12, color: 'var(--txt-3)' }}>Loading…</div>
  }

  const measured = rows.filter((r) => r.costBasis === 'purchases').length
  const shown = filterBy(rows, query, asSearchItem.material)
  const flags = spoolFlags(spools, runs)
  const spoolNext = nextSpoolNumber(spools)

  return (
    <>
      {error && (
        <div className="alert" style={{ marginBottom: 10 }}>
          <span>{error}</span>
        </div>
      )}

      <div className="pane">
        <h3>What your material actually costs</h3>
        <p style={{ fontSize: 12, color: 'var(--txt-2)', margin: '0 0 4px' }}>
          {measured === 0
            ? 'Every material here is priced off a figure typed during setup. Log one spool purchase and Guma starts pricing off what you actually paid instead — weighted across every purchase, not just the last one.'
            : `${measured} of ${rows.length} material${rows.length === 1 ? '' : 's'} priced off real purchases. The rest are still running on the figure typed at setup.`}
        </p>
        <div className="hint">
          On hand goes up with every purchase and down with every print recorded against a project —
          failed prints too, because they burned the filament. When you weigh a spool, record the
          count under Stock: the difference from what Guma expected is kept, not overwritten, so a
          print that never got logged shows up instead of vanishing. Material a project has set aside
          at Scheduled still counts as on hand, but not as free.
        </div>
      </div>

      <SpoolFlagsNote
        flags={flags}
        nameOf={(id) => rows.find((r) => r.id === id)?.name ?? 'A material'}
        locale={ctx.shop.locale || osLocale()}
        onLog={(id) => {
          setStockMode('opened')
          setStockingId(id)
        }}
      />

      {rows.length > 3 && (
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Find a material by name or kind"
          hidden={rows.length - shown.length}
          noun="material"
        />
      )}

      <div className="pane" style={{ padding: 0, overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>Material</th>
              <th>Unit</th>
              <th className="r">Costing at</th>
              <th className="r">You typed</th>
              <th className="r">On hand</th>
              <th className="r">Reorder at</th>
              <th>Purchases</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((m) => (
              <Fragment key={m.id}>
                <tr style={m.archived ? { opacity: 0.5 } : undefined}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <i
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: 3,
                          background: m.swatch,
                          flex: 'none',
                          border: '1px solid var(--line)',
                        }}
                      />
                      <input
                        value={m.name}
                        style={{ width: 150 }}
                        onChange={(e) => patch(m.id, 'name', e.target.value)}
                      />
                    </div>
                    <div className="pmeta" style={{ paddingLeft: 20 }}>
                      {m.kind}
                      {m.archived ? ' · archived' : ''}
                      {(() => {
                        const mine = spools.filter((sp) => sp.materialId === m.id && !sp.emptiedOn).map((sp) => sp.number).sort((a, b) => a - b)
                        return mine.length ? ` · open spool${mine.length === 1 ? '' : 's'} ${mine.map((n) => `#${n}`).join(' ')}` : ''
                      })()}
                    </div>
                  </td>
                  <td style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{m.unit}</td>
                  <td className="r">
                    <div style={{ fontFamily: 'var(--mono)' }}>{money(m.avgCostPerUnit)}</div>
                    <span
                      className="chip"
                      style={
                        m.costBasis !== 'estimate'
                          ? { color: 'var(--ok)', borderColor: 'color-mix(in srgb, var(--ok) 45%, transparent)' }
                          : { color: 'var(--warn)', borderColor: 'color-mix(in srgb, var(--warn) 45%, transparent)' }
                      }
                      title={
                        m.costBasis === 'purchases'
                          ? `Weighted across ${m.purchases} purchase${m.purchases === 1 ? '' : 's'} of ${m.purchasedQty.toLocaleString()}${m.unit} for ${money(m.purchasedSpend)}.`
                          : m.costBasis === 'confirmed'
                            ? 'You set this price yourself. Log purchases and Guma will measure it from what you actually paid.'
                            : 'Still the figure from setup. Change it here and Save, or log a purchase, and quotes stop calling it a guess.'
                      }
                    >
                      {m.costBasis === 'purchases' ? 'measured' : m.costBasis === 'confirmed' ? 'your price' : 'estimate'}
                    </span>
                  </td>
                  <td className="r">
                    <input
                      type="number"
                      step="0.001"
                      min="0"
                      value={m.costPerUnit}
                      style={{ width: 90, textAlign: 'right' }}
                      onChange={(e) => patch(m.id, 'costPerUnit', e.target.value)}
                    />
                  </td>
                  <td
                    className="r mono"
                    style={{ color: m.reorderAt > 0 && m.onHand <= m.reorderAt ? 'var(--warn)' : undefined }}
                    title="Moves by purchase, print and count. Weigh it under Stock to correct it."
                  >
                    {fmtQty(m.onHand, m.unit)}
                    <div>
                      <button
                        type="button"
                        className="linkbtn"
                        style={{ width: 'auto', fontSize: 11 }}
                        aria-label={`Add stock of ${m.name}`}
                        onClick={() => {
                          setStockMode('bought')
                          setStockingId(stockingId === m.id ? null : m.id)
                        }}
                      >
                        {stockingId === m.id ? 'close' : '+ add stock'}
                      </button>
                    </div>
                    {(() => {
                      const mine = holds.filter((h) => h.materialId === m.id && h.remaining > 0)
                      const held = mine.reduce((a, h) => a + h.remaining, 0)
                      if (!held) return null
                      return (
                        <div
                          className="pmeta"
                          data-testid={`held-${m.id}`}
                          title={mine.map((h) => `${h.ref} ${h.title}: ${Math.round(h.remaining)}${m.unit}`).join('\n')}
                        >
                          {fmtQty(held, m.unit)} set aside · {fmtQty(Math.max(0, m.onHand - held), m.unit)} free
                        </div>
                      )
                    })()}
                  </td>
                  <td className="r">
                    <input
                      type="number"
                      min="0"
                      value={m.reorderAt}
                      style={{ width: 80, textAlign: 'right' }}
                      onChange={(e) => patch(m.id, 'reorderAt', e.target.value)}
                    />
                  </td>
                  <td style={{ fontSize: 11, color: 'var(--txt-3)' }}>
                    {m.purchases === 0
                      ? 'none yet'
                      : `${m.purchases} · last ${m.lastPurchasedOn}`}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={(e) => {
                          // Keep this material's row where it is: opening
                          // one purchase log closes another, which changes
                          // the height of everything above.
                          holdRow(e.currentTarget.closest('tr'))
                          setOpenId(openId === m.id ? null : m.id)
                        }}
                      >
                        {openId === m.id ? 'Close' : 'History'}
                      </button>
                      <button
                        type="button"
                        className="btn sm primary"
                        disabled={savingId === m.id}
                        onClick={() => void saveRow(m)}
                      >
                        {savingId === m.id ? '…' : 'Save'}
                      </button>
                    </div>
                  </td>
                </tr>
                {stockingId === m.id && (
                  <tr>
                    <td colSpan={8} style={{ background: 'var(--panel-2)', padding: '12px 14px' }}>
                      <AddStock
                        shopId={ctx.shop.id}
                        actorId={ctx.profile.id}
                        material={m}
                        spoolNext={spoolNext}
                        initialMode={stockMode}
                        onDone={async (said) => {
                          setStocked(said)
                          setStockingId(null)
                          await reload()
                          onSaved()
                        }}
                      />
                    </td>
                  </tr>
                )}
                {openId === m.id && (
                  <tr>
                    <td colSpan={8} style={{ background: 'var(--panel-2)', padding: '12px 14px' }}>
                      <MaterialHistory
                        ctx={ctx}
                        material={m}
                        money={money}
                        onChanged={async () => {
                          await reload()
                          onSaved()
                        }}
                      />
                      <MaterialSpools
                        shopId={ctx.shop.id}
                        locale={ctx.shop.locale || osLocale()}
                        spools={spools.filter((sp) => sp.materialId === m.id)}
                        onChanged={async () => {
                          await reload()
                        }}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {stocked && (
        <div className="hint" role="status" style={{ color: 'var(--ok)', marginTop: 8 }}>
          {stocked}
        </div>
      )}
      {adding ? (
        <NewMaterial
          ctx={ctx}
          onCancel={() => setAdding(false)}
          onSaved={async () => {
            setAdding(false)
            await reload()
            onSaved()
          }}
        />
      ) : (
        <button type="button" className="btn" style={{ marginTop: 10 }} onClick={() => setAdding(true)}>
          Add a material
        </button>
      )}

    </>
  )
}

/** Grams read as kilos once there are enough of them; mL as litres. */
function fmtQty(qty: number, unit: 'g' | 'ml'): string {
  const a = Math.abs(qty)
  if (unit === 'g' && a >= 1000) return `${(qty / 1000).toFixed(2)} kg`
  if (unit === 'ml' && a >= 1000) return `${(qty / 1000).toFixed(2)} L`
  return `${Math.round(qty)} ${unit}`
}

/**
 * The purchases and the stock ledger, sharing which purchase is being
 * fixed: "fix" on a ledger line opens that purchase above, and a fix
 * reloads the ledger below.
 */
function MaterialHistory({
  ctx,
  material,
  money,
  onChanged,
}: {
  ctx: ShopContext
  material: MaterialRow
  money: (n: number) => string
  onChanged: () => Promise<void>
}) {
  const [fixId, setFixId] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const changed = async () => {
    setVersion((v) => v + 1)
    await onChanged()
  }
  return (
    <>
      <PurchaseLog ctx={ctx} material={material} money={money} fixId={fixId} setFixId={setFixId} version={version} onChanged={changed} />
      <StockPanel
        ctx={ctx}
        material={material}
        version={version}
        onFix={(id) => {
          setFixId(id)
          requestAnimationFrame(() => document.getElementById(`fix-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
        }}
        onChanged={changed}
      />
    </>
  )
}

/**
 * One material's stock: weigh it, and see every reason the number moved.
 *
 * The ledger is the point. A shop that sees "−412 g · Oʻahu" and "−380 g ·
 * Maui (failed)" next to "+1.00 kg · purchase" can answer where its
 * filament went without guessing, and a count that comes up 300 g short
 * says a print went unlogged or the slicer is optimistic -- both worth
 * knowing, and both invisible when a count simply overwrote the number.
 */
function StockPanel({
  ctx,
  material,
  version = 0,
  onFix,
  onChanged,
}: {
  ctx: ShopContext
  material: MaterialRow
  /** Bumped when a purchase above changes, to re-read the ledger. */
  version?: number
  /** Open a purchase for fixing. */
  onFix?: (purchaseId: string) => void
  onChanged: () => Promise<void>
}) {
  const [entries, setEntries] = useState<StockEntry[] | null>(null)
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)

  const load = () =>
    listMaterialLedger(ctx.shop.id, material.id)
      .then(setEntries)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material.id, version])

  async function count() {
    const n = Number(counted)
    if (!Number.isFinite(n) || n < 0 || counted.trim() === '') return
    setBusy(true)
    setError(null)
    try {
      const qty = n * 1000
      const { delta } = await recordStockCount(ctx.shop.id, material.id, ctx.profile.id, {
        countedOn: todayISO(),
        counted: qty,
        note: note.trim() || null,
      })
      setSaid(
        delta === 0
          ? 'Exactly what Guma expected.'
          : `${fmtQty(Math.abs(delta), material.unit)} ${delta < 0 ? 'less' : 'more'} than Guma expected — recorded, so the difference is on the history below.`,
      )
      setCounted('')
      setNote('')
      await onChanged()
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginTop: 14 }}>
      <h4 style={{ margin: '0 0 6px' }}>Weigh it</h4>
      <div className="btnrow" style={{ alignItems: 'flex-end' }}>
        <div className="fld" style={{ margin: 0, minWidth: 160 }}>
          <label className="lbl" htmlFor={`count-${material.id}`}>
            What is actually there
          </label>
          <BulkQty id={`count-${material.id}`} unit={material.unit} value={counted} onChange={setCounted} placeholder="0.45" />
        </div>
        <div className="fld" style={{ margin: 0, flex: 1, minWidth: 180 }}>
          <label className="lbl" htmlFor={`count-note-${material.id}`}>
            Note
          </label>
          <input
            id={`count-note-${material.id}`}
            value={note}
            placeholder="Weighed the open spools, minus the empty reels"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn sm primary"
          disabled={busy || counted.trim() === ''}
          onClick={() => void count()}
        >
          Record the count
        </button>
      </div>
      {said && (
        <div className="hint" style={{ color: 'var(--ok)' }}>
          {said}
        </div>
      )}
      {error && <div className="err">{error}</div>}

      <h4 style={{ margin: '14px 0 6px' }}>Where it went</h4>
      {!entries ? (
        <div className="hint">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="hint">Nothing yet — a purchase adds to the shelf, every print takes from it.</div>
      ) : (
        <div className="sheetwrap" style={{ maxHeight: 280 }}>
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th className="r">Change</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={`${e.kind}-${e.id}`}>
                  <td className="mono" style={{ fontSize: 11 }}>
                    {e.on || '—'}
                  </td>
                  <td>
                    {e.kind === 'purchase' && (
                      <>
                        Bought{e.note ? ` · ${e.note}` : ''}
                        {onFix && (
                          <button
                            type="button"
                            className="linkbtn"
                            style={{ width: 'auto', marginTop: 0, marginLeft: 8, display: 'inline', padding: 0, fontSize: 11 }}
                            title="Typed the amount or price wrong? Fix the purchase."
                            onClick={() => onFix(e.id)}
                          >
                            fix
                          </button>
                        )}
                      </>
                    )}
                    {e.kind === 'count' && (
                      <>
                        Counted {fmtQty(e.counted ?? 0, material.unit)}
                        {e.note ? ` · ${e.note}` : ''}
                      </>
                    )}
                    {e.kind === 'print' && (
                      <>
                        <Link to={`/project/${e.jobId}`}>
                          {e.jobRef} · {e.jobTitle}
                        </Link>
                        {e.outcome && e.outcome !== 'success' && (
                          <span style={{ color: 'var(--red)' }}>
                            {' '}
                            · {e.outcome}
                            {e.note ? ` — ${e.note}` : ''}
                          </span>
                        )}
                      </>
                    )}
                  </td>
                  <td
                    className="r mono"
                    style={{ color: e.qty < 0 ? 'var(--red)' : e.qty > 0 ? 'var(--ok)' : undefined }}
                  >
                    {e.qty > 0 ? '+' : ''}
                    {fmtQty(e.qty, material.unit)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/** One material's purchase history, and the form that adds to it. */
function PurchaseLog({
  ctx,
  material,
  money,
  fixId = null,
  setFixId = () => {},
  version = 0,
  onChanged,
}: {
  ctx: ShopContext
  material: MaterialRow
  money: (n: number) => string
  /** The purchase open for fixing, if any. */
  fixId?: string | null
  setFixId?: (id: string | null) => void
  version?: number
  onChanged: () => Promise<void>
}) {
  const [log, setLog] = useState<MaterialPurchaseRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Filament is bought by the kilo and priced by the gram. Rather than make
  // someone do that arithmetic (and get it wrong once, silently, forever),
  // the form takes whichever unit they are holding.
  const [qty, setQty] = useState('1')
  const [cost, setCost] = useState('')
  const [when, setWhen] = useState(todayISO)
  const [supplier, setSupplier] = useState('')
  const [note, setNote] = useState('')

  const load = () =>
    listMaterialPurchases(ctx.shop.id, material.id)
      .then(setLog)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material.id, version])

  const baseQty = toBase(qty)
  const unitCost = baseQty > 0 && Number(cost) > 0 ? Number(cost) / baseQty : null
  const valid = baseQty > 0 && Number(cost) >= 0 && cost.trim() !== ''

  async function add() {
    setBusy(true)
    setError(null)
    try {
      await recordMaterialPurchase(ctx.shop.id, material.id, ctx.profile.id, {
        purchasedOn: when,
        qty: baseQty,
        totalCost: Number(cost),
        supplier: supplier.trim() || null,
        note: note.trim() || null,
      })
      setCost('')
      setNote('')
      await load()
      await onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function fix(id: string, input: MaterialPurchaseInput) {
    setBusy(true)
    setError(null)
    try {
      await updateMaterialPurchase(ctx.shop.id, id, input)
      setFixId(null)
      await load()
      await onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setBusy(true)
    try {
      await deleteMaterialPurchase(ctx.shop.id, id)
      await load()
      await onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      {error && (
        <div className="alert" style={{ marginBottom: 8 }}>
          <span>{error}</span>
        </div>
      )}

      <div className="grid3">
        <div className="fld">
          <label className="lbl" htmlFor={`mp-qty-${material.id}`}>
            How much
          </label>
          <BulkQty id={`mp-qty-${material.id}`} unit={material.unit} value={qty} onChange={setQty} />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`mp-cost-${material.id}`}>
            What you paid, all in
          </label>
          <input
            id={`mp-cost-${material.id}`}
            type="number"
            min="0"
            step="0.01"
            value={cost}
            placeholder="Including shipping and tax"
            onChange={(e) => setCost(e.target.value)}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`mp-when-${material.id}`}>
            When
          </label>
          <input
            id={`mp-when-${material.id}`}
            type="date"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        </div>
      </div>
      <div className="grid2">
        <div className="fld">
          <label className="lbl" htmlFor={`mp-sup-${material.id}`}>
            Supplier
          </label>
          <input
            id={`mp-sup-${material.id}`}
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`mp-note-${material.id}`}>
            Note
          </label>
          <input
            id={`mp-note-${material.id}`}
            value={note}
            placeholder="Batch, color, sale price…"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      </div>
      <div className="btnrow" style={{ alignItems: 'center' }}>
        <button type="button" className="btn sm primary" disabled={busy || !valid} onClick={() => void add()}>
          Log this purchase
        </button>
        <span className="hint" style={{ marginTop: 0 }}>
          {unitCost
            ? `${money(unitCost)} per ${material.unit}. Currently costing at ${money(material.avgCostPerUnit)}.`
            : 'Include shipping and tax — that is what the material actually cost you to have in the building.'}
        </span>
      </div>

      <div className="updates" style={{ marginTop: 12 }}>
        {log === null ? (
          <div style={{ fontSize: 12, color: 'var(--txt-3)' }}>Loading…</div>
        ) : log.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--txt-3)' }}>
            Nothing logged yet, so quotes price this at the {money(material.costPerUnit)} typed at
            setup.
          </div>
        ) : (
          log.map((p) => (
            <div key={p.id} id={`fix-${p.id}`} className="histitem">
              <span style={{ fontFamily: 'var(--mono)' }}>{money(p.costPerUnit)}</span>
              <span style={{ color: 'var(--txt-2)' }}>
                per {material.unit} · {p.qty.toLocaleString()}
                {material.unit} for {money(p.totalCost)}
              </span>
              <span style={{ color: 'var(--txt-3)', fontSize: 11 }}>
                {p.purchasedOn}
                {p.supplier ? ` · ${p.supplier}` : ''}
                {p.recordedBy ? ` · ${p.recordedBy}` : ''}
              </span>
              <button
                type="button"
                className="linkbtn"
                style={{ marginLeft: 'auto', fontSize: 11 }}
                disabled={busy}
                title="Remove this purchase. Its quantity comes back off the stock count and the average re-weights."
                onClick={() => void remove(p.id)}
              >
                remove
              </button>
              <button
                type="button"
                className="linkbtn"
                style={{ fontSize: 11, width: 'auto' }}
                disabled={busy}
                aria-expanded={fixId === p.id}
                onClick={() => setFixId(fixId === p.id ? null : p.id)}
              >
                fix
              </button>
              {p.note && <div className="histnote">{p.note}</div>}
              {/* A kilo typed as a gram: a "spool" this small is almost
                  always that, and it prices every later quote wrong. */}
              {fixId !== p.id && looksLikeKiloAsGram(p) && (
                <div className="hint" style={{ color: 'var(--warn)', marginTop: 2 }} data-testid={`purchase-suspect-${p.id}`}>
                  {p.qty.toLocaleString()} {material.unit} for {money(p.totalCost)} is {money(p.costPerUnit)} a {material.unit}. Meant{' '}
                  {p.qty.toLocaleString()} {bulkUnit(material.unit)}?{' '}
                  <button
                    type="button"
                    className="linkbtn"
                    style={{ width: 'auto', marginTop: 0, display: 'inline', padding: 0 }}
                    disabled={busy}
                    onClick={() =>
                      void fix(p.id, {
                        purchasedOn: p.purchasedOn,
                        qty: p.qty * 1000,
                        totalCost: p.totalCost,
                        supplier: p.supplier,
                        note: p.note,
                      })
                    }
                  >
                    Make it {p.qty.toLocaleString()} {bulkUnit(material.unit)}
                  </button>
                </div>
              )}
              {fixId === p.id && (
                <FixPurchase
                  purchase={p}
                  unit={material.unit}
                  money={money}
                  busy={busy}
                  onCancel={() => setFixId(null)}
                  onSave={(input) => void fix(p.id, input)}
                />
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** A filament purchase under 50 g, or resin under 50 mL: nobody buys a
 *  spool that small, so it is a kilo typed as a gram. */
function looksLikeKiloAsGram(p: { qty: number }): boolean {
  return p.qty > 0 && p.qty < 50
}

/** Fix a purchase in place: the amount in kg (L), the price, date, note. */
function FixPurchase({
  purchase,
  unit,
  money,
  busy,
  onCancel,
  onSave,
}: {
  purchase: MaterialPurchaseRow
  unit: 'g' | 'ml'
  money: (n: number) => string
  busy: boolean
  onCancel: () => void
  onSave: (input: MaterialPurchaseInput) => void
}) {
  const [qty, setQty] = useState(String(purchase.qty / 1000))
  const [cost, setCost] = useState(String(purchase.totalCost))
  const [when, setWhen] = useState(purchase.purchasedOn)
  const [note, setNote] = useState(purchase.note ?? '')
  const base = toBase(qty)
  const ok = Number.isFinite(base) && base > 0 && cost.trim() !== '' && Number(cost) >= 0 && !!when
  return (
    <div className="pane" style={{ marginTop: 6, width: '100%' }}>
      <div className="btnrow" style={{ alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
        <div className="fld" style={{ margin: 0 }}>
          <label className="lbl" htmlFor={`fx-qty-${purchase.id}`}>How much</label>
          <BulkQty id={`fx-qty-${purchase.id}`} unit={unit} value={qty} onChange={setQty} />
        </div>
        <div className="fld" style={{ margin: 0 }}>
          <label className="lbl" htmlFor={`fx-cost-${purchase.id}`}>Paid, all in</label>
          <input id={`fx-cost-${purchase.id}`} type="number" min="0" step="0.01" value={cost} style={{ width: 100 }} onChange={(e) => setCost(e.target.value)} />
        </div>
        <div className="fld" style={{ margin: 0 }}>
          <label className="lbl" htmlFor={`fx-when-${purchase.id}`}>When</label>
          <input id={`fx-when-${purchase.id}`} type="date" value={when} onChange={(e) => setWhen(e.target.value)} />
        </div>
        <div className="fld" style={{ margin: 0, flex: 1, minWidth: 140 }}>
          <label className="lbl" htmlFor={`fx-note-${purchase.id}`}>Note</label>
          <input id={`fx-note-${purchase.id}`} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button
          type="button"
          className="btn sm primary"
          disabled={busy || !ok}
          onClick={() => onSave({ purchasedOn: when, qty: base, totalCost: Number(cost), supplier: purchase.supplier, note: note.trim() || null })}
        >
          Save the fix
        </button>
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div className="hint" style={{ marginTop: 4 }}>
        {ok ? `${money(Number(cost) / base)} per ${unit}. ` : ''}On hand moves by the difference, and what this material costs re-weighs.
      </div>
    </div>
  )
}

function NewMaterial({
  ctx,
  onCancel,
  onSaved,
}: {
  ctx: ShopContext
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState({
    name: '',
    kind: 'filament',
    swatch: '#6E8298',
    unit: 'g' as 'g' | 'ml',
    costPerUnit: 0,
    sellOverride: null as number | null,
    onHand: 0,
    reorderAt: 0,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** What is on the shelf today, in kg/L by default -- the way it is bought. */
  const [have, setHave] = useState('')

  return (
    <div className="pane" style={{ marginTop: 10 }}>
      <h3>Add a material</h3>
      {error && (
        <div className="alert" style={{ marginBottom: 8 }}>
          <span>{error}</span>
        </div>
      )}
      <div className="grid3">
        <div className="fld">
          <label className="lbl" htmlFor="nm-name">
            Name
          </label>
          <input
            id="nm-name"
            value={draft.name}
            placeholder="PLA matte black"
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="nm-kind">
            Kind
          </label>
          <input
            id="nm-kind"
            value={draft.kind}
            onChange={(e) => setDraft((d) => ({ ...d, kind: e.target.value }))}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="nm-unit">
            Sold and sliced by
          </label>
          <select
            id="nm-unit"
            value={draft.unit}
            onChange={(e) => setDraft((d) => ({ ...d, unit: e.target.value as 'g' | 'ml' }))}
          >
            <option value="g">grams</option>
            <option value="ml">millilitres</option>
          </select>
        </div>
      </div>
      <div className="grid3">
        <div className="fld">
          <label className="lbl" htmlFor="nm-cost">
            Cost per {draft.unit}, for now
          </label>
          <input
            id="nm-cost"
            type="number"
            step="0.001"
            min="0"
            value={draft.costPerUnit}
            onChange={(e) => setDraft((d) => ({ ...d, costPerUnit: Number(e.target.value) || 0 }))}
          />
          <div className="hint">A starting guess. Log a purchase and this stops mattering.</div>
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="nm-have">
            On the shelf now
          </label>
          <BulkQty id="nm-have" unit={draft.unit} value={have} onChange={setHave} placeholder="0" />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="nm-reorder">
            Tell me to reorder below
          </label>
          <input
            id="nm-reorder"
            type="number"
            min="0"
            value={draft.reorderAt}
            onChange={(e) => setDraft((d) => ({ ...d, reorderAt: Number(e.target.value) || 0 }))}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="nm-swatch">
            Color
          </label>
          <input
            id="nm-swatch"
            type="color"
            value={draft.swatch}
            onChange={(e) => setDraft((d) => ({ ...d, swatch: e.target.value }))}
          />
        </div>
      </div>
      <div className="btnrow">
        <button
          type="button"
          className="btn primary"
          disabled={busy || !draft.name.trim()}
          onClick={() => {
            setBusy(true)
            setError(null)
            saveMaterial(ctx.shop.id, {
              ...draft,
              onHand: Math.max(0, toBase(have) || 0),
            })
              .then(() => onSaved())
              .catch((e) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setBusy(false))
          }}
        >
          {busy ? 'Saving…' : 'Add it'}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/**
 * What it costs you to run.
 *
 * Four numbers, on one screen, because they answer one question: is Guma's
 * cost figure the truth or a fraction of it? They used to be one number
 * buried under Identity and three that were never asked at all, and a shop
 * reading "you keep $412" had no way to know that its rent and its failed
 * plates had been counted as zero.
 *
 * Every field may be left blank, and blank is not zero. A blank says "not
 * supplied", the cost panel on a quote names it and says the total is
 * incomplete, and nothing is ever guessed on the shop's behalf — the same
 * rule that governs every rate in this app.
 */
function CostsPane({ ctx, onSaved }: { ctx: ShopContext; onSaved: () => void }) {
  const shop = ctx.shop
  const [draft, setDraft] = useState<ShopCostsInput>({
    electricity_rate_kwh: shop.electricity_rate_kwh,
    overhead_monthly: shop.overhead_monthly,
    productive_hours_month: shop.productive_hours_month,
    failure_pct: shop.failure_pct,
  })
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sym = currencySymbol(shop.currency, shop.locale) || ''
  const { money } = useMemo(
    () => makeMoney(shop.currency || osCurrency(), shop.locale || osLocale()),
    [shop.currency, shop.locale],
  )

  const num = (k: keyof ShopCostsInput) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value
    setDraft((d: ShopCostsInput) => ({ ...d, [k]: v.trim() === '' ? null : Number(v) }))
    setDirty(true)
  }

  const perHour =
    draft.overhead_monthly != null &&
    draft.productive_hours_month != null &&
    draft.productive_hours_month > 0
      ? draft.overhead_monthly / draft.productive_hours_month
      : null

  const missing = [
    draft.electricity_rate_kwh == null && 'your electricity rate',
    perHour == null && 'your overhead',
    draft.failure_pct == null && 'a failure allowance',
  ].filter(Boolean) as string[]

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await saveShopCosts(shop.id, draft)
      setDirty(false)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ maxWidth: 640 }}>
      {error && (
        <div className="alert" style={{ marginBottom: 12 }}>
          <span>{error}</span>
        </div>
      )}

      {missing.length > 0 && (
        <div className="notice" style={{ marginBottom: 14 }}>
          <span>
            <b>Guma is understating what your prints cost.</b> Without {missing.join(', ')}, those
            lines are counted as nothing at all — so every margin you see is better than the real
            one. None of these is required, and none of them changes what a client is charged. They
            change what you know.
          </span>
        </div>
      )}

      <div className="pane" style={{ margin: 0 }}>
        <h3>Power</h3>
        <div className="fld">
          <label className="lbl" htmlFor="c-kwh">
            Your electricity rate, {sym || 'per'}/kWh
          </label>
          <input
            id="c-kwh"
            type="number"
            step="0.0001"
            min="0"
            value={draft.electricity_rate_kwh ?? ''}
            onChange={num('electricity_rate_kwh')}
            placeholder="off your utility bill"
          />
          <div className="hint">
            Never looked up or assumed — rates vary by utility, not just by region. Paired with each
            printer's wattage (Machines tab) this prices the real power a job draws instead of
            treating machine time as break-even.
          </div>
        </div>
      </div>

      <div className="pane" style={{ margin: '12px 0 0' }}>
        <h3>Overhead</h3>
        <p style={{ fontSize: 13, color: 'var(--txt-2)', margin: '0 0 12px', maxWidth: '62ch' }}>
          What you pay every month whether or not a machine is running: rent, insurance, software
          subscriptions, internet, the building's own power. It comes out of job margin, so a job
          that does not carry its share of it is quietly losing you money.
        </p>
        <div className="grid2">
          <div className="fld">
            <label className="lbl" htmlFor="c-oh">
              Monthly overhead{sym ? `, ${sym}` : ''}
            </label>
            <input
              id="c-oh"
              type="number"
              step="1"
              min="0"
              value={draft.overhead_monthly ?? ''}
              onChange={num('overhead_monthly')}
              placeholder="add up one month's fixed bills"
            />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="c-hrs">
              Productive machine-hours a month
            </label>
            <input
              id="c-hrs"
              type="number"
              step="1"
              min="0"
              value={draft.productive_hours_month ?? ''}
              onChange={num('productive_hours_month')}
              placeholder="hours you actually bill"
            />
            <div className="hint">
              Hours your machines run on work you are paid for — not hours in the month, and not
              hours they are switched on. A guess you would defend is fine.
            </div>
          </div>
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          {perHour != null ? (
            <>
              That is <b>{money(perHour)} per machine-hour</b> carried by every job. A 21-hour print
              picks up {money(perHour * 21)} of it.
            </>
          ) : (
            'Fill in both and Guma will show you what each machine-hour has to carry.'
          )}
        </div>
      </div>

      <div className="pane" style={{ margin: '12px 0 0' }}>
        <h3>Plates that fail</h3>
        <p style={{ fontSize: 13, color: 'var(--txt-2)', margin: '0 0 12px', maxWidth: '62ch' }}>
          Prints warp, clog, shift and lose power. A failed plate burns its material and its machine
          hours twice and earns once. This is the share of machine-side cost you expect to lose that
          way — and it is the line most shops leave out, which is why their margin looks better on
          paper than in the bank.
        </p>
        <div className="fld">
          <label className="lbl" htmlFor="c-fail">
            Failure allowance, %
          </label>
          <input
            id="c-fail"
            type="number"
            step="0.5"
            min="0"
            max="100"
            value={draft.failure_pct ?? ''}
            onChange={num('failure_pct')}
            placeholder="from your own logged runs"
          />
          <div className="hint">
            Guma ships no figure for this, because yours is the only one worth costing against — log
            your failed runs on their projects for a month and this becomes something you know
            rather than something you picked. It is applied to material, power, wear and overhead,
            not to your design hours: a failed plate does not make you model the part again.
          </div>
        </div>
        <div className="notice" style={{ marginTop: 10 }}>
          <span>
            This never changes what a client is charged. It changes what you know you are earning.
            If your margin looks thin once failures are counted, raise a rate deliberately — rather
            than finding out later that every quote had quietly grown.
          </span>
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <button type="button" className="btn primary" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}


/**
 * Which set of books this install is open on, and how to see a first run
 * without losing one.
 *
 * Guma's data lives in guma.db in the app-data directory, outside the repo
 * and outside the build output, so rebuilding or reinstalling never touches
 * it. That is the right behaviour and it creates the problem this pane
 * solves: there is no way to see what a new shop sees -- the empty state,
 * the setup wizard, the welcome -- without destroying your own.
 *
 * So the demo is a SECOND database file beside the real one. Switching is
 * not a mode flag on one set of records; nothing done in the demo can reach
 * the real shop, because they are different files.
 */
function WorkspacePane({ ctx }: { ctx: ShopContext }) {
  const demo = isDemo()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [seeded, setSeeded] = useState<string | null>(null)

  /**
   * Fill the demo with a worked example.
   *
   * Only offered inside the demo, and seedSample refuses anywhere else --
   * sample records in a real shop's books are indistinguishable from work
   * and move every figure the shop decides from.
   */
  async function fill() {
    setBusy(true)
    setError(null)
    try {
      const { seedSample } = await import('../lib/sample')
      const res = await seedSample(ctx)
      setSeeded(res.note)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function reset() {
    setBusy(true)
    setError(null)
    try {
      await resetWorkspace()
      location.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <div className="pane">
      <div className="sechead">
        <h4>{demo ? 'You are in the demo shop' : 'You are in your shop'}</h4>
        <span className={`secstat ${demo ? 'warn' : 'ok'}`}>
          {demo ? 'guma-demo.db' : 'guma.db'}
        </span>
      </div>

      <div className="hint" style={{ marginTop: 0 }}>
        {demo ? (
          <>
            Nothing here touches your real shop — the demo is a separate database file. Emptying
            it gives you a first run: no shop, the setup wizard, the welcome. Exactly what
            someone downloading Guma sees.
          </>
        ) : (
          <>
            Your records live in <code>guma.db</code>, outside the app itself, so updating or
            reinstalling Guma never touches them. To see what a new shop sees without giving up
            your own, open the demo — it is a separate file, and your shop is waiting when you
            come back.
          </>
        )}
      </div>

      <div className="btnrow" style={{ marginTop: 12 }}>
        {demo ? (
          <>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={() => switchWorkspace('shop')}
            >
              Back to my shop
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void fill()}>
              {busy ? 'Filling…' : 'Fill it with a worked example'}
            </button>
            {confirming ? (
              <>
                <button type="button" className="btn sm danger" disabled={busy} onClick={reset}>
                  {busy ? 'Emptying…' : 'Yes, empty the demo'}
                </button>
                <button type="button" className="btn sm" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className="btn sm" onClick={() => setConfirming(true)}>
                Start the demo over
              </button>
            )}
          </>
        ) : (
          <button type="button" className="btn sm" onClick={() => switchWorkspace('demo')}>
            Open the demo shop
          </button>
        )}
      </div>

      {seeded && (
        <div className="hint" style={{ marginTop: 8, color: 'var(--ok)' }}>
          {seeded} Open Projects → In-house to walk them.
        </div>
      )}

      {confirming && demo && (
        <div className="hint" style={{ marginTop: 8 }}>
          This empties the demo database. It cannot be undone — and it cannot reach your real
          shop, which is a different file.
        </div>
      )}

      {error && (
        <div className="err" style={{ marginTop: 10 }}>
          {error}
        </div>
      )}
    </div>
  )
}

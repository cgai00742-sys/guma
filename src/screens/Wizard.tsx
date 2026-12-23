/**
 * Setting a shop up, one question at a time.
 *
 * The script lives in src/lib/wizard.ts. This file only renders it, which
 * is the point: what Guma asks should be editable without reading a screen
 * component, and the order should be a list rather than a control flow.
 *
 * WHY THIS REPLACED THE OLD SETUP. The three-step wizard created a shop row
 * and stopped, leaving most of what decides a margin blank, and there was
 * no way back into it -- setup that exists only before the shop does. The
 * program then looked like it was working, because quotes came out and
 * totals added up, while pricing machine time at break-even.
 *
 * THE SHOP IS CREATED ON THE FIRST ANSWER. Not at the end. Somebody who
 * names their shop and closes the window has a shop called that, and comes
 * back to question two. The old version assembled one payload at the end,
 * so quitting early lost everything -- which is the failure mode of every
 * long form ever written.
 *
 * NOTHING IS PRE-FILLED WITH A GUESS. Suggestions appear BESIDE the box --
 * the state's published power rate, the wear per hour implied by what the
 * machine cost -- with a button that fills it. Accepting your own division
 * is not accepting a recommendation, and a field left blank is a question
 * still open rather than an answer nobody checked.
 */
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  createInHouseJob,
  setJobByFamily,
  listChannels,
  saveChannel,
  saveMaterial,
  savePrinter,
  saveRateCard,
  saveShopIdentity,
  saveShopQuoteTerms,
  saveSellBranch,
  setupShop,
  type ShopContext,
} from '../lib/data'
import {
  answersFrom,
  questionsFor,
  partOne,
  partOneDone,
  type Answers,
  type Field,
  type Question,
} from '../lib/wizard'
import { planFor } from '../lib/setupPlan'
import { makeMoney } from '../lib/pricing'
import { currencySymbol, osCurrency, osLocale, regionOf } from '../lib/locale'
import { powerRateFor, US_AVERAGE_CENTS } from '../lib/power'
import { ETSY_US } from '../lib/selling'
import { wearPerHour, rateImplies } from '../lib/derive'
import { US_STATES, taxHintFor } from '../lib/taxHelp'
import { benchmarksFor } from '../lib/benchmarks'
import FieldGuide, { benchmarkGroup, makeBenchmarkFormatter, type GuideGroup } from '../components/FieldGuide'

/**
 * The places a shop sells, and what each one is known to take.
 *
 * Only Etsy carries a fee here, because Etsy publishes one and it is a
 * fact rather than a guess: 6.5% transaction, 3% + $0.25 processing and
 * $0.20 to list -- about a tenth of a $50 sale and nearly a fifth of a $5
 * one. The rest are created at zero on purpose. A market stall charges for
 * the table, not a slice of each sale; a shop's own site could be on any
 * processor. Inventing a number for those would be Guma quietly deciding
 * what somebody's business costs, which it does nowhere else. The Shelf
 * shows a channel taking nothing and says what that does to the figures.
 */
const CHANNELS = [
  { value: 'etsy', label: 'Etsy', feePct: ETSY_US.feePct, feeFlat: ETSY_US.feeFlat },
  { value: 'market', label: 'Markets and fairs', feePct: 0, feeFlat: 0 },
  { value: 'direct', label: 'Direct / word of mouth', feePct: 0, feeFlat: 0 },
  { value: 'site', label: 'My own site', feePct: 0, feeFlat: 0 },
  { value: 'wholesale', label: 'Wholesale', feePct: 0, feeFlat: 0 },
]

type Tech = 'fdm' | 'resin' | 'composite' | 'sls'
const TECHS: Tech[] = ['fdm', 'resin', 'composite', 'sls']

const num = (v: string) => (v.trim() === '' ? 0 : Number(v))
const orNull = (v: string) => (v.trim() === '' ? null : Number(v))

export default function Wizard({
  ctx,
  fullName,
  onSaved,
  onDefer,
  onLeave,
}: {
  /** Null on a brand-new install: the shop does not exist yet. */
  ctx: ShopContext | null
  fullName: string
  onSaved: () => void
  /** Leaving without finishing. Absent when there is no app to fall back to. */
  onDefer?: () => void
  /**
   * Leaving for somewhere specific: the first job, the dashboard.
   *
   * The wizard used to call navigate() itself. That changes the URL -- and
   * when App is rendering the wizard IN PLACE of the routes, which it does
   * on first run, nothing on screen moves. "Log my first job" created the
   * job and then sat there; "finish setup" did nothing. Leaving has to tell
   * App to stop showing the wizard, so App owns it.
   */
  onLeave?: (to: string) => void
}) {
  const navigate = useNavigate()
  const [answers, setAnswers] = useState<Answers>(() => (ctx ? answersFrom(ctx) : {}))
  const [at, setAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [shopId, setShopId] = useState<string | null>(ctx?.shop.id ?? null)
  const [finished, setFinished] = useState(false)
  /** Everything that applies has been through, part two included. The
   *  landing after THAT is a different screen from the one after part one
   *  -- showing the same "that is enough to start" again was what made the
   *  end of setup look like nothing had happened. */
  const [allDone, setAllDone] = useState(false)

  /** Go somewhere, and stop being the wizard on the way. */
  function leave(to: string) {
    if (onLeave) onLeave(to)
    else navigate(to)
  }

  // Resume where the shop actually left off, once, on entry.
  useEffect(() => {
    if (!ctx) return
    const list = questionsFor(answersFrom(ctx))
    const idx = list.findIndex(
      (q) => !q.optional && q.fields.some((f) => (answersFrom(ctx)[f.key] ?? '').trim() === ''),
    )
    // Nothing left that applies: open on the "setup is finished" landing
    // rather than back at question one with every answer filled in, which
    // read as being asked everything again.
    if (idx === -1) {
      setAllDone(true)
      setFinished(true)
    } else setAt(idx)
    // Deliberately only on mount: re-running this while somebody is typing
    // would yank them back to an earlier question mid-answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const list = useMemo(() => questionsFor(answers), [answers])
  const q: Question | undefined = list[at]

  const currency = ctx?.shop.currency || osCurrency()
  const locale = ctx?.shop.locale || osLocale()
  const { money } = useMemo(() => makeMoney(currency, locale), [currency, locale])
  const fmtBench = useMemo(() => makeBenchmarkFormatter(money), [money])
  const sym = currencySymbol(currency, locale) || ''
  const isUS = useMemo(() => regionOf(osLocale()) === 'US', [])

  const set = (key: string, v: string) => setAnswers((a) => ({ ...a, [key]: v }))
  const val = (key: string) => answers[key] ?? ''

  const answered = q ? q.fields.every((f) => val(f.key).trim() !== '') : false

  /* ---- what Guma can work out from the answer on screen ---------------- */
  const statePower = powerRateFor(val('state'))
  const wear = wearPerHour({ price: val('pPrice'), lifetimeHours: val('pLife') })
  const implied = rateImplies(val('designHourly'))
  const taxHint = useMemo(() => taxHintFor(val('state')), [answers.state])

  function guideFor(id: string): (GuideGroup | null | false)[] {
    switch (id) {
      case 'power':
        return [
          statePower && {
            tag: 'Published',
            rows: [
              { label: `${val('state')}, commercial average`, value: `${sym}${statePower.perKwh.toFixed(4)}` },
              { label: 'US average', value: `${sym}${(US_AVERAGE_CENTS / 100).toFixed(4)}` },
            ],
            note:
              statePower.timesAverage >= 1.5
                ? `Power there runs about ${statePower.timesAverage.toFixed(1)}× the national average, so a guess would be an expensive one.`
                : 'An average, not your bill. Replace it when you have one to hand.',
            cite: `${statePower.sourceShort} ${statePower.asOf}`,
            action: { label: `Use ${statePower.perKwh.toFixed(4)}`, onClick: () => set('kwh', statePower.perKwh.toFixed(4)) },
          },
        ]
      case 'wear':
        return [
          wear && {
            tag: 'Yours',
            own: true,
            rows: [{ label: 'Wear per hour', value: money(wear.perHour) }],
            note: 'What it cost, divided by the hours you expect out of it.',
          },
          benchmarkGroup(benchmarksFor('wearHourly', currency), fmtBench),
        ]
      case 'material':
        return [benchmarkGroup(benchmarksFor('materialPerKg', currency), fmtBench)]
      case 'rate':
        return [
          implied && {
            tag: 'Yours',
            own: true,
            rows: [
              { label: `A day (${implied.dayHours} h)`, value: money(implied.perDay) },
              { label: `A year (${implied.billableHoursPerWeek} billable h/wk)`, value: money(implied.perYear) },
            ],
          },
          benchmarkGroup(benchmarksFor('designHourly', currency), fmtBench),
        ]
      case 'finishing':
        return [
          num(val('designHourly')) > 0 && {
            tag: 'Yours',
            own: true,
            rows: [{ label: '70% of your design rate', value: money(num(val('designHourly')) * 0.7) }],
            note: 'Where most shops start.',
            action: {
              label: 'Use it',
              onClick: () => set('finishingHourly', String(Math.round(num(val('designHourly')) * 0.7 * 100) / 100)),
            },
          },
        ]
      case 'tax':
        return [
          taxHint && {
            tag: val('state'),
            own: true,
            rows: [],
            note: taxHint.note,
            action: { label: `Call it “${taxHint.label}”`, onClick: () => set('taxLabel', taxHint.label) },
          },
        ]
      case 'deposit':
        return [benchmarkGroup(benchmarksFor('depositPct', currency), fmtBench)]
      case 'minimum':
        return [benchmarkGroup(benchmarksFor('minimumOrder', currency), fmtBench)]
      case 'markup':
        return [benchmarkGroup(benchmarksFor('markup', currency), fmtBench)]
      default:
        return []
    }
  }

  /* ---- saving ---------------------------------------------------------- */

  /** Create the shop the moment it has a name, so nothing after this is
   *  lost by closing the window. */
  async function ensureShop(): Promise<string> {
    if (shopId) return shopId
    const id = await setupShop({
      shop: { name: val('name').trim(), currency, locale },
      rates: {},
      printer: null,
      materials: [],
      fullName,
    })
    setShopId(id)
    return id
  }

  async function saveCurrent(): Promise<void> {
    if (!q) return
    const id = await ensureShop()
    const shop = ctx?.shop

    if (q.id === 'where' || q.id === 'power' || q.id === 'name' || q.id === 'contact') {
      await saveShopIdentity(id, {
        name: val('name').trim() || shop?.name || 'My shop',
        legal_name: shop?.legal_name ?? '',
        // Each of these reads the answer first and the stored value second:
        // saving one question must never blank another's answer. The first
        // version of this sent shop.email for every save, which was fine
        // only because nothing ever asked for an email.
        address: val('address').trim() || shop?.address || '',
        state: val('state') || shop?.state || '',
        email: val('email').trim() || shop?.email || '',
        phone: val('phone').trim() || shop?.phone || '',
        license_no: shop?.license_no ?? '',
        electricity_rate_kwh: orNull(val('kwh')) ?? shop?.electricity_rate_kwh ?? null,
        currency,
        locale,
        paper: shop?.paper ?? '',
      })
    }

    if (q.id === 'machine' || q.id === 'wear' || q.id === 'watts') {
      const existing = ctx?.printerRows.find((p) => !p.archived)
      await savePrinter(id, {
        // PrinterInput makes id OPTIONAL, not nullable: a new machine omits
        // it. Passing null asks the backend to update the row with id null.
        ...(existing ? { id: existing.id } : {}),
        name: val('pName').trim() || existing?.name || 'Bay 1',
        model: existing?.model ?? '',
        // The select only ever offers these four, but the answer travels as
        // a string, so it is narrowed here rather than asserted.
        tech: (TECHS.includes(val('pTech') as Tech) ? val('pTech') : existing?.tech ?? 'fdm') as Tech,
        rate_hourly: Number(existing?.rate_hourly ?? 0),
        wear_hourly: wear
          ? Math.round(wear.perHour * 10000) / 10000
          : Number(existing?.wear_hourly ?? 0),
        watts: orNull(val('pWatts')) ?? existing?.watts ?? null,
      })
    }

    if (q.id === 'material' && num(val('mPerKg')) > 0) {
      const existing = ctx?.materials[0]
      // MaterialInput is camelCase -- costPerUnit, not cost_per_unit. The
      // snake_case version compiled only because of an `as never` cast, sent
      // undefined into a NOT NULL column, and failed at the database:
      //   NOT NULL constraint failed: materials.cost_per_unit
      // Every cast in this function is gone for that reason.
      await saveMaterial(id, {
        ...(existing ? { id: existing.id } : {}),
        name: val('mName').trim() || 'PLA',
        kind: val('mName').trim() || 'PLA',
        swatch: '#5A6B7C',
        unit: 'g',
        // Stored per gram; the question asks per kilo because that is how
        // filament is bought.
        costPerUnit: num(val('mPerKg')) / 1000,
        sellOverride: null,
        // Null = leave the stock alone on an edit, nothing on hand for a new
        // one. This used to be 0, and "a material edited here keeps whatever
        // it had" was a comment, not a fact: re-answering this question
        // wiped the shelf count every time.
        onHand: existing ? null : 0,
        reorderAt: existing ? null : 0,
      })
    }

    if (['rate', 'finishing', 'deposit', 'minimum', 'markup'].includes(q.id) && ctx) {
      await saveRateCard(id, {
        ...ctx.rateCard,
        design_hourly: num(val('designHourly')) || Number(ctx.rateCard.design_hourly),
        finishing_hourly: num(val('finishingHourly')) || Number(ctx.rateCard.finishing_hourly),
        deposit_pct: num(val('depositPct')) || Number(ctx.rateCard.deposit_pct),
        minimum_order: num(val('minimumOrder')) || Number(ctx.rateCard.minimum_order),
        material_markup: num(val('markup')) || Number(ctx.rateCard.material_markup),
      })
    }

    // The wizard asked where they sell and then threw the answer away.
    // Creating the channels here is what makes "you keep $X" possible on
    // the very first sale rather than after somebody finds a settings page.
    if (q.id === 'channels') {
      const picked = val('channels').split(',').filter(Boolean)
      if (picked.length > 0) {
        const existing = await listChannels(id)
        for (const value of picked) {
          const spec = CHANNELS.find((c) => c.value === value)
          if (!spec) continue
          // Re-entering the wizard must not create a second Etsy, and must
          // not reset a fee the shop has since corrected.
          if (existing.some((c) => c.name === spec.label)) continue
          await saveChannel(id, { name: spec.label, feePct: spec.feePct, feeFlat: spec.feeFlat })
        }
      }
    }

    // How the shop gets paid. Asked, used to choose the questions after
    // it, and until 0023 thrown away -- so every return to setup opened on
    // it again and the questions hanging off it vanished.
    if (q.id === 'branch' && ['clients', 'selling', 'both'].includes(val('branch'))) {
      await saveSellBranch(id, val('branch') as 'clients' | 'selling' | 'both')
    }

    if (q.id === 'tax' && ctx) {
      await saveShopQuoteTerms(id, {
        tax_label: val('taxLabel').trim() || ctx.shop.tax_label,
        tax_pct: num(val('taxPct')),
        quote_valid_days: Number(ctx.shop.quote_valid_days ?? 30),
        lead_days: Number(ctx.shop.lead_days ?? 10),
        terms_text: ctx.shop.terms_text ?? '',
        revision_policy: ctx.shop.revision_policy ?? '',
        payment_info: (ctx.shop as never as { payment_info?: string }).payment_info ?? '',
      })
    }

    onSaved()
  }

  async function next() {
    setBusy(true)
    setError(null)
    try {
      await saveCurrent()
      // Part one ends with a landing, not with question eight -- and it
      // ends there whether or not every question was answered. Somebody who
      // skipped the electricity rate because the bill is in a drawer
      // somewhere still deserves the "here is what you can do now" screen
      // rather than being walked silently into part two.
      if (q && q.id === partOne()[partOne().length - 1].id) {
        setFinished(true)
      } else if (at < list.length - 1) {
        setAt(at + 1)
      } else {
        setAllDone(true)
        setFinished(true)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function startFirstJob() {
    if (!shopId) return
    setBusy(true)
    try {
      const jobId = await createInHouseJob(shopId, { title: 'First job', brief: null })
      await setJobByFamily(shopId, jobId, false)
      onSaved()
      leave(`/project/${jobId}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  /* ---- the landing between part one and part two ----------------------- */
  /** Part-one questions left blank. Named rather than counted, so the
   *  landing can say which ones instead of just how many. */
  const skipped = partOne().filter((x) => x.fields.some((f) => val(f.key).trim() === ''))

  if (finished) {
    // What the notice on the dashboard still counts. Skipped optional
    // questions land here, and "Setup is finished" over the top of a notice
    // that says otherwise is the two halves of Guma disagreeing (CG, 21 Dec).
    const left = allDone && ctx ? planFor({ ...ctx, materials: ctx.materials as never }).gaps : []
    const inPartTwo = list.some((x) => x.part === 2)
    return (
      <div className="wrap" style={{ paddingTop: 48, maxWidth: 560 }}>
        <div className="pane">
          <h2 style={{ marginBottom: 4 }}>
            {allDone
              ? left.length > 0
                ? 'Almost finished.'
                : 'Setup is finished.'
              : partOneDone(answers)
                ? 'That is enough to start.'
                : 'Picked up where you left it.'}
          </h2>
          <div style={{ fontSize: 13, lineHeight: '19px', color: 'var(--txt-2)', marginTop: 8 }}>
            {left.length > 0 ? (
              <>You skipped {left.length === 1 ? 'one thing' : `${left.length} things`}. Click to fill it in:</>
            ) : allDone ? (
              <>
                You have been through everything that applies to how you work. Every answer can be
                changed under Shop settings — nothing here is locked in.
              </>
            ) : partOneDone(answers) ? (
              <>
                Guma can now tell you what a job costs you — material, machine, wear and your own
                hours. Log something you are working on and it will show you the number.
              </>
            ) : (
              <>
                You skipped {skipped.length} question{skipped.length === 1 ? '' : 's'}, so some of
                what a job costs will read low until they are answered. Nothing is lost — come back
                from the banner on Projects when you have the numbers.
              </>
            )}
          </div>
          {left.length > 0 && (
            <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 13 }}>
              {left.map((g) => (
                <li key={g.label}>
                  {/* A button, not a Link: leaving has to tell App too. */}
                  <button
                    type="button"
                    className="addnote"
                    style={{ fontSize: 13 }}
                    onClick={() => {
                      if (g.to !== '/setup-guide') return leave(g.to)
                      setAt(Math.max(0, list.findIndex((x) => x.id === 'branch')))
                      setAllDone(false)
                      setFinished(false)
                    }}
                  >
                    {g.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!partOneDone(answers) && (
            <div className="guide" style={{ marginTop: 12 }}>
              <div className="guide-g">
                <div className="guide-h"><span className="guide-tag alt">Still open</span></div>
                <div className="guide-note">
                  {skipped.map((x) => x.ask.replace(/\?$/, '')).join(' · ')}
                </div>
              </div>
            </div>
          )}
          {error && <div className="alert" style={{ marginTop: 12 }}><span>{error}</span></div>}
          {/* Three ways out, and every one of them goes somewhere. They
              used to call navigate() from inside a wizard App was rendering
              in place of the routes -- so the URL changed and the screen did
              not. "Finish setup did nothing" was exactly that. */}
          <div style={{ display: 'flex', gap: 8, marginTop: 20, flexWrap: 'wrap' }}>
            {allDone ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => leave('/dashboard')}
                disabled={busy}
              >
                Go to my dashboard
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={startFirstJob} disabled={busy}>
                {busy ? 'Starting…' : 'Log my first job'}
              </button>
            )}
            {allDone && (
              <button type="button" className="btn" onClick={startFirstJob} disabled={busy}>
                {busy ? 'Starting…' : 'Log my first job'}
              </button>
            )}
            {!allDone && inPartTwo && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setFinished(false)
                  setAt(partOne().length)
                }}
                disabled={busy}
              >
                Keep setting up
              </button>
            )}
            {!allDone && (onLeave || onDefer) && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => (onLeave ? onLeave('/dashboard') : onDefer?.())}
                disabled={busy}
                style={{ marginLeft: 'auto' }}
              >
                Just look around
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  if (!q) return null

  const partOneCount = partOne().length
  const stepLabel =
    q.part === 1 ? `${at + 1} of ${partOneCount}` : `${at + 1 - partOneCount} of ${list.length - partOneCount}`

  return (
    <div className="wrap" style={{ paddingTop: 36, paddingBottom: 48, maxWidth: 900 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 18 }}>
        <span className="guide-tag">{q.part === 1 ? 'Setting up' : 'A bit more'}</span>
        <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)' }}>
          {stepLabel}
        </span>
        {onDefer && (
          <button type="button" className="addnote" style={{ marginLeft: 'auto' }} onClick={onDefer}>
            finish later
          </button>
        )}
      </div>

      <h2 style={{ fontSize: 22, lineHeight: '29px', marginBottom: 6 }}>{q.ask}</h2>
      <div style={{ fontSize: 13, lineHeight: '19px', color: 'var(--txt-2)', maxWidth: 620 }}>
        {q.why}
      </div>

      {error && <div className="alert" style={{ marginTop: 14 }}><span>{error}</span></div>}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) 300px',
          gap: 20,
          alignItems: 'start',
          marginTop: 20,
        }}
      >
        <div>
          <div className={q.fields.length > 1 ? 'grid2' : ''} style={{ maxWidth: q.fields.length > 1 ? undefined : 340 }}>
            {q.fields.map((f, i) => (
              <QuestionField
                key={f.key}
                field={f}
                value={val(f.key)}
                onChange={(v) => set(f.key, v)}
                autoFocus={i === 0}
                isUS={isUS}
                sym={sym}
              />
            ))}
          </div>

          <FieldGuide groups={guideFor(q.id)} />

          <div style={{ display: 'flex', gap: 8, marginTop: 22, alignItems: 'center' }}>
            {at > 0 && (
              <button type="button" className="btn" onClick={() => setAt(at - 1)} disabled={busy}>
                Back
              </button>
            )}
            {/*
              Every question can be skipped, not only the ones marked
              optional. Somebody who does not know their electricity rate
              yet should move on and come back with the bill, rather than
              inventing a number to get past the screen -- an invented
              number looks answered forever, and this whole program is
              built on the difference between a blank and a guess.

              Skipped questions are not lost: setupPlan still counts them
              as open, the banner still carries them, and the wizard
              resumes on the first one next time.
            */}
            <button
              type="button"
              className={answered ? 'btn primary' : 'btn'}
              onClick={next}
              disabled={busy}
              style={{ marginLeft: 'auto' }}
            >
              {busy ? 'Saving…' : answered ? 'Next' : 'Skip for now'}
            </button>
          </div>
        </div>

        <div className="pane" style={{ margin: 0 }}>
          <div className="k" style={{ fontSize: 11 }}>Where you are</div>
          <div className="guide" style={{ marginTop: 8 }}>
            {partOne().map((x, i) => (
              <div className="guide-g" key={x.id}>
                <div className="guide-h">
                  <span className={i === at ? 'guide-tag' : 'guide-tag alt'}>
                    {x.fields.every((f) => val(f.key).trim() !== '') ? 'Done' : i === at ? 'Now' : '—'}
                  </span>
                  <span className="guide-note" style={{ marginTop: 0 }}>{x.ask.replace(/\?$/, '')}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** One input. The only place the question script meets an HTML control. */
function QuestionField({
  field,
  value,
  onChange,
  autoFocus,
  isUS,
  sym,
}: {
  field: Field
  value: string
  onChange: (v: string) => void
  autoFocus?: boolean
  isUS: boolean
  sym: string
}) {
  const id = `w-${field.key}`

  // The state list and the channel list are data the script should not have
  // to carry, so they are resolved here by key.
  if (field.key === 'state') {
    if (!isUS) return null
    return (
      <div className="fld">
        <label className="lbl" htmlFor={id}>{field.label}</label>
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">— pick one —</option>
          {US_STATES.map(([code, label]) => (
            <option key={code} value={code}>{label}</option>
          ))}
        </select>
      </div>
    )
  }

  if (field.key === 'channels') {
    const picked = new Set(value.split(',').filter(Boolean))
    return (
      <div className="fld">
        <label className="lbl">{field.label}</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
          {CHANNELS.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`btn sm${picked.has(c.value) ? ' primary' : ''}`}
              onClick={() => {
                const next = new Set(picked)
                if (next.has(c.value)) next.delete(c.value)
                else next.add(c.value)
                onChange([...next].join(','))
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="hint">
          Each one takes a different cut. Guma will ask what, and subtract it from what you keep.
        </div>
      </div>
    )
  }

  if (field.kind === 'select') {
    return (
      <div className="fld">
        <label className="lbl" htmlFor={id}>{field.label}</label>
        <select id={id} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">— pick one —</option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
    )
  }

  return (
    <div className="fld">
      <label className="lbl" htmlFor={id}>
        {field.label}
        {field.kind === 'money' && sym ? ` (${sym})` : ''}
        {field.suffix ? ` (${field.suffix})` : ''}
      </label>
      <input
        id={id}
        autoFocus={autoFocus}
        type={field.kind === 'text' ? 'text' : 'number'}
        inputMode={field.kind === 'text' ? undefined : 'decimal'}
        min={field.kind === 'text' ? undefined : '0'}
        step="any"
        value={value}
        placeholder={field.placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}

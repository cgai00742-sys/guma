/**
 * Types and pure logic shared by both data backends — the hosted Supabase
 * layer (data.supabase.ts) and the local SQLite layer (data.local.ts).
 *
 * Nothing in this file touches a network, a database, or a filesystem, so
 * it is always safe to import: it has no side effects at module-load time,
 * unlike data.supabase.ts (which throws on import if Supabase env vars are
 * missing — see supabase.ts) or data.local.ts (which only reaches out to
 * SQLite when one of its functions is actually called). data.ts, the
 * runtime dispatcher between the two backends, re-exports everything here
 * directly rather than through either backend, so screens never need to
 * know this file exists.
 */
import type { PersonInput, SaleKind } from './people'
import type { MaterialRef, PrinterRef, RateSet } from './pricing'
import { osCurrency, osLocale } from './locale'
import { fmtHours } from './duration'
import type { ProgressPoint } from './gcodeWalk'
import type { PieceSize } from './pieceSize'

export interface Shop {
  id: string
  name: string
  slug: string
  accent: string
  accent_alt: string
  tax_label: string
  tax_pct: number
  currency: string
  locale: string
  legal_name: string | null
  address: string | null
  /** Two-letter US state code, e.g. 'HI'. Powers the tax-name helper only
   *  (src/lib/taxHelp.ts) -- never read by pricing.ts, and never shown to a
   *  shop outside the US. Null until supplied. */
  state: string | null
  email: string | null
  phone: string | null
  license_no: string | null
  terms_text: string | null
  revision_policy: string | null
  payment_info: string | null
  quote_valid_days: number
  lead_days: number
  /** $/kWh off the shop's own utility bill. Null until they supply it. */
  electricity_rate_kwh: number | null
  /** What the shop pays every month whether or not a machine runs — rent,
   *  insurance, software, internet. Null until supplied. */
  overhead_monthly: number | null
  /** Machine-hours the shop actually bills in a typical month. The
   *  denominator that turns the figure above into a per-hour cost. */
  productive_hours_month: number | null
  /** Share of machine-side cost lost to failed plates, as a percentage.
   *  A cost the shop absorbs, never a surcharge added to a quote. */
  failure_pct: number | null
  /** 'letter' | 'a4' | 'legal', or null meaning "derive it from the locale"
   *  -- see src/lib/locale.ts. Null is not a synonym for Letter. */
  paper: string | null
  /** The desktop welcome dialog, shown on launch until dismissed with
   *  "don't show this again". SQLite stores it as 0/1; data.local.ts
   *  coerces it to a real boolean on the way out. */
  show_welcome: boolean
  /** How the shop mostly gets paid, as answered in setup. Null until
   *  answered -- which decides which setup questions apply. */
  sell_branch: SellBranch | null
}

export type SellBranch = 'clients' | 'selling' | 'both'

export interface RateCardRow {
  id: string
  shop_id: string
  effective_from: string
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

/** The raw printers row — the Machines tab needs the id and tech to edit it,
 *  which PrinterRef (the pricing module's shape) deliberately doesn't carry. */
export interface PrinterRow {
  id: string
  name: string
  model: string
  tech: 'fdm' | 'resin' | 'composite' | 'sls'
  rate_hourly: number
  wear_hourly: number
  watts: number | null
  /** 1 once the machine has been retired. Retired machines keep every run
   *  they ever did and stop appearing anywhere work is priced -- see
   *  0011_retire_machines.sql. SQLite has no booleans, so this is 0 or 1
   *  and every read of it goes through Number(). */
  archived: number
}

/** What a caller supplies when adding or editing a machine. Retiring is its
 *  own operation (setPrinterRetired), not a field on the edit form -- a
 *  checkbox that can silently take a printer out of every quote is not a
 *  thing to put next to "model". */
export type PrinterInput = Omit<PrinterRow, 'id' | 'archived'> & { id?: string }

export interface Profile {
  id: string
  shop_id: string
  full_name: string
  initials: string | null
  role: 'owner' | 'staff' | 'viewer'
}

/** Bundle every screen needs before it can draw anything. */
export interface ShopContext {
  profile: Profile
  shop: Shop
  rateCard: RateCardRow
  materials: MaterialRef[]
  printers: PrinterRef[]
  printerRows: PrinterRow[]
}

/** The rate card and the shop's tax, in the shape the pricing module wants. */
export function toRateSet(card: RateCardRow, shop: Shop): RateSet {
  return {
    designHourly: Number(card.design_hourly),
    finishingHourly: Number(card.finishing_hourly),
    rushPct: Number(card.rush_pct),
    minimumOrder: Number(card.minimum_order),
    depositPct: Number(card.deposit_pct),
    depositWhen: card.deposit_when,
    depositWaiveBelow: Number(card.deposit_waive_below),
    materialMarkup: Number(card.material_markup),
    revisionsIncl: card.revisions_incl,
    revisionHourly: card.revision_hourly == null ? null : Number(card.revision_hourly),
    taxLabel: shop.tax_label,
    taxPct: Number(shop.tax_pct),
    // No hard-coded region behind these. A shop row always carries both,
    // set at setup from the machine's own locale; the fallbacks exist only
    // for a row written by an older build, and they ask the OS rather than
    // assuming a country.
    currency: shop.currency || osCurrency(),
    locale: shop.locale || osLocale(),
    electricityRateKwh: shop.electricity_rate_kwh == null ? null : Number(shop.electricity_rate_kwh),
    // Null, not zero. Zero would claim the shop pays no rent and never
    // fails a plate, and would present an incomplete cost as a complete
    // one; null makes the cost panel name what is missing instead.
    overheadMonthly: shop.overhead_monthly == null ? null : Number(shop.overhead_monthly),
    productiveHoursMonth:
      shop.productive_hours_month == null ? null : Number(shop.productive_hours_month),
    failurePct: shop.failure_pct == null ? null : Number(shop.failure_pct),
  }
}

/** Thrown when there's no shop yet — the setup wizard's cue, from either backend. */
export class NeedsSetup extends Error {
  constructor() {
    super('no shop yet')
    this.name = 'NeedsSetup'
  }
}

export interface SetupPayload {
  shop: Record<string, unknown>
  rates: Record<string, unknown>
  printer: Record<string, unknown> | null
  materials: Record<string, unknown>[]
  fullName: string
}

export interface ShopIdentityInput {
  name: string
  legal_name: string
  address: string
  /** US state code, or '' -- only ever collected when the shop's locale is
   *  a US one, because it exists solely to name the tax correctly there. */
  state: string
  email: string
  phone: string
  license_no: string
  electricity_rate_kwh: number | null
  /** ISO 4217. */
  currency: string
  /** BCP 47. Drives money format, number grouping, document dates and the
   *  default paper size. */
  locale: string
  /** '' means "follow the locale". */
  paper: string
}

/**
 * Everything that decides what a job COSTS, as opposed to what it sells for.
 *
 * Kept as one input and one screen on purpose. These four numbers were
 * scattered — electricity under Identity, the other three not asked at all —
 * and a shop cannot see whether its cost figure is trustworthy when the
 * things that make it trustworthy live in three places. Every one of them
 * may be null: a blank says "not supplied" and the cost panel names it,
 * where a zero would quietly claim the shop pays no rent.
 */
export interface ShopCostsInput {
  electricity_rate_kwh: number | null
  overhead_monthly: number | null
  productive_hours_month: number | null
  failure_pct: number | null
}

export interface ShopQuoteTermsInput {
  tax_label: string
  tax_pct: number
  quote_valid_days: number
  lead_days: number
  terms_text: string
  revision_policy: string
  payment_info: string
}

/** A row of quote_builds, on the way in. */
export interface QuoteBuildInput {
  /** 'print' is the only kind today; hardware (magnets, dowels, inserts)
   *  lands here later as its own kind. */
  kind?: 'print'
  label: string
  printerId: string | null
  materialId: string | null
  /** copies of THIS line, not of the job */
  qty: number
  /** grams or mL for ONE copy */
  unitsPerPart: number
  /** print hours for ONE copy */
  printHrsPerPart: number
  /** the sliced file this came off, so a read figure is distinguishable
   *  from a typed one. Null means typed by hand. */
  sliceImportId?: string | null
}

/** A row of quote_builds, on the way back out. */
export interface QuoteBuildRow extends QuoteBuildInput {
  id: string
  kind: 'print'
  sliceImportId: string | null
  sort: number
}

export interface SaveQuoteArgs {
  shopId: string
  ref: string
  client: { name: string; contact: string; email: string; phone: string; source: string }
  job: { title: string; brief: string; neededBy: string | null; assetOrigin: string }
  quote: {
    design_billing: 'hourly' | 'flat' | 'none'
    design_qty: number
    revisions_incl: number
    quantity: number
    material_id: string | null
    printer_id: string | null
    units_per_part: number
    print_hrs_part: number
    finishing_hrs: number
    rush: boolean
    flat_each: number
    discount_pct: number
  }
  /**
   * One line per thing being made, each on its own machine and material.
   *
   * When present, these DESCRIBE the quote and the single-machine fields
   * above (quantity, material_id, printer_id, units_per_part,
   * print_hrs_part) are ignored rather than mirrored. Two copies of one
   * fact are free to disagree, and the one that disagrees silently is the
   * one that bills a client. See 0016_quote_builds.sql.
   */
  builds?: QuoteBuildInput[]
  /**
   * Re-quoting an existing project: this saves a NEW VERSION against that
   * job and its client rather than creating another project. Versioned by
   * insert, like everything else priced here -- the accepted version stays
   * exactly as the client saw it.
   */
  reviseJobId?: string
  /** Required when the new total lands above the accepted ceiling. */
  change?: QuoteChange
  /** set only when sending — a draft carries no snapshot and no frozen total */
  send?: {
    rates_snapshot: unknown
    total: number
    deposit_due: number
    valid_until: string
  }
}

/* ------------------------------------------------------------------ */
/* The accepted quote is a ceiling                                     */
/* ------------------------------------------------------------------ */

/**
 * How far above an accepted total a revision may go before it needs a
 * change order. The shop's own rule, not an industry one.
 */
export const CEILING_PCT = 10

/**
 * The only reasons a revision may go over. Every one of them is something
 * the CLIENT did -- which is the whole point. A shop that under-quoted its
 * own print time has made a mistake, and charging the client for it is how
 * a shop loses the client. Recording it as a shop-caused overrun instead
 * is what makes the same mistake visible the third time it happens.
 */
export const CHANGE_CAUSES = [
  'added_work',
  'design_change',
  'material_change',
  'rush',
  'scope_clarified',
] as const
export type ChangeCause = (typeof CHANGE_CAUSES)[number]

export const CHANGE_CAUSE_LABEL: Record<ChangeCause, string> = {
  added_work: 'They added parts or copies',
  design_change: 'They changed the design after acceptance',
  material_change: 'They asked for a different material or finish',
  rush: 'They moved the deadline in',
  scope_clarified: 'What they wanted turned out to be more than what was described',
}

export interface QuoteChange {
  cause: ChangeCause
  reason: string
}

/** What a revision does to the accepted price, in numbers a screen can
 *  print before anybody presses anything. */
export function ceilingCheck(
  acceptedTotal: number | null,
  newTotal: number | null,
): { ceiling: number | null; over: boolean; overPct: number } {
  if (acceptedTotal == null || acceptedTotal <= 0 || newTotal == null) {
    return { ceiling: null, over: false, overPct: 0 }
  }
  const ceiling = Math.round(acceptedTotal * (1 + CEILING_PCT / 100) * 100) / 100
  const overPct = Math.round(((newTotal - acceptedTotal) / acceptedTotal) * 1000) / 10
  return { ceiling, over: newTotal > ceiling, overPct }
}

/**
 * Shared by both backends so the two cannot disagree about when a change
 * order is required.
 *
 * Warn, don't block, was the decision -- so this refuses ONLY the case
 * where the shop has not said why. An unexplained rise above a price the
 * client agreed to is the one thing that must not be possible to record,
 * because six months later nobody can tell it from a billing error.
 */
export function validateRevision(
  acceptedTotal: number | null,
  newTotal: number | null,
  change: QuoteChange | undefined,
): QuoteChange | null {
  const { over } = ceilingCheck(acceptedTotal, newTotal)
  if (!over) return null
  const reason = (change?.reason ?? '').trim()
  if (!change || !CHANGE_CAUSES.includes(change.cause) || !reason) {
    throw new Error(
      `This is more than ${CEILING_PCT}% above the price they accepted. Say what the client ` +
        'changed before saving it.',
    )
  }
  return { cause: change.cause, reason }
}

export interface SavedQuote {
  jobId: string
  clientId: string
  quoteId: string
  ref: string
}

/** The seven stages a job moves through — same values in both backends
 *  (SQLite's jobs.phase check constraint and Postgres's job_phase enum).
 *  Ordered: this is also the Pipeline board's column order. */
export const JOB_PHASES = [
  'intake',
  'approval',
  'design',
  'scheduled',
  'building',
  'review',
  'delivered',
] as const
export type JobPhase = (typeof JOB_PHASES)[number]

export type JobPriority = 'low' | 'medium' | 'high' | 'urgent'

/** One row in the Jobs list (and the Pipeline board) — every job today has
 *  exactly one quote (there is no "revise and re-save" flow yet, so
 *  `version` never advances past 1), but the type carries a possibly-null
 *  quote deliberately: a job whose only save so far was "Save draft" has
 *  quote fields, a job that's never been saved at all wouldn't exist as a
 *  row in the first place. */
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'expired'

/**
 * What sort of buyer a client is, ordered the way a small print farm meets
 * them: one-off individuals and local businesses first, institutions after.
 * Not cosmetic -- a school buying with a purchase order, a hobbyist paying
 * on collection and a government contract differ on deposits, paperwork and
 * how long they take to pay, and a shop wants that split visible.
 *
 * Lives here rather than in gates.ts (which owns the logic that reads it)
 * so that data.types.ts stays the one module with no imports of its own --
 * gates.ts imports from here, never the reverse, and there is no cycle to
 * reason about.
 *
 * Stored as plain text on clients.kind with no database check constraint:
 * SQLite cannot relax one later without rebuilding the table, and this
 * vocabulary is exactly the sort that grows.
 */
export const CLIENT_KINDS = [
  'individual',
  'business',
  'club',
  'nonprofit',
  'government',
  'other',
] as const
export type ClientKind = (typeof CLIENT_KINDS)[number]

export const CLIENT_KIND_LABEL: Record<ClientKind, string> = {
  individual: 'Individual',
  business: 'Business',
  club: 'Club or school',
  nonprofit: 'Nonprofit',
  government: 'Government',
  other: 'Other',
}

/** Coerce whatever is in the column to a kind we understand. */
export function asClientKind(v: string | null | undefined): ClientKind {
  return (CLIENT_KINDS as readonly string[]).includes(v ?? '') ? (v as ClientKind) : 'other'
}

/** One answer on one stage-gate checklist item (see gates.ts and job_gates). */
export interface GateAnswer {
  checked: boolean
  note: string | null
  /** Skipped on purpose, with this reason (0027_gate_skips.sql). Clears the
   *  item for advancing without pretending it was done. */
  skipped?: string | null
}

/**
 * Everything the gate and flag logic in gates.ts is allowed to read about a
 * project. Assembled by whichever backend is in play from jobs + quotes +
 * the job_money view, so that all of that logic stays pure and testable
 * without a database anywhere near it.
 */
/** Work somebody is paying for, or work the shop does for itself.
 *  In-house covers R&D, test prints, calibration, samples and designing
 *  the shop's own products -- everything that consumes machine hours,
 *  material and labour without a client on the other end. See
 *  0012_in_house.sql for why this is a job kind rather than a client. */
export type JobKind = 'client' | 'inhouse'

export interface ProjectFacts {
  phase: JobPhase
  /** Billed work or the shop's own. In-house jobs never carry a quote,
   *  a deposit or a receivable, and are excluded from every client count. */
  kind: JobKind
  /** In-house work read by family, with no stages (0059): true. A one-off
   *  build, which keeps them: false. Null or absent: not decided. */
  byFamily?: boolean | null
  priority: JobPriority
  createdAt: string
  /**
   * When someone decided this was a real project rather than a saved
   * price. Null means it is still a draft: findable and priced, but off
   * the pipeline board. See 0008_drafts.sql for why the two are different
   * acts.
   */
  takenInAt: string | null
  /** ISO date (YYYY-MM-DD) the client is holding the shop to. */
  neededBy: string | null
  /** ISO date the delivery window opens, if the shop quoted a range. */
  windowFrom: string | null
  /** The window has been promised to the client and shouldn't move. */
  windowLocked: boolean
  /** Someone marked this project as at risk by hand. */
  atRisk: boolean
  /** Set when a change order took the price above what the client
   *  accepted; says how. Stays until someone clears it. */
  overCeiling: string | null
  /**
   * Client approval items the shop moved past on purpose, with the reason
   * written at the time. Not a pass: the money flags still show, but as a
   * decision on the record rather than an oversight (CG, 7 Oct).
   */
  wentAheadWithout: { accepted: string | null; deposit: string | null }
  /** The machine it is booked on; null until Scheduled picks one. */
  printerId: string | null
  /**
   * Checks only the project page can make -- they need the build sheet,
   * stock on hand and the start-by date, which the board does not load.
   * Absent on the board, where those gate items read as plain ticks.
   */
  schedule?: { materialOk: boolean | null; slotOk: boolean | null }
  /** ISO date it actually changed hands. */
  deliveryOn: string | null
  deliveryHow: string | null
  /** What the handover cost the shop -- postage, a courier (0050). Null:
   *  not recorded, which is not the same as free. Counted in actualCost. */
  deliveryCost?: number | null
  brief: string | null
  poc: string | null
  quoteStatus: QuoteStatus | null
  quoteTotal: number | null
  /** The same quote before tax -- what the shop earns. Null with no quote.
   *  Tax is collected for someone else, so cost is never measured against
   *  it (review fix, 8 Oct). */
  quotePreTax: number | null
  /** Before tax AND discount: subtotal plus rush, the figure the shop
   *  minimum is applied to. */
  quoteListPrice: number | null
  /** All four already derived by the job_money view from append-only payments. */
  depositDue: number
  depositOwed: number
  balanceOwed: number
  /** Every payment less refunds, whatever kind each was recorded as. */
  paid?: number
  /** Paid beyond the price that counts -- money the shop may owe back. */
  overpaid?: number
  /** ISO timestamp of the most recent job_events row, if any. */
  lastActivityAt: string | null
  /** The current rate card's minimum_order, for the under-minimum flag. */
  minimumOrder: number
  /** What has actually been spent on this project so far, from job_actuals:
   *  material at today's weighted cost, machine power (or the machine rate
   *  when wattage is missing), wear, and logged hours at the shop's rates.
   *  Zero when nothing has been recorded, which `hasActuals` distinguishes
   *  from a genuinely free job. */
  actualCost: number
  hasActuals: boolean
  /** Build runs recorded. Backs the "material spend is logged" gate item,
   *  which until now was a question with nothing behind it. */
  actualRuns: number
  /** Design + finishing + admin hours logged. */
  actualHours: number
  /** Machine hours logged. Separate from actualHours, which is human time:
   *  a print runs unattended, and counting the two together would say a
   *  shop worked a fourteen-hour day because a printer did. */
  machineHours: number
  /** Material units drawn, and of those the ones consumed by runs that
   *  failed. Shrinkage is the second one, and it is a real cost that
   *  otherwise leaves no trace anywhere. */
  materialUnits: number
  failedUnits: number
  /** Build-sheet rollup. `parts` is zero for a project that does not use
   *  one, which is what lets the QC gate fall back to a manual tick rather
   *  than becoming permanently unclearable. */
  parts: number
  /** Copies on the build sheet, and how many of them are off the machine
   *  (printed or passed) -- "is the printing done" (0037). */
  copies: number
  copiesDone: number
  partsPrinted: number
  partsPassed: number
  partsReprint: number
  /** How many times anything has been sent back, ever. A part reprinted
   *  twice and then passed costs the shop twice and would otherwise leave
   *  no trace. */
  reprintsEver: number
  /** The project this one sits under, if any -- BathyTopo for "Fiji".
   *  Programs nest to any depth; see setRelatedProject and lib/programs.ts. */
  relatedTo: string | null
  /** The series this project is a piece of (0026_series.sql), or null. */
  seriesId: string | null
  /** Filed off the working board, keeping every figure it contributes.
   *  Only a delivered project can be. Null means it is still on the board. */
  archivedAt: string | null
  /** Units this project put on the shelf, across every batch made from it.
   *  Zero is a real answer -- a trial that produced nothing sellable still
   *  cost money -- which is why the gate that reads this can still be
   *  ticked by hand to say exactly that. */
  unitsMade: number
}

export interface JobListRow {
  jobId: string
  ref: string
  title: string
  clientId: string
  clientName: string
  clientKind: ClientKind
  createdAt: string
  phase: JobPhase
  priority: JobPriority
  quoteId: string | null
  quoteStatus: QuoteStatus | null
  total: number | null
  /** Enough to compute this project's flags and gate without a second query. */
  facts: ProjectFacts
  /** Gate answers for the CURRENT phase only -- the board and the list never
   *  need the earlier ones, and loadProjectDetail fetches all of them. */
  gateAnswers: Record<string, GateAnswer>
  /** What the build taught, written on the Review gate (loop.ts). Carried
   *  into this client's next plan and shown on their page. */
  lessons?: string | null
}

/** One entry in a project's activity log (a job_events row, joined to its actor). */
export interface ProjectEvent {
  id: number
  kind: string
  body: string | null
  fromPhase: JobPhase | null
  toPhase: JobPhase | null
  at: string
  actorName: string | null
}

/** Everything the project detail screen draws, in one round trip. */
export interface ProjectDetail {
  jobId: string
  ref: string
  title: string
  brief: string | null
  phase: JobPhase
  priority: JobPriority
  assetOrigin: 'model' | 'fix' | 'ready'
  createdAt: string
  updatedAt: string
  client: {
    id: string
    name: string
    kind: ClientKind
    contact: string | null
    email: string | null
    phone: string | null
  }
  quote: { id: string; status: QuoteStatus; total: number | null } | null
  facts: ProjectFacts
  /** Answers for EVERY phase, so earlier stages can be shown as cleared. */
  gates: Record<string, Record<string, GateAnswer>>
  events: ProjectEvent[]
  /** Every payment recorded against this project, newest first. */
  payments: PaymentRow[]
  /** What the project actually consumed, folded from runs and work entries. */
  actuals: ProjectActuals
  /** The quote's own inputs, so the project page can reprice it from its
   *  frozen snapshot and compare line by line against the actuals. Null
   *  when the project has never been quoted. */
  quoteInputs: QuoteInputsRow | null
  /** The project this one continues from -- the one that paid for the
   *  design. Null when this is the original, or stands alone. */
  relatedTo: RelatedProject | null
  /** Projects that point at this one. */
  related: RelatedProject[]
  runs: PrintRunRow[]
  work: WorkEntryRow[]
  parts: PartRow[]
  /** Every sliced file imported against this project, newest first. The
   *  screen needs them here rather than in a second fetch because each one
   *  offers a one-click run, and that offer has to disappear the moment
   *  the run exists. */
  slices: SliceImportRow[]
}

/** The pricing inputs stored on a quote row, plus its frozen rate snapshot. */
export interface QuoteInputsRow {
  designBilling: 'hourly' | 'flat' | 'none'
  designQty: number
  revisionsIncl: number
  quantity: number
  materialId: string | null
  printerId: string | null
  unitsPerPart: number
  printHrsPart: number
  finishingHrs: number
  rush: boolean
  flatEach: number
  discountPct: number
  /** Parsed, not the raw TEXT column. Null on a draft, which has none. */
  ratesSnapshot: unknown | null
  /** The quote's build lines (quote_builds). Empty means the single-machine
   *  shape above. Present means they ARE the print -- quantity, units and
   *  hours above are then ignored by priceQuote. */
  builds: QuoteBuildRow[]
}

/** The handful of project fields the detail screen can edit in place. */
export interface ProjectFieldsInput {
  /** Editable after intake on purpose: the intake gate reads it, so a
   *  project saved with an empty brief would otherwise be stuck forever
   *  with no way to satisfy the thing blocking it. Every fact a gate reads
   *  has to have somewhere it can be changed. */
  brief?: string | null
  title?: string
  poc?: string | null
  neededBy?: string | null
  windowFrom?: string | null
  windowLocked?: boolean
  atRisk?: boolean
  deliveryOn?: string | null
  deliveryHow?: string | null
  deliveryCost?: number | null
  priority?: JobPriority
  /** Only ever cleared from the screen (null); saveQuote sets it. */
  overCeiling?: string | null
  /** The machine it is booked on (Scheduled). */
  printerId?: string | null
}

/** One row on the Clients screen -- a client, plus what they are worth. */
export interface ClientRow {
  id: string
  name: string
  kind: ClientKind
  contact: string | null
  email: string | null
  phone: string | null
  /** Projects of any age. */
  projects: number
  /** Projects not yet delivered. */
  active: number
  /** Sum of sent/accepted quote totals. Draft quotes are not money. */
  value: number
  /** Still owed across everything delivered. */
  owed: number
  /** Most recent job_events timestamp across all their projects. */
  lastActivity: string | null
  /** Shelf pieces they bought, were given or have on hold (0046). */
  shelfPieces?: number
  /** They said yes to hearing from the shop, and when. */
  marketingOk?: boolean
  marketingOkOn?: string | null
  /** Pieces it is time to ask them about. */
  checkIns?: number
}

/** Editable fields on the Clients screen. */
export interface ClientEditInput {
  name?: string
  kind?: ClientKind
  contact?: string | null
  email?: string | null
  phone?: string | null
}


/* ------------------------------------------------------------------ */
/* Payments                                                            */
/* ------------------------------------------------------------------ */

export const PAYMENT_KINDS = ['deposit', 'balance', 'partial', 'refund'] as const
export type PaymentKind = (typeof PAYMENT_KINDS)[number]

export const PAYMENT_METHODS = ['cash', 'transfer', 'check', 'card', 'other'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const PAYMENT_KIND_LABEL: Record<PaymentKind, string> = {
  deposit: 'Deposit',
  balance: 'Balance',
  partial: 'Part payment',
  refund: 'Refund',
}

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  transfer: 'Bank transfer',
  check: 'Cheque',
  card: 'Card',
  other: 'Other',
}

/**
 * One payment, exactly as it was recorded. Payments are append-only facts:
 * there is no "mark as paid" flag anywhere in the schema, and every owed
 * figure in the app is the job_money view folding these rows. A payment
 * entered by mistake is corrected with a refund row, not by editing
 * history — which is also what an accountant would expect to find.
 */
export interface PaymentRow {
  id: string
  kind: PaymentKind
  amount: number
  method: PaymentMethod
  receivedOn: string
  note: string | null
  recordedBy: string | null
}

export interface PaymentInput {
  kind: PaymentKind
  amount: number
  method: PaymentMethod
  receivedOn: string
  note: string | null
  /** The quote this is being paid against, when there is one. */
  quoteId: string | null
}

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

/**
 * One material as the Materials screen sees it: the row a shop can edit,
 * plus what the purchase log says it actually costs.
 *
 * Same split as PrinterRef / PrinterRow above -- MaterialRef (in
 * pricing.ts) is the narrow shape the pricing engine wants; this is the
 * wide one, with the id, the stock figures and the cost provenance the
 * pricing engine has no business knowing about.
 */
export interface MaterialRow {
  id: string
  name: string
  kind: string
  swatch: string
  unit: 'g' | 'ml'
  /** The figure typed at setup. Kept even once purchases exist: it is the
   *  fallback if every purchase is later deleted, and the comparison that
   *  tells a shop how wrong its original guess was. */
  costPerUnit: number
  /** Charge this instead of cost x markup, when the shop has a set price. */
  sellOverride: number | null
  onHand: number
  reorderAt: number
  archived: boolean
  /* --- from the material_costs view --- */
  /** Weighted average of everything actually paid, or costPerUnit if nothing
   *  has been logged yet. This is what quotes are priced against. */
  avgCostPerUnit: number
  costBasis: 'purchases' | 'confirmed' | 'estimate'
  purchases: number
  purchasedQty: number
  purchasedSpend: number
  lastCostPerUnit: number | null
  lastPurchasedOn: string | null
}

export interface MaterialInput {
  id?: string
  name: string
  kind: string
  swatch: string
  unit: 'g' | 'ml'
  costPerUnit: number
  sellOverride: number | null
  /** Null on an UPDATE means "leave the stock count alone". The setup
   *  wizard edits a material's name and price and must never touch how
   *  much of it is on the shelf -- it used to pass 0, which quietly wiped
   *  the stock every time somebody re-answered the material question. */
  onHand: number | null
  reorderAt: number | null
  archived?: boolean
}

export interface MaterialPurchaseRow {
  id: string
  materialId: string
  purchasedOn: string
  /** In the material's own unit -- grams for filament, mL for resin. */
  qty: number
  totalCost: number
  /** Derived, not stored: totalCost / qty. */
  costPerUnit: number
  supplier: string | null
  note: string | null
  recordedBy: string | null
}

export interface MaterialPurchaseInput {
  purchasedOn: string
  qty: number
  totalCost: number
  supplier: string | null
  note: string | null
}

/**
 * One opened spool, as written on its tape (0052_spools.sql). A log, not a
 * tracker: on hand still moves against the material. This only says that
 * spool N of this material was opened, so a gap can be flagged.
 */
export interface SpoolRow {
  id: string
  number: number
  materialId: string
  materialName: string
  swatch: string
  openedOn: string
  emptiedOn: string | null
  note: string | null
  /** The photo itself is only read on demand (getSpoolPhoto). */
  hasPhoto: boolean
  /** When it was logged -- an instant, not the day it was opened. */
  createdAt: string
}

export interface SpoolInput {
  number: number
  materialId: string
  openedOn: string
  note: string | null
  /** A data: URL. Left out of an edit, the photo already kept stays. */
  photo?: string | null
}

/** A print against a material, for "printed with no open spool logged". */
export interface MaterialRunAt {
  materialId: string
  /** ISO timestamp: when the print ended, or started if it never ended. */
  at: string
}

/** Somebody weighed the spool. See 0024_stock_counts.sql. */
export interface StockCountInput {
  countedOn: string
  /** What is actually there, in the material's own unit. */
  counted: number
  note: string | null
}

/**
 * One movement of one material: every reason on-hand has changed, in one
 * list. Purchases add, prints take away (failed ones too -- they burned it),
 * and counts correct the difference between what Guma believed and what
 * the scale said.
 */
export interface StockEntry {
  id: string
  kind: 'purchase' | 'print' | 'count'
  /** ISO date the movement belongs to. */
  on: string
  /** Signed, in the material's unit: + onto the shelf, − off it. */
  qty: number
  /** Purchases only. */
  cost: number | null
  /** Prints only: which project burned it, and whether it worked. */
  jobId: string | null
  jobRef: string | null
  jobTitle: string | null
  outcome: RunOutcome | null
  /** Counts only: what the scale said. */
  counted: number | null
  note: string | null
}

/* ------------------------------------------------------------------ */
/* What a project actually took                                        */
/* ------------------------------------------------------------------ */

export const WORK_KINDS = ['design', 'finishing', 'admin'] as const
export type WorkKind = (typeof WORK_KINDS)[number]

export const WORK_KIND_LABEL: Record<WorkKind, string> = {
  design: 'Design',
  finishing: 'Finishing',
  admin: 'Admin & handling',
}

export type RunOutcome = 'success' | 'failed' | 'cancelled'

/** One build run: a machine, a material, what it burned, and whether it
 *  worked. A failed run still consumed material and machine time, which is
 *  precisely why it is worth recording. */
export interface PrintRunRow {
  id: string
  printerId: string | null
  printerName: string | null
  materialId: string | null
  materialName: string | null
  unit: 'g' | 'ml' | null
  unitsUsed: number | null
  hours: number | null
  outcome: RunOutcome | null
  failureReason: string | null
  note: string | null
  startedAt: string | null
  endedAt: string | null
  operator: string | null
  /** The imported slicer file this run confirms, when it came from one.
   *  Null for a run typed in by hand, which stays the normal case. */
  sliceImportId: string | null
}

export interface PrintRunInput {
  printerId: string
  materialId: string | null
  unitsUsed: number
  hours: number
  outcome: RunOutcome
  failureReason: string | null
  note: string | null
  startedAt: string | null
  /** Set when the run was confirmed from an import, so the screen can show
   *  that file as recorded and nobody logs the same plate twice. */
  sliceImportId?: string | null
}

export interface WorkEntryRow {
  id: string
  kind: WorkKind
  hours: number
  workedOn: string
  note: string | null
  actor: string | null
}

export interface WorkEntryInput {
  kind: WorkKind
  hours: number
  workedOn: string
  note: string | null
}

/**
 * The job_actuals view, folded. Every figure derived at read time from
 * append-only runs and work entries, exactly like job_money folds payments
 * — so nothing here can be stale and there is no "recalculate" button.
 */
export interface ProjectActuals {
  materialUnits: number
  /** Of those units, the ones that went into runs that failed. Real cost. */
  failedUnits: number
  materialCost: number
  machineHours: number
  /** Machine hours at the printer's rate — a PRICE, used only as the
   *  conservative fallback when wattage or the shop's $/kWh is missing. */
  machineCost: number
  wearCost: number
  /** hours x kW x $/kWh. Zero when either number is not on file. */
  powerCost: number
  runs: number
  failedRuns: number
  designHours: number
  finishingHours: number
  adminHours: number
  /** Equipment that is not a printer (0043): hours logged, and what it all
   *  cost -- logged hours plus riding along with print hours. */
  equipmentHours?: number
  equipmentCost?: number
  /** Hardware (0043): logged, assembly and per-copy pieces. */
  hardwareCost?: number
}

/** Shared by both backends' recordPrintRun, so the two cannot validate
 *  differently. Hours may be zero (a run that failed on the first layer
 *  still consumed material); units may not be negative. */
export function validateRun(input: PrintRunInput): { hours: number; unitsUsed: number } {
  const hours = Number(input.hours)
  const unitsUsed = Number(input.unitsUsed)
  if (!Number.isFinite(hours) || hours < 0) throw new Error('Machine hours cannot be negative.')
  if (!Number.isFinite(unitsUsed) || unitsUsed < 0) {
    throw new Error('Material used cannot be negative.')
  }
  if (hours === 0 && unitsUsed === 0) {
    throw new Error('A run that used no material and no machine time is not a run.')
  }
  return { hours, unitsUsed }
}

/** A recorded print, corrected (CG, 14 Oct). Machine and spool stay. */
export interface RunCorrection {
  unitsUsed: number
  hours: number
  outcome: RunOutcome
  failureReason: string | null
  note: string | null
}

const OUTCOME_WORDS: Record<RunOutcome, string> = {
  success: 'came off clean',
  failed: 'failed',
  cancelled: 'stopped part way',
}

/** "Corrected a print — 355 g → 270 g · 16.43 h → 15 h · came off clean → stopped part way." */
export function describeRunCorrection(
  before: { unitsUsed: number | null; hours: number | null; outcome: RunOutcome | null },
  after: RunCorrection,
  unit = 'g',
): string {
  const bits: string[] = []
  const r = (n: number) => Math.round(n * 100) / 100
  if (r(before.unitsUsed ?? 0) !== r(after.unitsUsed)) bits.push(`${r(before.unitsUsed ?? 0)} ${unit} → ${r(after.unitsUsed)} ${unit}`)
  if (r(before.hours ?? 0) !== r(after.hours)) bits.push(`${fmtHours(before.hours ?? 0)} → ${fmtHours(after.hours)}`)
  if ((before.outcome ?? 'success') !== after.outcome)
    bits.push(`${OUTCOME_WORDS[before.outcome ?? 'success']} → ${OUTCOME_WORDS[after.outcome]}`)
  return `Corrected a print${bits.length ? ` — ${bits.join(' · ')}` : ''}.${after.failureReason ? ` Why: ${after.failureReason}` : ''}`
}

export function validateHours(raw: number): number {
  const hours = Number(raw)
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('Log more than zero hours.')
  if (hours > 24) throw new Error('More than 24 hours in one entry — split it across days.')
  return hours
}

export function runEventBody(input: PrintRunInput): string {
  const bits = [fmtHours(input.hours), input.unitsUsed > 0 ? `${input.unitsUsed} used` : null]
    .filter(Boolean)
    .join(', ')
  return `Run recorded — ${bits} · ${input.outcome}${input.failureReason ? ` (${input.failureReason})` : ''}`
}




/* ------------------------------------------------------------------ */
/* The build sheet                                                     */
/* ------------------------------------------------------------------ */

/**
 * Voltage's four statuses, kept exactly: a part is waiting, off the
 * machine, checked and good, or going back. Proven in a real shop, and
 * there was no reason to invent a fifth.
 */
export const PART_STATUSES = ['pending', 'printed', 'passed', 'reprint'] as const
export type PartStatus = (typeof PART_STATUSES)[number]

export const PART_STATUS_LABEL: Record<PartStatus, string> = {
  pending: 'Not printed',
  printed: 'Printed, not checked',
  passed: 'Passed QC',
  reprint: 'Failed — reprint',
}

export interface PartRow {
  id: string
  label: string
  qty: number
  /** Summary of where the copies are (see lib/copies.ts). */
  status: PartStatus
  /** Copies off the machine, not checked; passed QC; going back. The rest
   *  are not printed yet (0031_part_copies.sql). */
  printedN: number
  passedN: number
  reprintN: number
  /** Each copy's state, copy 1 first (0032_copy_states.sql). Always the
   *  length of qty -- read from the counts when never split out. */
  copyStates: PartStatus[]
  /** Printed copies no longer owed -- kept, not counted (0035_part_spares). */
  spareN: number
  note: string | null
  sort: number
  /** Newest first. Empty until something has happened to this part. */
  history: PartEvent[]
  /** Every sliced file this part has been read out of, one per machine.
   *  Empty for a part typed in by hand. See 0018_slice_variants.sql. */
  variants: PartVariant[]
  /** Which variant is being printed. Null means nobody has chosen, and
   *  the screen falls back to the fastest -- saying so. */
  chosenSectionId: string | null
}

/**
 * One part as sliced for one machine.
 *
 * Time is per this machine and must not be averaged across variants: the
 * swing between two printers is up to 20%. Grams barely move (about 1%),
 * so any variant answers "how much filament" honestly.
 */
export interface PartVariant {
  /** The slice_sections row. This is what chosenSectionId points at. */
  sectionId: string
  importId: string
  fileName: string
  /** The machine as the FILE named it -- kept verbatim, matched or not.
   *  Voltage lost a month of variant matching to a "Pursa XL" typo. */
  printerModel: string | null
  printerId: string | null
  printerName: string | null
  estMinutes: number | null
  estGrams: number | null
  material: string | null
  importedAt: string
  /** How many objects were on the plate this came off. More than one and
   *  the print is indivisible: you cannot print half a plate. */
  plateParts: number
  /** Copies of this object the FILE had on its plate. estGrams and
   *  estMinutes cover all of them, so one copy is est / sectionQty. */
  sectionQty: number
  /** The spool the file was imported against, when matched. */
  materialId: string | null
}

/**
 * One member of a project family, as the other members need to see it.
 *
 * Design hours travel with the row rather than being summed into it: the
 * point of the family is that the hours were spent ONCE, on one project,
 * and the others can see that without either copying them or paying for
 * them again.
 */
export interface RelatedProject {
  jobId: string
  ref: string
  title: string
  phase: JobPhase
  kind: JobKind
  designHours: number
  archivedAt: string | null
}

export interface PartEvent {
  id: number
  kind: 'status' | 'note'
  fromStatus: PartStatus | null
  toStatus: PartStatus | null
  /** Copies this moved; null on events that moved all of them. */
  n: number | null
  /** Which copies, 1-based, when the event named them. */
  copies: number[] | null
  /** The sliced file these copies were queued to print from, when a failed
   *  copy was given a replacement file (0034). */
  sliceImportId: string | null
  /** The recorded print that moved these copies (0036), so removing the
   *  print can offer to put them back. */
  runId: string | null
  note: string | null
  actor: string | null
  at: string
}

/** One part's new copy count, for setPartsCopies. */
export interface PartCopiesChange {
  partId: string
  qty: number
}

/** What setPartsCopies did to one part, for the screen to say. */
export interface PartCopiesResult {
  partId: string
  label: string
  from: number
  to: number
  toSpare: number
  fromSpare: number
  dropped: { pending: number; reprint: number }
}

export interface PartInput {
  label: string
  qty: number
  note?: string | null
  sort?: number
  /** Why a part is being added after the sheet was checked (Review on).
   *  Logged with the part and in Activity. */
  reason?: string | null
}

/* ---- slicer imports ---------------------------------------------------- */
/**
 * What a slicer said about a file, kept deliberately apart from what a
 * machine did. See 0015_slice_imports.sql: these never reach job_actuals,
 * because job_actuals sums print_runs and a prediction is not a measurement.
 *
 * Every number here is named est* for the same reason.
 */

export type SliceImportKind = '3mf' | 'gcode' | '3mf-model'

/** One object on the plate, and the build-sheet row it filled in. */
export interface SliceSectionRow {
  id: string
  /** Null once the part has been deleted. The prediction still happened. */
  partId: string | null
  label: string
  qty: number
  estMinutes: number | null
  estGrams: number | null
  material: string | null
}

export interface SliceImportRow {
  id: string
  fileName: string
  kind: SliceImportKind
  /** The machine as the file named it, verbatim, matched or not. */
  printerModel: string | null
  printerId: string | null
  printerName: string | null
  materialText: string | null
  materialId: string | null
  materialName: string | null
  estMinutes: number | null
  estGrams: number | null
  /** What the reader should know: plates combined, labels missing, and so on. */
  notes: string[]
  importedAt: string
  sections: SliceSectionRow[]
  /** The real file's size when Guma kept a copy, null when it did not.
   *  Read from slice_files without dragging the bytes along: every screen
   *  wants to say whether the file is there, and none of them want it. */
  keptBytes: number | null
  /** Progress marks read from the moves (lib/gcodeWalk.ts, 0036). Null for
   *  files imported before, or with no G-code in them. */
  progress: ProgressPoint[] | null
  /** The slicer's picture of the plate (a data: URL), and when the file was
   *  sliced (0040). Null for files that had neither, or came in before. */
  thumbnail: string | null
  slicedAt: string | null
}

export interface SliceSectionInput {
  label: string
  qty: number
  estMinutes: number | null
  estGrams: number | null
  material: string | null
  /** Where this object goes, as sorted by a person at import (CG, 16 Oct:
   *  same-named objects in different files are often different parts). An
   *  existing part, or a new one under this name. Absent: matched by name. */
  assign?: SectionAssign | null
}

/** One object's place on the build sheet: an existing part, a new part, or
 *  the part of this project with this exact name (made by an earlier file
 *  of the same batch) -- made under that name if there is none yet. */
export type SectionAssign = { partId: string } | { newLabel: string } | { label: string }

/** What moving one object of a plate to another part did. */
export interface SectionMoveResult {
  partId: string
  /** Copies the plate's prints marked, moved onto the new part. */
  moved: number
  /** Copies that could not be marked there: the part had none left to mark. */
  unplaced: number
}

/** A part name not already taken on this project: "X", then "X (2)", "X (3)". */
export function uniqueLabel(label: string, taken: Iterable<string>): string {
  const t = new Set([...taken].map((x) => x.trim().toLowerCase()))
  const base = label.trim()
  if (!t.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) {
    const c = `${base} (${n})`
    if (!t.has(c.toLowerCase())) return c
  }
}

/** The file itself, packed by sliceFile.ts. Absent when it was over the
 *  cap or the platform could not compress -- the import still happens. */
export interface KeptFileInput {
  content: string
  byteSize: number
  storedSize: number
  encoding: 'gzip-base64'
}

export interface SliceImportInput {
  file?: KeptFileInput | null
  fileName: string
  kind: SliceImportKind
  printerModel: string | null
  printerId: string | null
  materialText: string | null
  materialId: string | null
  estMinutes: number | null
  estGrams: number | null
  notes: string[]
  sections: SliceSectionInput[]
  /** A replacement file for ONE failed part. When the file holds a single
   *  object it is linked to this part whatever the slicer called it, and
   *  becomes the slice the part is printed from -- no duplicate row. */
  forPartId?: string | null
  /** Progress marks read from the moves, kept with the import. */
  progress?: ProgressPoint[] | null
  /** The plate's picture and when it was sliced, from the file (0040). */
  thumbnail?: string | null
  slicedAt?: string | null
}

/** What an import did, so the screen can say it rather than guess. */
export interface SliceImportResult {
  importId: string
  /** Build-sheet rows created by this file. */
  partsAdded: number
  /** Rows that already existed and were matched by name -- a re-slice. */
  partsMatched: number
  /** Set when this exact file (same name, same slicer numbers) was already
   *  on the project: nothing new was written, and importId is the earlier
   *  import. The date it first arrived, so the screen can say so. */
  duplicateOf?: string | null
}

/** Two imports are the same file when the name and the slicer's own numbers
 *  agree. Re-uploading a file must never count its print twice. */
export function sameSliceFile(
  a: { fileName: string; estMinutes: number | null; estGrams: number | null },
  b: { fileName: string; estMinutes: number | null; estGrams: number | null },
): boolean {
  const n = (v: number | null) => (v == null ? null : Math.round(Number(v) * 10) / 10)
  // A browser saving the same download twice names it "x (1).bgcode"; the
  // Mac's Finder names a copy "x 1.bgcode" or "x copy.bgcode" (CG, 24 Oct:
  // the same Gahet plate, printed twice). Sizes must match exactly too.
  const name = (f: string) =>
    f
      .trim()
      .toLowerCase()
      .replace(/\s(\(\d+\)|\d+|copy(\s\d+)?)(?=\.[a-z0-9.]+$|$)/, '')
  return (
    name(a.fileName) === name(b.fileName) &&
    n(a.estMinutes) === n(b.estMinutes) &&
    n(a.estGrams) === n(b.estGrams)
  )
}

/* ---- the selling side ------------------------------------------------- */
/**
 * What a shop makes for itself and sells, rather than what somebody
 * commissioned. See 0014_selling.sql for why design cost lives on the
 * product and production cost is frozen on the batch.
 */

/** Where a shop sells, and what that place takes. */
export interface ChannelRow {
  id: string
  name: string
  /** Percent of the sale price, 0..100. */
  fee_pct: number
  /** Taken per sale regardless of size -- listing and processing fees. */
  fee_flat: number
  archived: number
}

export interface ChannelInput {
  id?: string
  name: string
  feePct: number
  feeFlat: number
  archived?: boolean
}

/** A run of units, made on a day, at a cost that never moves again. */
export interface BatchRow {
  id: string
  product_id: string
  job_id: string | null
  units_made: number
  unit_cost: number
  made_on: string
  note: string | null
  /** Legacy free-text color or version (0054). Migration 0057 turned every
   *  one into a color; kept so nothing typed is ever lost. */
  label?: string | null
  /** The color of every piece in this batch, from the shop's list (0057).
   *  Null: not said yet. */
  color_id?: string | null
  units_sold: number
  units_left: number
  /** Held for someone, not free to sell (0046). Not in units_left. */
  units_reserved?: number
  units_donated?: number
  revenue: number
  fees: number
  cost_of_sold: number
  /** Shipping the buyers paid, and what the labels cost (0041). */
  shipping_charged?: number
  shipping_cost?: number
  /**
   * True when the unit cost was typed rather than derived from logged runs
   * and hours -- stock that existed before Guma did. Guma still counts it,
   * and still says which number it is standing on.
   *
   * Derived from job_id rather than stored: a batch with no job behind it
   * is exactly one whose cost nobody can check. A stored flag would be a
   * second version of the same fact, free to disagree with the first.
   */
  estimated: boolean
}

export interface BatchInput {
  id?: string
  productId: string
  jobId?: string | null
  unitsMade: number
  unitCost: number
  madeOn: string
  note?: string | null
  /** Legacy color or version text (0054). Left out on an edit: kept. */
  label?: string | null
  /** The pieces' color (0057). Left out on an edit: kept as it is. */
  colorId?: string | null
}

/** A thing the shop makes more than once, with every batch of it. */
export interface ProductRow {
  id: string
  name: string
  design_job_id: string | null
  design_cost: number | null
  design_hours: number | null
  archived: number
  /** The family it sits in, e.g. Maui (0057). Null: not grouped yet. */
  family_id?: string | null
  /** Its scale, e.g. "1:465k" (0057). */
  scale?: string | null
  /** Started from In-house, and not on the Shelf until something is (0059). */
  making_only?: number
  /** How many pieces make one: a full island set is 8 (0059). Null is 1. */
  set_of?: number | null
  /** The cover picture -- the first of `photos` -- as a data: URL. */
  photo?: string | null
  /** Every picture, cover first (0042). */
  photos?: ProductPhoto[]
  batches: BatchRow[]
}

/** One picture of a product. `import_id` is the plate it came from, if any. */
export interface ProductPhoto {
  id: string
  image: string
  import_id: string | null
}

export interface ProductInput {
  id?: string
  name: string
  designJobId?: string | null
  designCost?: number | null
  designHours?: number | null
  archived?: boolean
  /** A line started from In-house: off the Shelf until something is on it. */
  makingOnly?: boolean
  /** How many pieces make one. Only read when the product is new. */
  setOf?: number | null
}

export interface SaleRow {
  id: string
  batch_id: string
  channel_id: string | null
  channel_name: string | null
  units: number
  unit_price: number
  fee_total: number
  sold_on: string
  note: string | null
  /** What the buyer paid for shipping, and what the label cost (0041). */
  shipping_charged?: number
  shipping_cost?: number
  /** Sold, donated, or held for someone (0046). Missing reads as sold. */
  kind?: SaleKind
  /** Who it went to, when anyone was named. */
  client_id?: string | null
  client_name?: string | null
  /** When "how are you enjoying it" was asked. */
  followed_up_on?: string | null
}

/** Rename a product, or change or clear its picture. */
export interface ProductPatch {
  name?: string
  /** Put it in a family, or null to take it out. Its series follows the family. */
  familyId?: string | null
  /** "1:465k"; blank clears it. */
  scale?: string | null
}

/**
 * One color in the shop's shared list (0057). Batches and Etsy choices point
 * at it, so renaming it renames it everywhere.
 */
export interface ShopColor {
  id: string
  name: string
  /** '#2f7fd6', or null before a swatch is picked. */
  hex: string | null
  /** Etsy's own color name it is filed under (Blue, Green, ...). */
  etsy_color: string | null
  sort: number
  archived: number
}

export interface ColorInput {
  name?: string
  hex?: string | null
  etsyColor?: string | null
  archived?: boolean
}

/**
 * Everything of one design you sell, e.g. Maui in every size and color
 * (0057). Sits in a series; its products are the sizes or versions.
 */
export interface ProductFamily {
  id: string
  name: string
  series_id: string | null
  sort: number
  archived: number
  /** The project its new prints are recorded on (0059), once it has one. */
  job_id?: string | null
}

export interface FamilyInput {
  name?: string
  seriesId?: string | null
  archived?: boolean
  /** The project its new prints are recorded on (0059). */
  jobId?: string | null
}

export interface SaleInput {
  id?: string
  batchId: string
  channelId: string | null
  units: number
  unitPrice: number
  soldOn: string
  note?: string | null
  /** What the buyer paid for shipping (comes in) and what the label cost
   *  you (goes out). Both default to 0. */
  shippingCharged?: number
  shippingCost?: number
  /** Sold (default), donated, or reserved for someone (0046). */
  kind?: SaleKind
  /** Who it went to. Optional for a sale or a donation; a reservation needs it. */
  person?: PersonInput | null
}

/** Settling a reservation: it was paid for, or given. */
export interface SettleInput {
  as: 'sale' | 'donation'
  unitPrice: number
  channelId: string | null
  soldOn: string
}

/** One Shelf piece in someone's history, for the Clients screen. */
export interface ClientShelfRow {
  saleId: string
  product: string
  kind: SaleKind
  units: number
  unitPrice: number
  soldOn: string
  followedUpOn: string | null
}

/** A series: the shop's own body of work, holding projects the way a client
 *  holds theirs. Nests -- BathyTopo › Hawaiian Islands. See 0026_series.sql. */
export interface SeriesRow {
  id: string
  name: string
  brief: string | null
  parentId: string | null
  createdAt: string
  archivedAt: string | null
}

export interface SeriesInput {
  name?: string
  brief?: string | null
  parentId?: string | null
  archived?: boolean
}

/**
 * Material set aside for a project (0030_stock_holds.sql). `remaining` is
 * what is still held once the project's own print runs have drawn on it;
 * only projects in Scheduled, In build or Review appear at all.
 */
export interface StockHoldRow {
  jobId: string
  ref: string
  title: string
  phase: JobPhase
  materialId: string
  held: number
  used: number
  remaining: number
}

export interface StockHoldInput {
  materialId: string
  units: number
}

/** "Set aside 699g PLA Black, 132g PETG." -- one wording, both backends. */
export function describeHolds(
  holds: { name: string; unit: string; units: number }[],
): string {
  if (holds.length === 0) return 'Released the material set aside for this project.'
  return `Set aside ${holds.map((h) => `${Math.round(h.units).toLocaleString()}${h.unit} ${h.name}`).join(', ')}.`
}

/**
 * A stored quote total, taken back to before tax and before discount. The
 * tax rate comes from the quote's own frozen rates; a draft (no snapshot)
 * falls back to treating the total as pre-tax, which errs toward flagging.
 */
export function quoteBases(
  total: number | null,
  snapshot: unknown,
  discountPct: number | null | undefined,
): { preTax: number | null; listPrice: number | null } {
  if (total == null) return { preTax: null, listPrice: null }
  let snap: unknown = snapshot
  if (typeof snap === 'string') {
    try {
      snap = JSON.parse(snap)
    } catch {
      snap = null
    }
  }
  const tax = Number((snap as { rates?: { taxPct?: number } } | null)?.rates?.taxPct ?? 0) || 0
  const preTax = Number(total) / (1 + tax / 100)
  const d = Number(discountPct ?? 0) || 0
  const listPrice = d > 0 && d < 100 ? preTax / (1 - d / 100) : preTax
  const r = (n: number) => Math.round(n * 100) / 100
  return { preTax: r(preTax), listPrice: r(listPrice) }
}

/* ---- what each print made (0039) ------------------------------------- */

/** Where one object off a print is: made and not yet placed, failed, on the
 *  shelf, in an assembly, or kept (not for sale). */
export type MadeStatus = 'made' | 'failed' | 'shelved' | 'assembled' | 'kept'

export interface MadeItemRow {
  id: string
  jobId: string
  runId: string | null
  sectionId: string | null
  label: string
  grams: number | null
  unitCost: number
  status: MadeStatus
  assemblyId: string | null
  batchId: string | null
  note: string | null
  createdAt: string
  placedAt: string | null
  /** When the print it came off was printed, and from which file. */
  printedOn: string | null
  fileName: string | null
}

/** One piece as the In-house page reads it (0059): the line and color it is
 *  in, from its Shelf batch when it has one, else from the piece itself. */
export interface MakingItem {
  id: string
  jobId: string
  runId: string | null
  label: string
  unitCost: number
  /** 'done' is in a finished set; 'set' is in one still being put together. */
  status: 'made' | 'failed' | 'shelved' | 'kept' | 'set' | 'done'
  productId: string | null
  colorId: string | null
  printedOn: string | null
}

/** Every in-house piece, and the stopped prints that left none behind. */
export interface MakingData {
  items: MakingItem[]
  lostRuns: { runId: string; jobId: string }[]
}

/** One object of a print, as recorded with the print. */
export interface MadeItemInput {
  sectionId: string | null
  label: string
  grams: number | null
  unitCost: number
  failed: boolean
  note?: string | null
}

export interface AssemblyRow {
  id: string
  jobId: string
  name: string
  needs: { label: string; qty: number }[]
  status: 'open' | 'done'
  batchId: string | null
  createdAt: string
  doneAt: string | null
}

export interface AssemblyInput {
  id?: string
  name: string
  needs: { label: string; qty: number }[]
}

/** Where items go: onto the shelf as a product (an existing one, or a new
 *  one by name), into an open assembly, kept, or back to "made". */
export type ItemPlace =
  | {
      kind: 'shelf'
      productId: string | null
      name?: string
      madeOn: string
      /** The pieces' color (0057). One call per color. */
      colorId?: string | null
      /** A new product goes into this family. */
      familyId?: string | null
      /** A new product carries the design that went into it, once. */
      designCost?: number | null
      designHours?: number | null
    }
  | { kind: 'assembly'; assemblyId: string }
  | { kind: 'kept' }
  | { kind: 'back' }

/** What a print's objects must look like before they are written. */
export function validateMadeItems(items: MadeItemInput[]): void {
  for (const it of items) {
    if (!it.label.trim()) throw new Error('Every object needs a name.')
    if (!Number.isFinite(it.unitCost) || it.unitCost < 0) throw new Error('An object cannot cost less than nothing.')
    if (it.grams != null && (!Number.isFinite(it.grams) || it.grams < 0)) throw new Error('Grams cannot be negative.')
  }
}

/** The batch note for items shelved together: "2 × Maui BATHY 3x". */
export function shelfNote(labels: string[]): string {
  const by = new Map<string, number>()
  for (const l of labels) by.set(l, (by.get(l) ?? 0) + 1)
  return [...by].map(([l, n]) => `${n} × ${l}`).join(', ')
}

/* ---- equipment and hardware (0043) ------------------------------------ */
export type EquipmentKind = 'dryer' | 'wash_cure' | 'fume' | 'enclosure' | 'iron' | 'heat_gun' | 'dehumidifier' | 'other'
export type EquipmentTracking = 'hours' | 'printers' | 'overhead'

export interface EquipmentRow {
  id: string
  name: string
  kind: EquipmentKind
  tracking: EquipmentTracking
  watts: number | null
  price: number | null
  lifeHours: number | null
  archived: boolean
  /** The printers it serves, when it rides along with them. */
  printerIds: string[]
}

export interface EquipmentInput {
  id?: string
  name: string
  kind: EquipmentKind
  tracking: EquipmentTracking
  watts: number | null
  price: number | null
  lifeHours: number | null
  printerIds: string[]
}

export interface EquipmentUseRow {
  id: string
  equipmentId: string
  equipmentName: string
  hours: number
  usedOn: string | null
  note: string | null
}

export interface EquipmentUseInput {
  equipmentId: string
  hours: number
  usedOn: string | null
  note: string | null
}

export interface HardwareRow {
  id: string
  name: string
  unitCost: number
  markupPct: number
  /** On hand now: what was counted, less everything used since. */
  available: number
  used: number
  reorderAt: number
  archived: boolean
}

export interface HardwareInput {
  id?: string
  name: string
  unitCost: number
  markupPct: number
  /** How many are on hand right now. */
  onHand: number
  reorderAt: number
}

export interface HardwareUseRow {
  id: string
  itemId: string
  itemName: string
  qty: number
  unitCost: number
  source: 'manual' | 'assembly'
  assemblyId: string | null
  note: string | null
  createdAt: string
}

export interface HardwareUseInput {
  itemId: string
  qty: number
  note: string | null
}

/** Everything equipment and hardware about one project. */
export interface JobExtras {
  equipment: EquipmentUseRow[]
  hardware: HardwareUseRow[]
  partHardware: { partId: string; itemId: string; perCopy: number }[]
  assemblyHardware: { assemblyId: string; itemId: string; perUnit: number }[]
}

/** Shared validation, so the two backends cannot disagree. */
export function validateEquipment(next: EquipmentInput): EquipmentInput {
  const name = next.name.trim()
  if (!name) throw new Error('Equipment needs a name.')
  const num = (v: number | null, what: string, positive = false) => {
    if (v == null || (v as unknown) === '') return null
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0 || (positive && n === 0)) throw new Error(`${what} must be ${positive ? 'more than zero' : 'zero or more'}.`)
    return n
  }
  return {
    ...next,
    name,
    watts: num(next.watts, 'Power'),
    price: num(next.price, 'Price'),
    lifeHours: num(next.lifeHours, 'Expected life', true),
    printerIds: next.tracking === 'printers' ? [...new Set(next.printerIds)] : [],
  }
}

export function validateHardware(next: HardwareInput): HardwareInput {
  const name = next.name.trim()
  if (!name) throw new Error('Hardware needs a name.')
  for (const [v, what] of [
    [next.unitCost, 'Cost per unit'],
    [next.markupPct, 'Markup'],
    [next.onHand, 'On hand'],
    [next.reorderAt, 'Reorder point'],
  ] as const)
    if (!Number.isFinite(Number(v)) || Number(v) < 0) throw new Error(`${what} must be zero or more.`)
  return { ...next, name, unitCost: Number(next.unitCost), markupPct: Number(next.markupPct), onHand: Number(next.onHand), reorderAt: Number(next.reorderAt) }
}

/* ---- the Print Inbox (0047) ------------------------------------------ */

/** What Connect (or any printer log) says about one print. Never edited. */
export interface InboxFacts {
  /** Connect's job number on that printer. */
  job?: number | null
  /** Objects cancelled mid-print in Connect ("Cancel objects"). */
  cancelled?: string[]
  /** What the printer measured off each spool. */
  spools?: { name: string; material: string | null; grams: number }[]
  /** Anything else worth showing: "printing time far longer than sliced". */
  notes?: string[]
}

/** How one object on the plate came off, as the shop judged it. */
export type InboxObjectCall = 'good' | 'failed'

/** The shop's decision on one print. Every field optional until approved. */
export interface InboxDecision {
  /** The project it belongs to. */
  jobId?: string | null
  /** The spool it really ran on, when not the file's. */
  materialId?: string | null
  /** Per object, by label as in the file. Missing means good on a finished
   *  print and failed on a stopped one. */
  objects?: Record<string, InboxObjectCall>
  /** A person has looked at the print and said how it came off. Nothing is
   *  approved without it -- "I still need to be asked if the print was a
   *  success or failure based on the post print inspection" (CG, 23 Nov).
   *  Set only by the person, in the app; no assistant tool can set it. */
  inspected?: boolean
  /** Why what failed failed: "quality", "adhesion", or the shop's words. */
  reason?: string | null
  /** In-house work: the assembly the good pieces go into. Older decisions
   *  carry this; newer ones say it as `place`. */
  assemblyId?: string | null
  /** In-house work: where the good pieces go (CG, 25 Nov: "the piece can
   *  go to the shelf to be sold"). None: they wait in Made. */
  place?: InboxPlace | null
  note?: string | null
  /** In-house work by family (0059): the size and layout each piece is (a
   *  product's id, by label), and the color of all of them. */
  lines?: Record<string, string>
  colorId?: string | null
  /** The machine it ran on, chosen by the person when the file's printer
   *  matches none of the shop's (CG, 6 Dec: sliced for the wrong XL). */
  printerId?: string | null
}

/** Where a print's good pieces go once approved -- the same places the
 *  project's Made list sends them. A new product is named (or takes the
 *  first piece's name); one of the same name already on the Shelf is used
 *  rather than a second made. */
export type InboxPlace =
  | { kind: 'shelf'; productId: string | null; name?: string | null }
  | { kind: 'assembly'; assemblyId: string }
  | { kind: 'kept' }

export function placeOf(d: Pick<InboxDecision, 'place' | 'assemblyId'>): InboxPlace | null {
  if (d.place) return d.place
  return d.assemblyId ? { kind: 'assembly', assemblyId: d.assemblyId } : null
}

export type InboxStatus = 'new' | 'approved' | 'ignored'

export interface InboxRow {
  id: string
  sourceRef: string
  printerId: string | null
  fileId: string | null
  fileName: string
  startedAt: string | null
  endedAt: string | null
  state: 'finished' | 'stopped'
  minutes: number | null
  facts: InboxFacts
  suggestedJobId: string | null
  suggestReason: string | null
  decision: InboxDecision
  status: InboxStatus
  runId: string | null
  decidedAt: string | null
  createdAt: string
  /** From the kept file, for the screen: the objects on the plate, and the
   *  slicer's estimate. Null when the file was not kept. */
  objects: PlateObjectSummary[] | null
  estMinutes: number | null
  estGrams: number | null
  materialText: string | null
}

/** One object on a kept plate. `sizes` is empty when the file gives no
 *  outline, and missing when nobody has looked (kept before 22 Dec 2026). */
export interface PlateObjectSummary {
  label: string
  qty: number
  estGrams: number | null
  sizes?: PieceSize[]
}

export interface InboxAddInput {
  sourceRef: string
  printerId: string | null
  fileId: string | null
  fileName: string
  startedAt: string | null
  endedAt: string | null
  state: 'finished' | 'stopped'
  minutes: number | null
  facts: InboxFacts
  suggestedJobId: string | null
  suggestReason: string | null
  /** A starting decision -- the suggestion, a remembered spool. */
  decision?: InboxDecision
}

/** Read a stored JSON column back, never throwing on a bad value. */
export function parseJsonObject<T extends object>(text: string | null | undefined): T {
  try {
    const v = JSON.parse(text ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : ({} as T)
  } catch {
    return {} as T
  }
}

/** The slice summary an inbox row shows, read from a kept file's payload. */
export function inboxFileSummary(payload: string | null | undefined): Pick<InboxRow, 'objects' | 'estMinutes' | 'estGrams' | 'materialText'> {
  const p = parseJsonObject<Partial<Omit<SliceImportInput, 'sections'>> & { sections?: PlateObjectSummary[] }>(payload)
  if (!p.sections) return { objects: null, estMinutes: null, estGrams: null, materialText: null }
  return {
    objects: p.sections.map((s) => ({ label: s.label, qty: Math.max(1, s.qty || 1), estGrams: s.estGrams ?? null, ...(s.sizes ? { sizes: s.sizes } : {}) })),
    estMinutes: p.estMinutes ?? null,
    estGrams: p.estGrams ?? null,
    materialText: p.materialText ?? null,
  }
}

/** A photo of a print (0049): the printer's camera at the end, or start. */
export type InboxPhotoKind = 'camera_last' | 'camera_first'
export interface InboxPhoto {
  kind: InboxPhotoKind
  takenAt: string | null
  /** A data: URL (JPEG). */
  data: string
}
/** What a print can be judged by: the plate the file says, the photos the
 *  printer took. */
export interface InboxPictures {
  plate: string | null
  photos: InboxPhoto[]
}

/** Only a JPEG or PNG data: URL, and not a huge one: a photo goes in a
 *  database row. */
export function checkPhotoData(data: string): void {
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) throw new Error('That is not a photo Guma can keep (JPEG, PNG or WebP).')
  if (data.length > 2_500_000) throw new Error('That photo is too big to keep — resize it to about 1280 pixels wide first.')
}

/* ------------------------------------------------------------------ *
 * Etsy listings (0053). A listing is a Shelf product with more said
 * about it; see src/lib/listing.ts for the rules it must meet.
 * ------------------------------------------------------------------ */

export type EtsyState = 'none' | 'draft' | 'active' | 'inactive' | 'sold_out'
export type ListingStatus = 'draft' | 'ready' | 'listed' | 'retired'
export type ProductMediaKind = 'photo' | 'video' | 'handout'

export interface ProductMediaRow {
  id: string
  kind: ProductMediaKind
  path: string
  sort: number
}

export interface ProductEventRow {
  id: string
  at: string
  tool: string
  listing_id: string | null
  result: string
  detail: string | null
}

/** A Shelf product with its listing fields. Shape of src/lib/listing.ts's
 *  ListingFields, plus what the app and the pricing need. */
export interface ProductListing {
  id: string
  name: string
  archived: boolean
  design_job_id: string | null
  listing_title: string | null
  series_id: string | null
  material_id: string | null
  printer_id: string | null
  grams_per_unit: number | null
  print_hours_per_unit: number | null
  finishing_hours_per_unit: number | null
  size_l_mm: number | null
  size_w_mm: number | null
  size_h_mm: number | null
  /** The parcel it ships in, for Etsy's calculated shipping. */
  package_l_mm: number | null
  package_w_mm: number | null
  package_h_mm: number | null
  weight_packed_g: number | null
  price: number | null
  price_basis: unknown | null
  shipping_cost: number | null
  made_to_order: boolean
  listing_quantity: number | null
  /** Shelf stock: units free to sell (batches minus sold, given, held). */
  units_left: number
  processing_days: number | null
  description_md: string | null
  tags: string[]
  has_magnets: boolean
  uses_copernicus: boolean
  when_made: string | null
  etsy_taxonomy_id: string | null
  etsy_shipping_profile_id: string | null
  etsy_readiness_state_id: string | null
  etsy_return_policy_id: string | null
  etsy_listing_id: string | null
  etsy_state: EtsyState
  etsy_last_synced_at: string | null
  listing_status: ListingStatus
  publish_approved_at: string | null
  publish_approved_hash: string | null
  updated_at: string | null
  created_at: string
  media: ProductMediaRow[]
}

/** What a person or a tool may change. Etsy's own state is set only by the
 *  Etsy calls (setProductEtsy), approval only by the app. */
export interface ProductListingPatch {
  name?: string
  listing_title?: string | null
  series_id?: string | null
  design_job_id?: string | null
  material_id?: string | null
  printer_id?: string | null
  grams_per_unit?: number | null
  print_hours_per_unit?: number | null
  finishing_hours_per_unit?: number | null
  size_l_mm?: number | null
  size_w_mm?: number | null
  size_h_mm?: number | null
  package_l_mm?: number | null
  package_w_mm?: number | null
  package_h_mm?: number | null
  weight_packed_g?: number | null
  shipping_cost?: number | null
  made_to_order?: boolean
  listing_quantity?: number | null
  processing_days?: number | null
  description_md?: string | null
  tags?: string[]
  has_magnets?: boolean
  uses_copernicus?: boolean
  when_made?: string | null
  etsy_taxonomy_id?: string | null
  etsy_shipping_profile_id?: string | null
  etsy_readiness_state_id?: string | null
  etsy_return_policy_id?: string | null
  listing_status?: ListingStatus
}

export const LISTING_PATCH_FIELDS = [
  'name', 'listing_title', 'series_id', 'design_job_id', 'material_id', 'printer_id', 'grams_per_unit',
  'print_hours_per_unit', 'finishing_hours_per_unit', 'size_l_mm', 'size_w_mm', 'size_h_mm',
  'package_l_mm', 'package_w_mm', 'package_h_mm', 'weight_packed_g', 'shipping_cost', 'made_to_order', 'listing_quantity', 'processing_days',
  'description_md', 'tags', 'has_magnets', 'uses_copernicus', 'when_made', 'etsy_taxonomy_id',
  'etsy_shipping_profile_id', 'etsy_readiness_state_id', 'etsy_return_policy_id', 'listing_status',
] as const satisfies readonly (keyof ProductListingPatch)[]

export interface ProductEtsyPatch {
  etsy_listing_id?: string | null
  etsy_state?: EtsyState
  etsy_last_synced_at?: string | null
  listing_status?: ListingStatus
  price?: number | null
  price_basis?: unknown | null
}

export interface EtsyProfile {
  id: string
  title: string
  /** Anything else worth showing: processing days, return window. */
  detail?: string
  /** Shipping profiles only: Etsy's profile_type. Calculated shipping prices
   *  the label from the parcel, so the listing must carry its weight and
   *  size. Missing on profiles saved before Guma read it. */
  kind?: 'manual' | 'calculated'
}

export interface EtsyConnectionRow {
  etsy_user_id: string | null
  etsy_shop_id: string | null
  etsy_shop_name: string | null
  token_expires_at: string | null
  refresh_expires_at: string | null
  connected_at: string | null
  shipping_profiles: EtsyProfile[]
  readiness_states: EtsyProfile[]
  return_policies: EtsyProfile[]
  synced_at: string | null
}

export interface EtsyTaxonomyRow {
  taxonomy_id: string
  parent_id: string | null
  name: string
  path: string
  level: number
}

/** A JSON column read back, or the fallback when it is not valid JSON. */
export function parseJsonList<T>(v: unknown, fallback: T[] = []): T[] {
  if (Array.isArray(v)) return v as T[]
  if (typeof v !== 'string' || !v) return fallback
  try {
    const x = JSON.parse(v)
    return Array.isArray(x) ? (x as T[]) : fallback
  } catch {
    return fallback
  }
}

const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const strOrNull = (v: unknown): string | null => (v === null || v === undefined || String(v).trim() === '' ? null : String(v))

/** A products row (either backend) as a ProductListing. */
export function listingFromRow(r: Record<string, any>, unitsLeft: number, media: ProductMediaRow[]): ProductListing {
  let basis: unknown = null
  if (r.price_basis) {
    try {
      basis = typeof r.price_basis === 'string' ? JSON.parse(r.price_basis) : r.price_basis
    } catch {
      basis = null
    }
  }
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    archived: !!Number(r.archived ?? 0) || r.archived === true,
    design_job_id: strOrNull(r.design_job_id),
    listing_title: strOrNull(r.listing_title),
    series_id: strOrNull(r.series_id),
    material_id: strOrNull(r.material_id),
    printer_id: strOrNull(r.printer_id),
    grams_per_unit: numOrNull(r.grams_per_unit),
    print_hours_per_unit: numOrNull(r.print_hours_per_unit),
    finishing_hours_per_unit: numOrNull(r.finishing_hours_per_unit),
    size_l_mm: numOrNull(r.size_l_mm),
    size_w_mm: numOrNull(r.size_w_mm),
    size_h_mm: numOrNull(r.size_h_mm),
    package_l_mm: numOrNull(r.package_l_mm),
    package_w_mm: numOrNull(r.package_w_mm),
    package_h_mm: numOrNull(r.package_h_mm),
    weight_packed_g: numOrNull(r.weight_packed_g),
    price: numOrNull(r.price),
    price_basis: basis,
    shipping_cost: numOrNull(r.shipping_cost),
    made_to_order: r.made_to_order === true || Number(r.made_to_order) === 1,
    listing_quantity: numOrNull(r.listing_quantity),
    units_left: Math.max(0, Number(unitsLeft) || 0),
    processing_days: numOrNull(r.processing_days),
    description_md: r.description_md ?? null,
    tags: parseJsonList<string>(r.tags).map(String),
    has_magnets: r.has_magnets === true || Number(r.has_magnets) === 1,
    uses_copernicus: r.uses_copernicus === true || Number(r.uses_copernicus) === 1,
    when_made: strOrNull(r.when_made),
    etsy_taxonomy_id: strOrNull(r.etsy_taxonomy_id),
    etsy_shipping_profile_id: strOrNull(r.etsy_shipping_profile_id),
    etsy_readiness_state_id: strOrNull(r.etsy_readiness_state_id),
    etsy_return_policy_id: strOrNull(r.etsy_return_policy_id),
    etsy_listing_id: strOrNull(r.etsy_listing_id),
    etsy_state: (r.etsy_state ?? 'none') as EtsyState,
    etsy_last_synced_at: strOrNull(r.etsy_last_synced_at),
    listing_status: (r.listing_status ?? 'draft') as ListingStatus,
    publish_approved_at: strOrNull(r.publish_approved_at),
    publish_approved_hash: strOrNull(r.publish_approved_hash),
    updated_at: strOrNull(r.updated_at),
    created_at: String(r.created_at ?? ''),
    media: [...media].sort((a, b) => (a.kind === b.kind ? a.sort - b.sort : a.kind.localeCompare(b.kind))),
  }
}

/**
 * A patch as column values. Booleans become 0/1 on the desktop (`asBool`
 * says how), tags become JSON text. Unknown keys are dropped: the list of
 * what may be changed is LISTING_PATCH_FIELDS, nothing else.
 */
export function listingPatchColumns(p: ProductListingPatch, asBool: (b: boolean) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of LISTING_PATCH_FIELDS) {
    if (!(k in p)) continue
    const v = (p as Record<string, unknown>)[k]
    if (k === 'name') {
      const name = String(v ?? '').trim()
      if (!name) throw new Error('A product needs a name.')
      out.name = name
    } else if (k === 'tags') out.tags = JSON.stringify((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean))
    else if (k === 'made_to_order' || k === 'has_magnets' || k === 'uses_copernicus') out[k] = asBool(!!v)
    else if (k === 'listing_status') {
      if (!['draft', 'ready', 'listed', 'retired'].includes(String(v))) throw new Error(`listing_status must be draft, ready, listed or retired.`)
      out[k] = v
    } else if (/_mm$|_g$|_unit$|^shipping_cost$/.test(k)) {
      const n = numOrNull(v)
      if (n !== null && n < 0) throw new Error(`${k} cannot be negative.`)
      out[k] = n
    } else if (k === 'listing_quantity' || k === 'processing_days') {
      const n = numOrNull(v)
      if (n !== null && (n < 0 || !Number.isInteger(n))) throw new Error(`${k} must be a whole number, not below zero.`)
      out[k] = n
    } else out[k] = strOrNull(v)
  }
  return out
}

/** Profiles as the app shows them, from Etsy's JSON. */
export function profilesFrom(kind: 'shipping' | 'readiness' | 'returns', results: any[]): EtsyProfile[] {
  return (results ?? []).map((x) => {
    if (kind === 'shipping') {
      const days = x.min_processing_days != null ? ` · ${x.min_processing_days}–${x.max_processing_days} days` : ''
      const kind = x.profile_type === 'calculated' ? 'calculated' : x.profile_type === 'manual' ? 'manual' : undefined
      const detail = [`${x.origin_country_iso ?? ''}${days}`.trim(), kind === 'calculated' ? 'calculated shipping' : ''].filter(Boolean).join(' · ')
      return { id: String(x.shipping_profile_id), title: String(x.title ?? 'Shipping profile'), detail, ...(kind ? { kind } : {}) }
    }
    if (kind === 'readiness') {
      const id = x.readiness_state_definition_id ?? x.readiness_state_id ?? x.id
      const min = x.min_processing_days ?? x.min_processing_time
      const max = x.max_processing_days ?? x.max_processing_time
      return { id: String(id), title: String(x.readiness_state ?? 'processing'), detail: min != null ? `${min}–${max} days` : undefined }
    }
    const window = x.accepts_returns ? `returns within ${x.return_deadline} days` : 'no returns'
    return { id: String(x.return_policy_id), title: x.accepts_exchanges ? `${window}, exchanges` : window, detail: x.accepts_returns ? 'returns accepted' : undefined }
  })
}

/* ------------------------------------------------------------------ *
 * Product lines: one Etsy listing, many Shelf products (CG, 19 Dec 2026)
 * ------------------------------------------------------------------ */

export interface LineMediaRow {
  id: string
  kind: ProductMediaKind
  path: string
  sort: number
  /** Set once the file is on the listing. */
  etsy_image_id: string | null
}

/** One choice a buyer can pick: a Shelf product, or one batch label of it. */
export interface LineMember {
  id: string
  product_id: string
  product_name: string
  /** Legacy: only the batches with this label count as its stock. */
  batch_label: string | null
  /** Only the batches in this color count as its stock (0057). Wins over batch_label. */
  color_id: string | null
  axis1_value: string
  axis2_value: string | null
  sku: string
  photo_path: string | null
  units_left: number
  price: number | null
  price_basis: unknown | null
  has_magnets: boolean
  uses_copernicus: boolean
  /** The product's parcel, for a line on calculated shipping. */
  weight_packed_g: number | null
  package_l_mm: number | null
  package_w_mm: number | null
  package_h_mm: number | null
}

export interface ProductLine {
  id: string
  name: string
  scale: string | null
  format: string | null
  series_id: string | null
  /** The family the listing sells from, e.g. Maui (0057). */
  family_id: string | null
  listing_title: string | null
  description_md: string | null
  tags: string[]
  when_made: string | null
  etsy_taxonomy_id: string | null
  etsy_shipping_profile_id: string | null
  etsy_readiness_state_id: string | null
  etsy_return_policy_id: string | null
  etsy_listing_id: string | null
  etsy_state: EtsyState
  etsy_last_synced_at: string | null
  /** The inventory as Guma last sent or adopted it (normalised), or null. */
  etsy_inventory_seen: unknown | null
  axis1_name: string
  axis2_name: string | null
  /** Etsy property per variation: 200 Primary color, 52047899002 Secondary color, 513/514/516 custom. */
  axis1_property_id: number
  axis2_property_id: number
  photo_axis: 1 | 2 | null
  archived: boolean
  created_at: string
  updated_at: string | null
  media: LineMediaRow[]
  members: LineMember[]
}

export interface ProductLinePatch {
  name?: string
  scale?: string | null
  format?: string | null
  series_id?: string | null
  family_id?: string | null
  listing_title?: string | null
  description_md?: string | null
  tags?: string[]
  when_made?: string | null
  etsy_taxonomy_id?: string | null
  etsy_shipping_profile_id?: string | null
  etsy_readiness_state_id?: string | null
  etsy_return_policy_id?: string | null
  axis1_name?: string
  axis2_name?: string | null
  axis1_property_id?: number
  axis2_property_id?: number
  photo_axis?: 1 | 2 | null
  archived?: boolean
}

export const LINE_PATCH_FIELDS = [
  'name', 'scale', 'format', 'series_id', 'family_id', 'listing_title', 'description_md', 'tags', 'when_made', 'etsy_taxonomy_id',
  'etsy_shipping_profile_id', 'etsy_readiness_state_id', 'etsy_return_policy_id', 'axis1_name', 'axis2_name', 'axis1_property_id', 'axis2_property_id', 'photo_axis', 'archived',
] as const satisfies readonly (keyof ProductLinePatch)[]

export interface ProductLineEtsyPatch {
  etsy_listing_id?: string | null
  etsy_state?: EtsyState
  etsy_last_synced_at?: string | null
  etsy_inventory_seen?: unknown | null
}

export interface LineMemberInput {
  /** Leave out to add; give it to change one. */
  id?: string
  product_id: string
  batch_label?: string | null
  color_id?: string | null
  axis1_value: string
  axis2_value?: string | null
  sku: string
  photo_path?: string | null
}

/** The Etsy properties a line's variation can be (checked against taxonomy 1075, 19 Dec 2026). */
export const ETSY_VARIATION_PROPERTIES = new Map<number, string>([
  [200, 'Primary color'],
  [52047899002, 'Secondary color'],
  [513, 'custom'],
  [514, 'custom'],
  [516, 'custom'],
])

/** A patch as column values (booleans per backend, tags as JSON). */
export function linePatchColumns(p: ProductLinePatch, asBool: (b: boolean) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of LINE_PATCH_FIELDS) {
    if (!(k in p)) continue
    const v = (p as Record<string, unknown>)[k]
    if (k === 'name' || k === 'axis1_name') {
      const s = String(v ?? '').trim()
      if (!s) throw new Error(k === 'name' ? 'A product line needs a name.' : 'The first variation needs a name, e.g. Color.')
      out[k] = s
    } else if (k === 'tags') out.tags = JSON.stringify((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean))
    else if (k === 'archived') out.archived = asBool(!!v)
    else if (k === 'axis1_property_id' || k === 'axis2_property_id') {
      const n = Number(v)
      if (!ETSY_VARIATION_PROPERTIES.has(n)) throw new Error(`${k} is one of ${[...ETSY_VARIATION_PROPERTIES.keys()].map((x) => `${x} (${ETSY_VARIATION_PROPERTIES.get(x)})`).join(', ')}.`)
      out[k] = n
    } else if (k === 'photo_axis') {
      if (v !== null && v !== undefined && v !== 1 && v !== 2) throw new Error('photo_axis is 1, 2 or null.')
      out.photo_axis = v ?? null
    } else out[k] = strOrNull(v)
  }
  return out
}

export function lineFromRow(r: Record<string, any>, media: LineMediaRow[], members: LineMember[]): ProductLine {
  let seen: unknown = null
  if (r.etsy_inventory_seen) {
    try {
      seen = typeof r.etsy_inventory_seen === 'string' ? JSON.parse(r.etsy_inventory_seen) : r.etsy_inventory_seen
    } catch {
      seen = null
    }
  }
  const axis = r.photo_axis == null ? null : Number(r.photo_axis)
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    scale: strOrNull(r.scale),
    format: strOrNull(r.format),
    series_id: strOrNull(r.series_id),
    family_id: strOrNull(r.family_id),
    listing_title: strOrNull(r.listing_title),
    description_md: r.description_md ?? null,
    tags: parseJsonList<string>(r.tags).map(String),
    when_made: strOrNull(r.when_made),
    etsy_taxonomy_id: strOrNull(r.etsy_taxonomy_id),
    etsy_shipping_profile_id: strOrNull(r.etsy_shipping_profile_id),
    etsy_readiness_state_id: strOrNull(r.etsy_readiness_state_id),
    etsy_return_policy_id: strOrNull(r.etsy_return_policy_id),
    etsy_listing_id: strOrNull(r.etsy_listing_id),
    etsy_state: (r.etsy_state ?? 'none') as EtsyState,
    etsy_last_synced_at: strOrNull(r.etsy_last_synced_at),
    etsy_inventory_seen: seen,
    axis1_name: String(r.axis1_name ?? 'Color'),
    axis2_name: strOrNull(r.axis2_name),
    axis1_property_id: Number(r.axis1_property_id ?? 513),
    axis2_property_id: Number(r.axis2_property_id ?? 514),
    photo_axis: axis === 1 || axis === 2 ? axis : null,
    archived: r.archived === true || Number(r.archived) === 1,
    created_at: String(r.created_at ?? ''),
    updated_at: strOrNull(r.updated_at),
    media: [...media].sort((a, b) => (a.kind === b.kind ? a.sort - b.sort : a.kind.localeCompare(b.kind))),
    members,
  }
}

/** A member row joined to its product and stock. */
export function memberFromRow(
  r: Record<string, any>,
  product: Pick<ProductListing, 'name' | 'price' | 'price_basis' | 'has_magnets' | 'uses_copernicus' | 'weight_packed_g' | 'package_l_mm' | 'package_w_mm' | 'package_h_mm'>,
  unitsLeft: number,
): LineMember {
  return {
    id: String(r.id),
    product_id: String(r.product_id),
    product_name: product.name,
    batch_label: strOrNull(r.batch_label),
    color_id: strOrNull(r.color_id),
    axis1_value: String(r.axis1_value),
    axis2_value: strOrNull(r.axis2_value),
    sku: String(r.sku),
    photo_path: strOrNull(r.photo_path),
    units_left: Math.max(0, Number(unitsLeft) || 0),
    price: product.price,
    price_basis: product.price_basis,
    has_magnets: product.has_magnets,
    uses_copernicus: product.uses_copernicus,
    weight_packed_g: product.weight_packed_g,
    package_l_mm: product.package_l_mm,
    package_w_mm: product.package_w_mm,
    package_h_mm: product.package_h_mm,
  }
}

/* ------------------------------------------------------------------ *
 * Refusals both backends make, in one wording
 * ------------------------------------------------------------------ */

/** A sent or agreed quote with no total owes no deposit and no balance. */
export const UNPRICED_QUOTE = 'This quote has no price yet, so it cannot be sent or agreed. Open it, price it, and send it from there.'

export const clientHasShelfPieces = (n: number) =>
  `${n} sale${n === 1 ? '' : 's'} on the Shelf ${n === 1 ? 'is' : 'are'} in this person's name. Deleting them would leave ${n === 1 ? 'it' : 'them'} with no name on ${n === 1 ? 'it' : 'them'}. Take the name off on the Shelf first, or rename the client instead.`

/** Why a product cannot be deleted yet, or null. Its listing would stay on
 *  Etsy, still selling, with nothing in Guma that knows about it. */
export function stillOnEtsy(p: { etsy_listing_id: string | null; etsy_state: string | null } | null, line: string | null): string | null {
  if (line) return `It is one of the choices in the product line “${line}”. Take it out of the line first.`
  if (p?.etsy_listing_id && p.etsy_state && p.etsy_state !== 'none')
    return `Etsy listing ${p.etsy_listing_id} (${p.etsy_state.replace('_', ' ')}) is made from this product and would stay on Etsy. Delete the listing on Etsy and check it again from the product's Etsy section, or archive the product instead.`
  return null
}

/** Checked before the old list is cleared: one bad entry must not lose it. */
export function checkMediaKinds(media: { kind: string }[]): void {
  for (const m of media)
    if (!['photo', 'video', 'handout'].includes(m.kind)) throw new Error(`Media kind must be photo, video or handout, not "${m.kind}".`)
}

/** One hold a material: two rows for one spool add up. */
export function mergeHolds(holds: StockHoldInput[]): StockHoldInput[] {
  const by = new Map<string, number>()
  for (const h of holds) if (Number.isFinite(h.units) && h.units > 0) by.set(h.materialId, (by.get(h.materialId) ?? 0) + h.units)
  return [...by].map(([materialId, units]) => ({ materialId, units }))
}

/**
 * Guma's tools, as an MCP server exposes them.
 *
 * WHY THIS SHAPE
 *
 * Guma has one rule: the AI reads the mess, the math stays deterministic. The
 * honest way to hold that line is not to promise it in a prompt — it is to
 * make it structurally impossible. So Guma does not call a model. A model
 * calls Guma.
 *
 * A shop points Claude, or Cursor, or anything else that speaks MCP, at the
 * `guma-mcp` command. The model can then read the shop's rates and projects
 * and ASK GUMA to price something — `price_quote` runs the same
 * `src/lib/pricing.ts` the app runs, against the same rate card, and hands
 * back the same numbers. The model supplies hours and grams. It never
 * supplies a price, because there is no tool that accepts one.
 *
 * That also means Guma ships no API key field, no provider list, no prompt
 * templates, and no GPU requirement. It works with whatever model the shop
 * already pays for, including none.
 *
 * WHAT IS DELIBERATELY MISSING
 *
 * Every one of these is a refusal, not an oversight:
 *
 *   - recording, editing or refunding a payment
 *   - setting a quote to sent / accepted / declined
 *   - changing any rate, markup, deposit percentage or minimum
 *   - taking a draft in (that is the moment a shop agrees to do work)
 *   - deleting anything at all
 *
 * The first three are money. The fourth is a commercial commitment. The fifth
 * is irreversible. A person does those in the app, having looked at them.
 * `writeRefusals` below is the list, and it is exported so a test can prove
 * no tool quietly grows the ability later.
 */
import * as local from '../data.local'
import { priceQuote, makeMoney, type QuoteInputs } from '../pricing'
import {
  JOB_PHASES,
  WORK_KINDS,
  toRateSet,
  type InboxRow,
  type JobPhase,
  type RunOutcome,
  type ShopContext,
  type WorkKind,
} from '../data.types'
import { flagsFor, gatesFor, gateStatus, nextPhase, phaseLabel } from '../gates'
import { todayISO } from '../dates'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { findPlates } from '../plateSync'
import { plateName, withGuesses, type GuessedRow } from '../plateName'
import { sizeWords } from '../pieceSize'
import { addPrinterLogPrint, notReady, photoForPrint } from '../printInbox'
import { assemblyStatus } from '../madeItems'
import { stat, open as openFile } from 'node:fs/promises'
import { createEtsyClient, type ClientDeps, type EtsyClient } from '../etsy/client'
import { keychainStore } from '../etsy/keychain.node'
import { imageSize, videoSeconds } from '../etsy/media'
import * as etsy from '../etsy/listings'
import * as etsyLines from '../etsy/lines'
import { inventoryBody, lineProblems, lineRequiredBlocks, photoLinkProblems, suggestSku } from '../lineListing'
import { productMargin } from '../productPrice'
import { colorStock, shortName } from '../families'
import {
  DEFAULT_TEXTS,
  approvalHash,
  blockProblems,
  draftPayload,
  mergeTexts,
  parseTags,
  requiredBlocks,
  shippingProfileInfo,
  tagProblems,
  titleProblems,
  type MediaFacts,
} from '../listing'
import { LISTING_PATCH_FIELDS, type ProductListing, type ProductListingPatch, type ProductMediaKind } from '../data.types'

export interface ToolDef {
  name: string
  /** Written for a model to read: what it does, and what it will not do. */
  description: string
  inputSchema: Record<string, unknown>
  /** True when calling it changes the database. Drives the read-only mode. */
  writes?: boolean
  handler: (args: Record<string, any>, ctx: ShopContext) => Promise<unknown>
}

/**
 * The capabilities no tool has, each with the reason. Exported so
 * tools.test.ts can assert the surface never grows one by accident — a
 * boundary that is only described in a comment is a boundary that erodes.
 */
export const writeRefusals = [
  { what: 'record, edit or refund a payment', why: 'money' },
  { what: 'set a quote to sent, accepted or declined', why: 'money' },
  { what: 'change a rate, markup, deposit or minimum', why: 'money' },
  { what: 'take a draft in as a real project', why: 'agreeing to do work' },
  { what: 'delete a project, payment, run, part or work entry', why: 'irreversible' },
  { what: 'approve a print from the Print Inbox, or say how one came off', why: 'a person inspects the print' },
  { what: 'publish an Etsy listing (set it active)', why: 'a person approves the listing' },
  { what: 'delete an Etsy listing', why: 'irreversible' },
  { what: 'remove an Etsy image without confirm: true, or the last image of a listing', why: 'a person approves the listing' },
  { what: 'change whether a listing is published while syncing a product line', why: 'a person approves the listing' },
] as const

/** What stands in for a stage on work that has none (0059). */
const BY_FAMILY = 'By family, no stages'

const str = (d: string) => ({ type: 'string', description: d })
/** Nothing Guma is told about is ever below zero. */
const num = (d: string, max?: number) => ({ type: 'number', description: d, minimum: 0, ...(max == null ? {} : { maximum: max }) })
/** A count of whole things, one or more. */
const count = (d: string) => ({ type: 'integer', description: d, minimum: 1 })
const day = (d: string) => ({ type: 'string', format: 'date', description: d })
const moment = (d: string) => ({ type: 'string', format: 'date-time', description: d })
const bool = (d: string) => ({ type: 'boolean', description: d })
/** `mayBeBlank`: required fields where "" is an answer of its own. */
const obj = (props: Record<string, any>, required: string[] = [], mayBeBlank: string[] = []) => ({
  type: 'object',
  properties: Object.fromEntries(
    Object.entries(props).map(([k, p]) => [k, required.includes(k) && !mayBeBlank.includes(k) && p.type === 'string' && !p.enum ? { ...p, minLength: 1 } : p]),
  ),
  required,
  additionalProperties: false,
})

/** Money as the shop writes it, so a model quoting a figure back to a person
 *  quotes it in their currency rather than reformatting it into someone
 *  else's. */
function fmt(ctx: ShopContext) {
  const rates = toRateSet(ctx.rateCard, ctx.shop)
  return makeMoney(rates.currency, rates.locale).money
}

/** A material or printer that is not the shop's used to price as nothing, and
 *  the quote came back low with no warning. Retired printers count: a print
 *  can be recorded on the machine it really ran on. */
function knownMaterial(ctx: ShopContext, id: unknown) {
  if (!id) return null
  const m = ctx.materials.find((x) => x.id === id)
  if (!m) throw new Error(`No material ${id}. guma_shop lists the materials with their ids.`)
  return m
}
function knownPrinter(ctx: ShopContext, id: unknown) {
  if (!id) return null
  const p = ctx.printers.find((x) => x.id === id)
  if (!p && !ctx.printerRows.some((x) => x.id === id)) throw new Error(`No printer ${id}. guma_shop lists the printers with their ids.`)
  return p ?? null
}

function quoteInputsFrom(a: Record<string, any>, revisions: number): QuoteInputs {
  return {
    assetOrigin: a.asset_origin ?? 'model',
    designBilling: a.design_billing ?? 'hourly',
    designQty: Number(a.design_hours ?? 0),
    revisions: Number(a.revisions ?? revisions),
    quantity: Number(a.quantity ?? 1),
    unitsPerPart: Number(a.material_per_part ?? 0),
    printHrsPerPart: Number(a.print_hours_per_part ?? 0),
    finishingHrs: Number(a.finishing_hours ?? 0),
    rush: Boolean(a.rush ?? false),
    flatEach: Number(a.flat_each ?? 0),
    discountPct: Number(a.discount_pct ?? 0),
  }
}

const QUOTE_PROPS = {
  asset_origin: {
    type: 'string',
    enum: ['model', 'fix', 'ready'],
    description:
      "'model' = you build it from nothing (most jobs, biggest design line). 'fix' = the client sent a file that will not print as-is. 'ready' = print-ready, no design line.",
  },
  design_billing: { type: 'string', enum: ['hourly', 'flat', 'none'] },
  design_hours: num('Design and modeling hours. Ignored when asset_origin is "ready".'),
  revisions: num('Revision rounds included. Defaults to the shop\'s own number.'),
  quantity: count('How many pieces.'),
  material_id: str('Material id from guma_shop. Omit to leave the material line unpriced.'),
  printer_id: str('Printer id from guma_shop.'),
  material_per_part: num('Grams (or mL for resin) of material per single piece.'),
  print_hours_per_part: num('Machine hours per single piece.'),
  finishing_hours: num('Total post-processing hours across the whole job.'),
  rush: bool('Applies the shop’s rush surcharge.'),
  flat_each: num('An agreed price per piece. Replaces the material/machine lines entirely.'),
  discount_pct: num('Percentage off, applied after rush and before tax.', 100),
}

export function buildTools(): ToolDef[] {
  return [
    {
      name: 'guma_shop',
      description:
        'The shop itself: its name, currency, tax, rate card, materials (with ids and cost per unit) and printers (with ids, hourly rate and wear). Read this first — the ids here are what every other tool expects, and the rates here are the only rates that exist. Never invent a rate that is not in this response.',
      inputSchema: obj({}),
      handler: async (_a, ctx) => ({
        shop: {
          name: ctx.shop.name,
          legal_name: ctx.shop.legal_name,
          currency: ctx.shop.currency,
          locale: ctx.shop.locale,
          tax_label: ctx.shop.tax_label,
          tax_pct: ctx.shop.tax_pct,
          quote_valid_days: ctx.shop.quote_valid_days,
          lead_days: ctx.shop.lead_days,
        },
        rates: toRateSet(ctx.rateCard, ctx.shop),
        materials: ctx.materials,
        printers: ctx.printers,
        today: todayISO(),
      }),
    },

    {
      name: 'guma_price_quote',
      description:
        'Price a job using the shop’s own rate card and Guma’s pricing engine, and return every line with the arithmetic behind it, plus what the job actually COSTS the shop — material, power, machine wear, overhead, an allowance for failed plates, and their own hours. This is the ONLY way to get a number out of Guma, and it writes nothing. Do not compute a price yourself and do not round, adjust or "sanity check" what comes back. The cost block is owner-only and must never appear on anything a client sees; if missing_costs is non-empty, the cost is understated and the margin overstated, so say which lines are missing rather than quoting the margin as fact.',
      inputSchema: obj(QUOTE_PROPS),
      handler: async (a, ctx) => {
        const rates = toRateSet(ctx.rateCard, ctx.shop)
        const material = knownMaterial(ctx, a.material_id)
        const printer = knownPrinter(ctx, a.printer_id)
        if (a.printer_id && !printer) throw new Error('That printer is retired, so it cannot be quoted on. Pick one from guma_shop.')
        // The shop's own number of rounds, as the draft and the app use it.
        const q = priceQuote(quoteInputsFrom(a, Number(ctx.rateCard.revisions_incl)), rates, material, printer)
        const money = fmt(ctx)
        return {
          lines: q.lines.map((l) => ({ label: l.label, basis: l.basis, amount: l.amount, shown: money(l.amount) })),
          adjustments: q.adjustments.map((x) => ({ label: x.label, sign: x.sign, amount: x.amount })),
          subtotal: q.subtotal,
          minimum_applied: q.minimumApplied,
          tax: q.tax,
          total: q.total,
          total_shown: money(q.total),
          deposit: q.deposit,
          deposit_waived: q.depositWaived,
          balance: q.balance,
          per_unit: q.perUnit,
          // Owner-only. Everything below is what the job COSTS the shop, and
          // none of it belongs on anything a client sees.
          cost: {
            material: q.materialCost,
            electricity: q.electricityCost,
            machine_wear: q.wearAmt,
            overhead: q.overheadCost,
            failure_allowance: q.failureCost,
            own_hours: q.yourHours,
            total: q.totalCost,
            per_piece: q.costPerUnit,
            break_even: q.breakEven,
          },
          margin: q.margin,
          margin_pct: Math.round(q.marginPctOfTotal * 100),
          costs_incomplete: q.costsIncomplete,
          // Each entry names a cost Guma cannot measure and the field that
          // would fix it. When this is non-empty the cost total is LOWER
          // than the truth and the margin higher — say so rather than
          // reporting the margin as fact.
          missing_costs: q.missingCosts,
          note: q.missingCosts.length
            ? 'Some of this shop’s costs are not on file, so total cost is understated and margin overstated. Name what is missing rather than quoting the margin as fact.'
            : null,
        }
      },
    },

    {
      name: 'guma_list_projects',
      description:
        'Every project on the board: stage, client, what it was quoted at, what is still owed, when it is due, its gate progress and its flags. quoted_total is null until a quote has actually been sent — a draft price is a number the shop typed to itself. Flags are derived live and each carries the reason with real numbers in it; quote the reason rather than paraphrasing it.',
      inputSchema: obj({
        include_drafts: bool('Include saved drafts that have not been taken in. Default false.'),
        phase: { type: 'string', enum: [...JOB_PHASES], description: 'Only this stage.' },
      }),
      handler: async (a, ctx) => {
        const rows = await local.listJobs(ctx.shop.id)
        return rows
          // facts.takenInAt is null on a draft. Reading the wrong field here
          // and falling back to `true` would silently put every draft on the
          // board — which is the exact distinction migration 0008 exists to
          // draw, so it is worth being explicit about.
          .filter((r) => (a.include_drafts ? true : r.facts.takenInAt !== null))
          .filter((r) => (a.phase ? r.phase === a.phase : true))
          .map((r) => ({
            job_id: r.jobId,
            ref: r.ref,
            title: r.title,
            client: r.clientName,
            phase: r.phase,
            stage: r.facts.byFamily ? BY_FAMILY : phaseLabel(r.phase, r.facts.kind),
            priority: r.priority,
            is_draft: r.facts.takenInAt === null,
            quote_status: r.quoteStatus,
            // Null until the quote has actually been sent. A draft price is
            // a number the shop typed to itself, and counting it is how a
            // pipeline starts lying to the person reading it.
            quoted_total: r.total,
            needed_by: r.facts.neededBy,
            deposit_owed: r.facts.depositOwed,
            balance_owed: r.facts.balanceOwed,
            gate: r.facts.byFamily ? null : (() => {
              const g = gateStatus(r.phase, r.gateAnswers, r.facts)
              return { cleared: g.done, total: g.total, blocked: g.blocked, reason: g.reason }
            })(),
            flags: flagsFor(r.facts),
          }))
      },
    },

    {
      name: 'guma_project',
      description:
        'Everything about one project: the brief, the client, the quote, the current stage and its gate (which items are cleared, which are outstanding, and what clears each one), the flags, the payments, and what it has actually consumed so far.',
      inputSchema: obj({ job_id: str('Project id from guma_list_projects.') }, ['job_id']),
      handler: async (a, ctx) => {
        const d = await local.loadProjectDetail(ctx.shop.id, String(a.job_id))
        const gate = gateStatus(d.phase, d.gates[d.phase] ?? {}, d.facts)
        return {
          ...d,
          // A plate's thumbnail and minute-by-minute progress curve are for
          // the screen; sent here they made a 17-plate project 1.2 MB, more
          // than Claude can read back (CG's RS850, 24 Nov).
          slices: d.slices.map(({ thumbnail: _t, progress: _p, ...rest }) => rest),
          stage: d.facts.byFamily ? BY_FAMILY : phaseLabel(d.phase, d.facts.kind),
          gate: d.facts.byFamily ? null : {
            cleared: gate.done,
            total: gate.total,
            blocked: gate.blocked,
            reason: gate.reason,
            next_stage: gate.next ? phaseLabel(gate.next, d.facts.kind) : null,
            items: gate.items.map((i) => ({
              key: i.key,
              label: i.label,
              why: i.why,
              satisfied: i.checked,
              automatic: i.automatic,
              clears_by: i.fix ?? null,
            })),
          },
          flags: flagsFor(d.facts),
        }
      },
    },

    {
      name: 'guma_list_clients',
      description:
        'The client list with what each one is worth: type, number of projects, active work, quoted value and what they still owe. Quoted counts sent and accepted quotes only — a draft is a number typed to oneself.',
      inputSchema: obj({}),
      handler: async (_a, ctx) => local.listClients(ctx.shop.id),
    },

    {
      name: 'guma_create_draft',
      description:
        'Create a DRAFT project from an enquiry, priced with guma_price_quote’s own engine. This is the main thing to do with a rambling customer email: turn it into a filled-in, correctly priced draft the shop can look at. The draft is NOT on the pipeline board and is NOT work anyone has agreed to — a person takes it in from the project page. There is no tool to take it in, on purpose.',
      inputSchema: obj(
        {
          client_name: str('The client. An existing client with this name is reused.'),
          contact: str('Person’s name at the client.'),
          email: str(''),
          phone: str(''),
          source: str('How they found the shop.'),
          title: str('Short project title.'),
          brief: str(
            'Two or three sentences in the shop’s words: what they want, in what material, to what tolerance. The intake gate reads this, so write it properly rather than pasting the email.',
          ),
          needed_by: day('YYYY-MM-DD, if they gave one.'),
          ...QUOTE_PROPS,
        },
        ['client_name', 'title'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        knownMaterial(ctx, a.material_id)
        if (a.printer_id && !knownPrinter(ctx, a.printer_id)) throw new Error('That printer is retired, so it cannot be quoted on. Pick one from guma_shop.')
        const ref = await local.nextJobRef(ctx.shop.id)
        const saved = await local.saveQuote({
          shopId: ctx.shop.id,
          ref,
          client: {
            name: String(a.client_name).trim(),
            contact: a.contact ?? '',
            email: a.email ?? '',
            phone: a.phone ?? '',
            source: a.source ?? '',
          },
          job: {
            title: String(a.title).trim(),
            brief: a.brief ?? '',
            neededBy: a.needed_by ?? null,
            assetOrigin: a.asset_origin ?? 'model',
          },
          quote: {
            design_billing: a.asset_origin === 'ready' ? 'none' : (a.design_billing ?? 'hourly'),
            design_qty: Number(a.design_hours ?? 0),
            revisions_incl: Number(a.revisions ?? ctx.rateCard.revisions_incl),
            quantity: Number(a.quantity ?? 1),
            material_id: a.material_id ?? null,
            printer_id: a.printer_id ?? null,
            units_per_part: Number(a.material_per_part ?? 0),
            print_hrs_part: Number(a.print_hours_per_part ?? 0),
            finishing_hrs: Number(a.finishing_hours ?? 0),
            rush: Boolean(a.rush ?? false),
            flat_each: Number(a.flat_each ?? 0),
            discount_pct: Number(a.discount_pct ?? 0),
          },
        })
        return {
          job_id: saved.jobId,
          ref,
          state: 'draft',
          next: 'A person opens this project in Guma and clicks "Take it into Intake" if the shop wants the work. Nothing is committed until they do.',
        }
      },
    },

    {
      name: 'guma_add_note',
      description:
        'Add a note to a project’s activity log. Use it to record what a client said, what was agreed on a call, or why something is waiting — the log is where the next person finds out.',
      inputSchema: obj({ job_id: str(''), note: str('') }, ['job_id', 'note']),
      writes: true,
      handler: async (a, ctx) => {
        await local.addProjectNote(String(a.job_id), ctx.profile.id, String(a.note))
        return { ok: true }
      },
    },

    {
      name: 'guma_tick_gate',
      description:
        'Tick a MANUAL gate item, with a note. Automatic items — a quote priced, a deposit collected, a part off the machine — are refused: they are cleared by doing the thing, and the whole point is that they cannot be talked past. guma_project lists which is which and what clears each one.',
      inputSchema: obj(
        { job_id: str(''), phase: str(''), item_key: str('The item key from guma_project.'), note: str('') },
        ['job_id', 'phase', 'item_key'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const phase = String(a.phase) as JobPhase
        // By the project's own ladder: the shop's own work asks different
        // things than client work, and its items were refused as unknown.
        const d = await local.loadProjectDetail(ctx.shop.id, String(a.job_id))
        if (d.facts.byFamily) throw new Error('This work goes by family, so it has no stages or checklist. Its pieces are placed on In-house, in Projects.')
        const items = gatesFor(phase, d.facts.kind)
        const item = items.find((i) => i.key === a.item_key)
        if (!item) throw new Error(`No gate item "${a.item_key}" on stage "${a.phase}". It has: ${items.map((i) => i.key).join(', ') || 'none'}.`)
        // null means the project's rows cannot say, so a person's answer counts.
        if (item.auto && item.auto(d.facts) !== null) {
          throw new Error(
            `"${item.label}" is automatic — it reads the project's own rows and cannot be ticked. ${item.fix ?? ''}`.trim(),
          )
        }
        if (item.needsNote && !String(a.note ?? '').trim()) {
          throw new Error(`"${item.label}" needs a note saying what was actually done.`)
        }
        if (d.facts.kind === 'inhouse' && item.key === 'made') {
          // A question with two answers, not a tick: see saleAnswer in Project.tsx.
          const said = String(a.note ?? '').trim().toLowerCase().replace(/\.$/, '')
          if (said !== 'for sale' && said !== 'not for sale')
            throw new Error('"Is this for sale?" needs the person\'s answer as the note: "For sale" or "Not for sale". Ask them; never guess.')
          const forSale = said === 'for sale'
          await local.setGateItem(ctx.shop.id, String(a.job_id), ctx.profile.id, phase, item.key, !forSale, forSale ? 'For sale' : 'Not for sale')
          return { ok: true, ...(forSale ? { note: 'Saved as for sale. This clears once the person sends the pieces to the Shelf in Guma.' } : {}) }
        }
        await local.setGateItem(
          ctx.shop.id,
          String(a.job_id),
          ctx.profile.id,
          phase,
          item.key,
          true,
          String(a.note ?? '') || null,
        )
        return { ok: true }
      },
    },

    {
      name: 'guma_advance_stage',
      description:
        'Move a project to the next stage. Refuses, with the reason, if the current stage’s gate is not clear — the gate is the point, and a stage moved past an unmet gate is a project that will surprise someone later.',
      inputSchema: obj({ job_id: str('') }, ['job_id']),
      writes: true,
      handler: async (a, ctx) => {
        const d = await local.loadProjectDetail(ctx.shop.id, String(a.job_id))
        if (!d.facts.takenInAt) {
          throw new Error(
            'This is still a draft. A person takes it in from the project page; there is no tool for that.',
          )
        }
        if (d.facts.byFamily) throw new Error('This work goes by family, so it has no stages or checklist. Its pieces are placed on In-house, in Projects.')
        const gate = gateStatus(d.phase, d.gates[d.phase] ?? {}, d.facts)
        if (gate.blocked) throw new Error(`Cannot advance: ${gate.reason}`)
        const next = nextPhase(d.phase, d.facts.kind)
        if (!next) throw new Error('Already at the last stage.')
        await local.updateJobPhase(ctx.shop.id, String(a.job_id), ctx.profile.id, next)
        return { ok: true, phase: next, stage: phaseLabel(next, d.facts.kind) }
      },
    },

    {
      name: 'guma_log_run',
      description:
        'Record a build run: which printer, which material, how many units of material it drew, how many hours it took, and whether it came off well. A failed or cancelled run needs a reason, and is counted as the cost it is — it burned material and machine time.',
      inputSchema: obj(
        {
          job_id: str(''),
          printer_id: str(''),
          material_id: str(''),
          units: num('Grams or mL consumed.'),
          hours: num(''),
          outcome: { type: 'string', enum: ['success', 'failed', 'cancelled'] },
          note: str('Required when the outcome is not "success" — say what went wrong.'),
          when: day('YYYY-MM-DD. Defaults to today.'),
        },
        ['job_id', 'printer_id', 'units', 'hours'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const outcome = (a.outcome ?? 'success') as RunOutcome
        knownPrinter(ctx, a.printer_id)
        knownMaterial(ctx, a.material_id)
        await local.recordPrintRun(ctx.shop.id, String(a.job_id), ctx.profile.id, {
          printerId: String(a.printer_id),
          materialId: a.material_id ?? null,
          unitsUsed: Number(a.units),
          hours: Number(a.hours),
          outcome,
          failureReason: outcome === 'success' ? null : (a.note ?? null),
          note: a.note ?? null,
          startedAt: a.when ?? todayISO(),
        })
        return { ok: true }
      },
    },

    {
      name: 'guma_log_work',
      description:
        'Log your own hours against a project — design, finishing, admin. This is what makes "what did we actually earn" a real number rather than a guess, because the margin counts your time at the rate you charge for it.',
      inputSchema: obj(
        { job_id: str(''), kind: { type: 'string', enum: [...WORK_KINDS] }, hours: num(''), note: str(''), when: day('YYYY-MM-DD') },
        ['job_id', 'kind', 'hours'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        await local.logWork(ctx.shop.id, String(a.job_id), ctx.profile.id, {
          kind: a.kind as WorkKind,
          hours: Number(a.hours),
          workedOn: a.when ?? todayISO(),
          note: a.note ?? null,
        })
        return { ok: true }
      },
    },

    /* ---- Prusa Connect sync (CG, 23 Nov 2026) --------------------------
     * Connect has no API: an assistant reads the print history page and
     * records each print here. These do what dropping a file on a project
     * and recording it does -- same import, same build-sheet marks. */
    {
      name: 'guma_find_plate',
      description:
        'Find which project(s) a sliced file is already on, by file name (Finder copies like "x 1.bgcode" match "x.bgcode"), with the prints already recorded from it. Call this first for every Prusa Connect history entry: it tells you whether the print is new, a repeat of a plate already on a project, or a file Guma has never seen (then ask which project it belongs to).',
      inputSchema: obj({ file_name: str('The file name exactly as Prusa Connect shows it.') }, ['file_name']),
      handler: async (a, ctx) => findPlates(ctx, String(a.file_name), local),
    },
    {
      name: 'guma_list_series',
      description: 'The shop\'s series (its own bodies of work, e.g. BathyTopo › Hawaiian Islands), with ids. Use with guma_set_series.',
      inputSchema: obj({}),
      handler: async (_a, ctx) =>
        (await local.listSeries(ctx.shop.id))
          .filter((x) => !x.archivedAt)
          .map((x) => ({ id: x.id, name: x.name, parent_id: x.parentId })),
    },
    {
      name: 'guma_create_series',
      description: 'Start a new series (a body of the shop\'s own work, e.g. "RacingSparrow RC Models"), optionally inside another. Only when the person asks for a new one -- check guma_list_series first so it is not made twice.',
      inputSchema: obj({ name: str(''), parent_id: str('A series it sits inside, if any.') }, ['name']),
      writes: true,
      handler: async (a, ctx) => {
        const name = String(a.name).trim()
        const existing = (await local.listSeries(ctx.shop.id)).find((x) => x.name.toLowerCase() === name.toLowerCase() && !x.archivedAt)
        if (existing) return { series_id: existing.id, already_existed: true }
        return { series_id: await local.createSeries(ctx.shop.id, { name, parentId: a.parent_id ?? null }), already_existed: false }
      },
    },
    {
      name: 'guma_create_inhouse',
      description:
        'Create a project of the shop\'s OWN work -- nobody is paying, so no quote and no invoice -- optionally filed in a series. Use when a Prusa Connect print belongs to something the shop is making for itself and no project exists yet. Ask the person first; never guess that a print is in-house. What the shop makes again in sizes and colors (Maui) goes by family on In-house, which the person starts in the app: do not make a project per size. Client work is a draft from guma_create_draft instead.',
      inputSchema: obj(
        {
          title: str('Short project title, e.g. "RS850".'),
          brief: str('A line on what it is.'),
          series_id: str('From guma_list_series, if it belongs in one.'),
        },
        ['title'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const jobId = await local.createInHouseJob(ctx.shop.id, {
          title: String(a.title),
          brief: a.brief ?? null,
          seriesId: a.series_id ?? null,
          neededBy: null,
        })
        return { job_id: jobId }
      },
    },
    {
      name: 'guma_set_series',
      description: 'File a project in a series, or take it out with series_id null. Ask the person which series when it is not obvious.',
      inputSchema: obj({ job_id: str(''), series_id: { type: ['string', 'null'], description: 'From guma_list_series, or null.' } }, ['job_id', 'series_id']),
      writes: true,
      handler: async (a, ctx) => {
        await local.setJobSeries(ctx.shop.id, String(a.job_id), a.series_id ? String(a.series_id) : null, ctx.profile.id)
        return { ok: true }
      },
    },
    {
      name: 'guma_inbox_add_print',
      description:
        'Put one print from the printer\'s log (Prusa Connect history) into Guma\'s Print Inbox, with its plate file read from a path on this computer. Nothing reaches a project: the person approves each print in the app -- how it came off, which project, where the pieces go. Guma suggests the project itself from the objects on the plate (where the same pieces went before, or a project whose title matches), because the file name can be left over from a reused 3MF; go by `plate`, not the file name, when you tell the person what a print is; pass job_id only when the person told you. Never pass a judgment of how it came off: Connect\'s cancelled objects go in cancelled_objects as facts. The same source_ref twice finds the first -- syncing twice is safe.',
      inputSchema: obj(
        {
          file_path: str('Absolute path to the downloaded .bgcode/.gcode on this computer.'),
          source_ref: str('"connect:<printer uuid>:<Connect job number>".'),
          printer_id: str('From guma_shop, if known.'),
          started_at: moment('ISO date-time with the shop\'s offset, e.g. 2026-11-24T10:22:00-10:00.'),
          ended_at: moment('Same form: Connect\'s print end.'),
          state: { type: 'string', enum: ['finished', 'stopped'], description: 'Connect FINISHED / DONE = finished; STOPPED = stopped.' },
          minutes: num('Printing time in minutes as Connect\'s job page shows it.'),
          cancelled_objects: { type: 'array', items: { type: 'string' }, description: 'Objects Connect shows as "Cancelled" under Cancel objects.' },
          spools: {
            type: 'array',
            items: { type: 'object', properties: { name: { type: 'string' }, material: { type: 'string' }, grams: { type: 'number' } }, required: ['name', 'grams'] },
            description: 'Connect\'s "Material consumption": what each spool actually gave.',
          },
          notes: { type: 'array', items: { type: 'string' }, description: 'Anything odd, in plain words: "ran 10h for a 1h34m file".' },
          job_id: str('Only when the person named the project.'),
          material_id: str('From guma_shop: the spool it ran on, when the person has said (e.g. CHERRYW is Wood PLA).'),
          assembly_id: str('From guma_list_assemblies, when the person has said where the pieces go.'),
        },
        ['file_path', 'source_ref', 'ended_at', 'state'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const path = String(a.file_path)
        const bytes = await readFile(path)
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        const res = await addPrinterLogPrint(
          ctx,
          local,
          { name: basename(path), arrayBuffer: async () => buf, text: async () => new TextDecoder().decode(bytes) },
          {
            sourceRef: String(a.source_ref),
            printerId: a.printer_id ?? null,
            startedAt: a.started_at ?? null,
            endedAt: String(a.ended_at),
            state: a.state === 'stopped' ? 'stopped' : 'finished',
            minutes: a.minutes == null ? null : Number(a.minutes),
            facts: {
              job: Number(String(a.source_ref).split(':').pop()) || null,
              cancelled: Array.isArray(a.cancelled_objects) ? a.cancelled_objects.map(String) : [],
              spools: Array.isArray(a.spools) ? a.spools.map((x: any) => ({ name: String(x.name), material: x.material ?? null, grams: Number(x.grams) || 0 })) : [],
              notes: Array.isArray(a.notes) ? a.notes.map(String) : [],
            },
            jobId: a.job_id ?? null,
            materialId: a.material_id ?? null,
            assemblyId: a.assembly_id ?? null,
          },
        )
        return {
          inbox_id: res.id,
          file_name: res.fileName,
          plate: res.plate,
          already_in_inbox: res.existed && !res.adopted,
          matched_a_print_sent_back: res.adopted,
          suggested_project: res.suggestion.jobId,
          why: res.suggestion.reason,
        }
      },
    },
    {
      name: 'guma_inbox_add_photo',
      description:
        'Keep the printer camera\'s photo with a print -- the snapshot Prusa Connect shows under "Camera snapshots" on the job page (Last = the end of the print, what the person inspects; First = the start). Read it from a path on this computer: a JPEG saved from the snapshot, about 1280 pixels wide. Name the print by source_ref for one in Prints to check (the person sees it while saying how it came off, and it stays with the print once approved), or by job_id + print_id for a print already on a project (from guma_project runs) -- it then shows on that print\'s plate. For a print already on a project, also pass source_ref ("connect:<printer uuid>:<job#>") when you know which printer job it was, so a later sync of that job finds it instead of adding it twice. A second photo of the same kind replaces the first. Adding a photo never changes how the print came off.',
      inputSchema: obj(
        {
          source_ref: str('The print\'s source_ref, as given to guma_inbox_add_print. With print_id: the printer job it was.'),
          job_id: str('With print_id: the project the print is on.'),
          print_id: str('A print already on a project (guma_project runs[].id).'),
          file_path: str('Absolute path to the .jpg (or .png) on this computer.'),
          kind: { type: 'string', enum: ['camera_last', 'camera_first'], description: 'Default camera_last.' },
          taken_at: moment('When the camera took it, ISO with the shop\'s offset, if known.'),
        },
        ['file_path'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const byPrint = a.print_id != null
        if (byPrint && !a.job_id) throw new Error('Pass job_id with print_id: the project the print is on.')
        if (!byPrint && !a.source_ref) throw new Error('Name the print: source_ref for one in Prints to check, or job_id + print_id for one on a project.')
        const row = byPrint ? null : (await local.listInbox(ctx.shop.id, 'all')).find((r) => r.sourceRef === String(a.source_ref))
        if (!byPrint && !row) throw new Error(`No print ${a.source_ref} in Prints to check — add it with guma_inbox_add_print first.`)
        const path = String(a.file_path)
        const ext = path.toLowerCase().split('.').pop()
        const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : null
        if (!mime) throw new Error('Only a .jpg, .png or .webp photo can be kept.')
        const bytes = await readFile(path)
        const kind = a.kind === 'camera_first' ? 'camera_first' : 'camera_last'
        const data = `data:${mime};base64,${bytes.toString('base64')}`
        if (byPrint) {
          const res = await photoForPrint(ctx, local, String(a.job_id), String(a.print_id), { kind, data, takenAt: a.taken_at ?? null }, a.source_ref ? String(a.source_ref) : null)
          return { inbox_id: res.inboxId, print_id: a.print_id, kind, kept_kb: Math.round(bytes.length / 1024), made_a_record_for_it: res.made }
        }
        await local.saveInboxPhoto(ctx.shop.id, row!.id, kind, data, a.taken_at ?? null)
        return { inbox_id: row!.id, file_name: row!.fileName, kind, kept_kb: Math.round(bytes.length / 1024) }
      },
    },
    {
      name: 'guma_inbox_list',
      description:
        'The Print Inbox: prints waiting for the person to approve (status "new"), or all of them. Each shows what is on the plate (`plate`; the file name can be left over from a reused 3MF), each piece\'s real size from the print file, the scale it measures when that is not the scale it is named for (`measured_scale` for the whole plate, `measures` for one piece: tell the person), what the printer said, Guma\'s suggested project and why, and what is still missing before it can be approved. There is no tool to approve one: only the person, after inspecting the print, does that in the app.',
      inputSchema: obj({ status: { type: 'string', enum: ['new', 'approved', 'ignored', 'all'], description: 'Default new.' } }),
      handler: async (a, ctx) => {
        const all = await local.listInbox(ctx.shop.id, 'all')
        const jobs = (await local.listJobs(ctx.shop.id)).filter((j) => j.phase !== 'delivered' || j.facts.byFamily)
        const waiting = new Map(withGuesses(all, jobs).map((r) => [r.id, r]))
        const status = a.status ?? 'new'
        return all
          .filter((r) => status === 'all' || r.status === status)
          .map((r): InboxRow & Partial<GuessedRow> => waiting.get(r.id) ?? r)
          .map((r) => ({
            id: r.id,
            source_ref: r.sourceRef,
            plate: plateName(r).title,
            pieces: (r.objects ?? []).map((o) => ({ name: o.label, qty: o.qty, size: sizeWords(o.sizes), ...(r.oddSizes?.[o.label] ? { measures: r.oddSizes[o.label] } : {}) })),
            measured_scale: r.measuredScale ?? null,
            file_name: r.fileName,
            ended_at: r.endedAt,
            state: r.state,
            minutes: r.minutes,
            facts: r.facts,
            suggested_project: r.suggestedJobId,
            why: r.suggestReason,
            decision: r.decision,
            status: r.status,
            missing: r.status === 'new' ? notReady(r, jobs.some((j) => j.jobId === r.decision.jobId && !!j.facts.byFamily)) : null,
            print_id: r.runId,
          }))
      },
    },
    {
      name: 'guma_list_assemblies',
      description: 'The assemblies on one of the shop\'s own projects -- what each needs, what it has so far, open or finished -- with ids for guma_inbox_add_print\'s assembly_id.',
      inputSchema: obj({ job_id: str('') }, ['job_id']),
      handler: async (a, ctx) => {
        const items = await local.listMadeItems(ctx.shop.id, String(a.job_id))
        return (await local.listAssemblies(ctx.shop.id, String(a.job_id))).map((x) => {
          const st = assemblyStatus(x.needs, items.filter((m) => m.assemblyId === x.id))
          return { id: x.id, name: x.name, status: x.status, needs: st.lines }
        })
      },
    },
  ]
}

/** Read-only mode drops every writing tool rather than leaving them listed
 *  and failing — a tool a model can see is a tool it will try. */
export function toolsFor(mode: 'read' | 'write'): ToolDef[] {
  const all = [...buildTools(), ...catalogTools(), ...lineTools()]
  return mode === 'write' ? all : all.filter((t) => !t.writes)
}


/* ------------------------------------------------------------------ *
 * The catalog and Etsy (CG, 17 Dec 2026)
 *
 * A model can describe a product, ask the engine for its price, and make
 * or change an Etsy DRAFT. It cannot publish one -- that is a button in the
 * app, after the person approves the exact listing -- and nothing here can
 * delete anything on Etsy.
 * ------------------------------------------------------------------ */

/** Tests swap these for a fake Etsy and an in-memory Keychain. */
let etsyDepsOverride: Partial<ClientDeps> | null = null
export function setEtsyDepsForTests(d: Partial<ClientDeps> | null): void {
  etsyDepsOverride = d
}

function etsyClient(shopId: string): EtsyClient {
  return createEtsyClient({
    fetch: globalThis.fetch,
    secrets: keychainStore(),
    onTokens: (t) =>
      local.saveEtsyConnection(shopId, {
        token_expires_at: new Date(t.expires_at).toISOString(),
        refresh_expires_at: new Date(t.refresh_expires_at).toISOString(),
      }),
    ...etsyDepsOverride,
  })
}

function etsyDeps(ctx: ShopContext): etsy.Deps {
  return { client: etsyClient(ctx.shop.id), data: local, shopId: ctx.shop.id }
}

const extOf = (path: string) => (path.toLowerCase().split('.').pop() ?? '')

/** What Guma can tell about a file without changing it. */
export const nodeFiles: etsy.Files = {
  async facts(path: string): Promise<MediaFacts> {
    const ext = extOf(path)
    let size = 0
    try {
      const st = await stat(path)
      if (!st.isFile()) return { path, exists: false, bytes: 0, ext }
      size = st.size
    } catch {
      return { path, exists: false, bytes: 0, ext }
    }
    const f: MediaFacts = { path, exists: true, bytes: size, ext }
    if (['jpg', 'jpeg', 'png'].includes(ext)) {
      const sz = imageSize(new Uint8Array(await readFile(path)))
      f.width = sz?.width ?? null
      f.height = sz?.height ?? null
    } else if (['mp4', 'mov'].includes(ext) && size <= 400 * 1024 * 1024) {
      f.durationSeconds = videoSeconds(new Uint8Array(await readFile(path)))
    }
    return f
  },
  async read(path: string) {
    return new Uint8Array(await readFile(path))
  },
}
void openFile

/** A product as a model should see it: what it is, and what stops it going to Etsy. */
async function productView(ctx: ShopContext, p: ProductListing) {
  const t = mergeTexts((await local.loadListingTexts(ctx.shop.id)) as never)
  const conn = await local.loadEtsyConnection(ctx.shop.id)
  const shipping = shippingProfileInfo(p.etsy_shipping_profile_id, conn?.shipping_profiles)
  const built = draftPayload(p, t, shipping)
  const blocks = requiredBlocks(p, t)
  return {
    ...p,
    required_blocks: blocks.map((b) => ({ label: b.label, text: b.text || null })),
    missing_blocks: blockProblems(p.description_md, blocks),
    shipping_profile_kind: shipping?.kind ?? null,
    ready_for_etsy: built.problems.length === 0,
    problems: built.problems,
    approved_for_publishing: !!p.publish_approved_hash && p.publish_approved_hash === approvalHash(p),
  }
}

const PRODUCT_PROPS = {
  product_id: str('Leave out to create a new product. From guma_products_list to change one.'),
  name: str('The Shelf name, e.g. "Maui – hang + magnet, 1:465k". Required for a new product.'),
  listing_title: str('Etsy title: up to 140 characters; %, :, & and + at most once each.'),
  series_id: str('From guma_list_series, e.g. BathyTopo › Hawaiian Islands.'),
  source_job_id: str('The project it was designed on, if any.'),
  material_id: str('From guma_shop.'),
  printer_id: str('From guma_shop.'),
  grams_per_unit: num('Material per piece, grams.'),
  print_hours_per_unit: num('Machine hours per piece.'),
  finishing_hours_per_unit: num('Hands-on finishing hours per piece.'),
  size_mm: { type: 'array', items: { type: 'number' }, description: 'The piece itself: [L, W, H] in millimetres.' },
  package_mm: {
    type: 'array',
    items: { type: 'number' },
    description: 'The parcel it ships in, [L, W, H] in millimetres. Needed, with weight_packed_g, when its shipping profile uses calculated shipping.',
  },
  weight_packed_g: num('Weight packed for posting (piece, box and padding), grams. Sent to Etsy as item_weight with calculated shipping.'),
  made_to_order: bool('True when it is printed after an order. Then quantity comes from listing_quantity, not Shelf stock.'),
  listing_quantity: count('Made to order only: how many Etsy may sell before you restock the listing.'),
  processing_days: num('Days to make and send.'),
  description_md: str('The whole Etsy description. It must contain every required text block word for word: see required_blocks in guma_product_get.'),
  tags: { type: 'array', items: { type: 'string' }, description: 'Up to 13, each up to 20 characters: letters, numbers, spaces, - and \' only.' },
  has_magnets: bool('Adds the magnet safety warning to the required blocks.'),
  uses_copernicus: bool('Made from Copernicus data: adds the Copernicus attribution and notice to the required blocks.'),
  when_made: { type: 'string', enum: ['made_to_order', '2020_2026'], description: 'Default: made_to_order when made_to_order is true, else 2020_2026.' },
  etsy_taxonomy_id: str('From guma_etsy_taxonomy_search.'),
  etsy_shipping_profile_id: str('From guma_etsy_status.'),
  etsy_readiness_state_id: str('Processing profile, from guma_etsy_status.'),
  etsy_return_policy_id: str('From guma_etsy_status.'),
  photos: { type: 'array', items: { type: 'string' }, description: 'Absolute paths to JPG/PNG on this Mac, in order: the first is the hero image. Replaces the list.' },
  videos: { type: 'array', items: { type: 'string' }, description: 'Up to 2 absolute paths to MP4/MOV, already trimmed with ffmpeg. Replaces the list.' },
  handout: str('Absolute path to a handout file kept with the product (not sent to Etsy).'),
  status: { type: 'string', enum: ['draft', 'ready', 'retired'], description: 'Guma\'s own status for the product. "listed" is set by Etsy, not here.' },
}

/** guma_product_price's work, shared with guma_line_price. */
async function priceCheck(ctx: ShopContext, productId: string) {
  const p = await local.loadProductListing(ctx.shop.id, productId)
  if (p.price == null) throw new Error('No price on this product yet. The person sets it on the product page in Guma (Shelf → the product → Etsy listing → Price).')
  const texts = (await local.loadListingTexts(ctx.shop.id)) as Record<string, unknown> | null
  const channels = (await local.listChannels(ctx.shop.id)).filter((c) => !c.archived)
  const row = channels.find((c) => c.id === texts?.etsy_channel_id) ?? channels.find((c) => c.name.toLowerCase() === 'etsy') ?? null
  const shelf = (await local.listShelf(ctx.shop.id)).find((x) => x.id === p.id)
  const m = productMargin({
    price: p.price,
    inputs: p,
    rates: toRateSet(ctx.rateCard, ctx.shop),
    material: ctx.materials.find((x) => x.id === p.material_id) ?? null,
    printer: ctx.printers.find((x) => x.id === p.printer_id) ?? null,
    channel: row ? { id: row.id, name: row.name, feePct: Number(row.fee_pct), feeFlat: Number(row.fee_flat) } : null,
    shelfUnitCost: shelf?.batches[0]?.unit_cost ?? null,
  })
  await local.setProductEtsy(ctx.shop.id, p.id, { price_basis: m })
  await local.logProductEvent(ctx.shop.id, p.id, { tool: 'guma_product_price', result: m.below_cost ? 'below cost' : 'ok', detail: `price ${m.price}, cost ${m.cost_per_piece}, Etsy ${m.fee}, keeps ${m.kept}, margin ${m.margin}` })
  return {
    ...m,
    note: m.below_cost
      ? 'This price is below what one piece costs. The person may keep it on purpose; say so plainly rather than changing it.'
      : m.missing_costs.length
        ? `Some costs are not on file (${m.missing_costs.join(', ')}), so the cost is understated and the margin overstated.`
        : null,
  }
}

export function catalogTools(): ToolDef[] {
  return [
    {
      name: 'guma_products_list',
      description:
        'The product catalog: every Shelf product (one row per thing a buyer can buy) with its listing fields, Shelf stock (units_left), price and Etsy state. Archived products are left out unless include_archived is true. Use guma_product_get for one product\'s media, required text blocks and what still stops it going to Etsy.',
      inputSchema: obj({ include_archived: bool('Default false.') }),
      handler: async (a, ctx) => {
        const [shelf, fams, cols] = await Promise.all([local.listShelf(ctx.shop.id), local.listFamilies(ctx.shop.id), local.listColors(ctx.shop.id)])
        return (await local.listProductListings(ctx.shop.id))
          .filter((p) => a.include_archived || !p.archived)
          .map((p) => {
            const row = shelf.find((x) => x.id === p.id)
            return {
            product_id: p.id,
            name: p.name,
            family: fams.find((f) => f.id === row?.family_id)?.name ?? null,
            scale: row?.scale ?? null,
            left_by_color: colorStock(row?.batches ?? [], cols).map((c) => ({ color: c.colorId ? cols.find((x) => x.id === c.colorId)?.name ?? null : null, left: c.left })),
            listing_title: p.listing_title,
            status: p.listing_status,
            price: p.price,
            units_left: p.units_left,
            made_to_order: p.made_to_order,
            tags: p.tags,
            photos: p.media.filter((m) => m.kind === 'photo').length,
            etsy_listing_id: p.etsy_listing_id,
            etsy_state: p.etsy_state,
          }
          })
      },
    },
    {
      name: 'guma_shelf_families',
      description:
        'The Shelf as the person sees it: Series › family (e.g. Maui) › each size or version with its scale and what is left in each color, then the things not in a family yet, and the shop\'s color list (name, swatch, Etsy color). Use it to answer "how many green Maui are left" and before grouping or coloring anything.',
      inputSchema: obj({}),
      handler: async (_a, ctx) => {
        const [shelf, fams, cols, series] = await Promise.all([
          local.listShelf(ctx.shop.id),
          local.listFamilies(ctx.shop.id),
          local.listColors(ctx.shop.id),
          local.listSeries(ctx.shop.id),
        ])
        const live = shelf.filter((p) => !p.archived)
        const view = (p: (typeof live)[number], family: string | null) => ({
          product_id: p.id,
          name: p.name,
          shown_as: shortName(p.name, family),
          scale: p.scale ?? null,
          batches: p.batches.map((b) => ({ batch_id: b.id, color: cols.find((c) => c.id === b.color_id)?.name ?? null, made: Number(b.units_made), left: Number(b.units_left), made_on: b.made_on })),
          left_by_color: colorStock(p.batches, cols).map((c) => ({ color: c.colorId ? cols.find((x) => x.id === c.colorId)?.name ?? null : null, left: c.left, made: c.made })),
        })
        return {
          families: fams.filter((f) => !f.archived).map((f) => ({
            family_id: f.id,
            name: f.name,
            series: series.find((x) => x.id === f.series_id)?.name ?? null,
            sizes: live.filter((p) => p.family_id === f.id).map((p) => view(p, f.name)),
          })),
          not_in_a_family: live.filter((p) => !p.family_id || !fams.some((f) => f.id === p.family_id && !f.archived)).map((p) => view(p, null)),
          colors: cols.map((c) => ({ color_id: c.id, name: c.name, hex: c.hex, etsy_color: c.etsy_color, hidden: !!c.archived })),
        }
      },
    },
    {
      name: 'guma_product_family',
      description:
        'Put a Shelf product in a family (e.g. Maui), starting the family when no family has that name yet (in series_id when given), and/or set its scale (written the one way, e.g. "1-465k" becomes "1:465k"). family "" takes it out of its family; the product stays on the Shelf. The product follows its family into the family\'s series.',
      inputSchema: obj(
        {
          product_id: str('From guma_shelf_families or guma_products_list.'),
          family: str('The family\'s name, e.g. Maui. Matched without regard to case. "" takes it out.'),
          series_id: str('From guma_list_series: only used when the family is new.'),
          scale: str('e.g. 1:465k. "" clears it.'),
        },
        ['product_id'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const shop = ctx.shop.id
        const pid = String(a.product_id)
        // First, or a mistyped id left an empty new family behind.
        if (!(await local.listShelf(shop)).some((x) => x.id === pid)) throw new Error(`No product ${pid}.`)
        if ('family' in a) {
          const want = String(a.family ?? '').trim()
          if (!want) await local.updateProduct(shop, pid, { familyId: null })
          else {
            const found = (await local.listFamilies(shop)).find((f) => !f.archived && f.name.toLowerCase() === want.toLowerCase())
            const id = found?.id ?? (await local.saveFamily(shop, null, { name: want, seriesId: a.series_id ? String(a.series_id) : null }))
            await local.updateProduct(shop, pid, { familyId: id })
          }
        }
        if ('scale' in a) await local.updateProduct(shop, pid, { scale: String(a.scale ?? '') })
        const p = (await local.listShelf(shop)).find((x) => x.id === pid)
        if (!p) throw new Error(`No product ${pid}.`)
        const fam = (await local.listFamilies(shop)).find((f) => f.id === p.family_id)
        return { product_id: p.id, name: p.name, family: fam?.name ?? null, scale: p.scale ?? null }
      },
    },
    {
      name: 'guma_set_piece_color',
      description:
        'Say what color pieces still on the Shelf are: units of one batch (from guma_shelf_families) become color, a name from the shop\'s color list, added to the list when new (its swatch and Etsy color are guessed from the name). All of an untouched batch changes color in place; fewer move into a batch of their own at the same cost and date, so no money figure changes. Sold, donated or held pieces never move.',
      inputSchema: obj(
        {
          batch_id: str('From guma_shelf_families.'),
          units: count('How many of the pieces still on the shelf.'),
          color: str('e.g. Blue, Ocean blue. "" says the color is not known.'),
        },
        ['batch_id', 'units', 'color'],
        ['color'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const shop = ctx.shop.id
        const want = String(a.color ?? '').trim()
        let colorId: string | null = null
        let added = false
        if (want) {
          const found = (await local.listColors(shop)).find((c) => c.name.toLowerCase() === want.toLowerCase())
          colorId = found?.id ?? (await local.saveColor(shop, null, { name: want }))
          added = !found
        }
        const batchId = await local.recolorPieces(shop, String(a.batch_id), Number(a.units), colorId)
        return { batch_id: batchId, color: want || null, color_added_to_list: added }
      },
    },
    {
      name: 'guma_product_get',
      description:
        'One product in full: listing fields, media in order, the price and the engine working behind it (price_basis), the text blocks its description must contain, what still stops it going to Etsy (problems), whether the person has approved it for publishing, and its activity log of every Etsy call.',
      inputSchema: obj({ product_id: str('From guma_products_list.') }, ['product_id']),
      handler: async (a, ctx) => {
        const p = await local.loadProductListing(ctx.shop.id, String(a.product_id))
        return { ...(await productView(ctx, p)), activity: await local.listProductEvents(ctx.shop.id, p.id, 30) }
      },
    },
    {
      name: 'guma_product_upsert',
      description:
        'Create a product, or change one: text, tags, sizes, the inputs the pricing engine needs, Etsy profile ids, and media file paths. Refuses tags over 13 or over 20 characters, a title over 140 characters or with characters Etsy rejects, and any media path that does not exist. It takes no price: run guma_product_price for that. Changing anything a person already approved takes the approval back.',
      inputSchema: obj(PRODUCT_PROPS),
      writes: true,
      handler: async (a, ctx) => {
        const problems: string[] = []
        const patch: ProductListingPatch = {}
        if ('name' in a && !String(a.name ?? '').trim()) problems.push('name is blank.')
        if (!a.product_id && !('name' in a)) problems.push('A new product needs a name.')
        for (const k of LISTING_PATCH_FIELDS) if (k in a && k !== 'shipping_cost' && k !== 'listing_status') (patch as any)[k] = a[k]
        if ('source_job_id' in a) patch.design_job_id = a.source_job_id ?? null
        if (a.status != null) patch.listing_status = a.status
        if ('tags' in a) {
          patch.tags = parseTags(a.tags)
          problems.push(...tagProblems(patch.tags))
        }
        if ('listing_title' in a && a.listing_title != null) problems.push(...titleProblems(String(a.listing_title)))
        if ('size_mm' in a) {
          const s = Array.isArray(a.size_mm) ? a.size_mm.map(Number) : []
          if (s.length !== 3 || s.some((x: number) => !(x > 0))) problems.push('size_mm is [L, W, H], three positive numbers.')
          else [patch.size_l_mm, patch.size_w_mm, patch.size_h_mm] = s
        }
        if ('package_mm' in a) {
          const s = Array.isArray(a.package_mm) ? a.package_mm.map(Number) : []
          if (s.length !== 3 || s.some((x: number) => !(x > 0))) problems.push('package_mm is [L, W, H], three positive numbers.')
          else [patch.package_l_mm, patch.package_w_mm, patch.package_h_mm] = s
        }
        const media: { kind: ProductMediaKind; path: string }[] | null =
          'photos' in a || 'videos' in a || 'handout' in a ? [] : null
        if (media) {
          const current = a.product_id ? (await local.loadProductListing(ctx.shop.id, String(a.product_id))).media : []
          const keep = (kind: ProductMediaKind) => current.filter((m) => m.kind === kind).map((m) => ({ kind, path: m.path }))
          const list = (v: unknown, kind: ProductMediaKind) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => ({ kind, path: String(x) }))
          media.push(...('photos' in a ? list(a.photos, 'photo') : keep('photo')))
          media.push(...('videos' in a ? list(a.videos, 'video') : keep('video')))
          media.push(...('handout' in a ? list(a.handout, 'handout') : keep('handout')))
          for (const m of media) {
            if (!m.path.startsWith('/')) problems.push(`${m.kind} path must be absolute: ${m.path}`)
            else if (!(await nodeFiles.facts(m.path)).exists) problems.push(`${m.kind} not found: ${m.path}`)
          }
        }
        if (problems.length) throw new Error(`Nothing saved:\n- ${problems.join('\n- ')}`)
        const id = await local.saveProductListing(ctx.shop.id, a.product_id ? String(a.product_id) : null, patch)
        if (media) await local.setProductMedia(ctx.shop.id, id, media)
        const p = await local.loadProductListing(ctx.shop.id, id)
        if (p.publish_approved_hash && p.publish_approved_hash !== approvalHash(p)) await local.approveProductForPublishing(ctx.shop.id, id, null)
        return productView(ctx, await local.loadProductListing(ctx.shop.id, id))
      },
    },
    {
      name: 'guma_product_price',
      description:
        'The margin check for a product\'s price. The person sets the price in the Guma app; this runs Guma\'s engine on the product\'s grams, print hours and finishing hours to cost ONE piece (material at cost, power, wear, overhead, failed-plate allowance, hands-on time), takes Etsy\'s cut from the shop\'s Etsy sales channel, and returns every line with its basis, what the shop keeps, and the margin, flagging a price below cost. Stores the result on the product as price_basis. Shipping is not in it: the buyer pays that through Etsy\'s shipping profile. Report the figures as returned; never compute or suggest a different price yourself.',
      inputSchema: obj({ product_id: str('From guma_products_list.') }, ['product_id']),
      writes: true,
      handler: async (a, ctx) => priceCheck(ctx, String(a.product_id)),
    },
    {
      name: 'guma_etsy_status',
      description:
        'Is Etsy connected: shop name and id, when the sign-in token runs out, and the shop\'s shipping profiles, processing profiles (readiness states) and return policies with the ids a listing needs. Reads the copy Guma saved at sign-in; refresh: true reads them from Etsy again. Never shows a key or token.',
      inputSchema: obj({ refresh: bool('Read the profiles from Etsy again. Default false.') }),
      handler: async (a, ctx) => {
        const client = etsyClient(ctx.shop.id)
        const stored = await client.stored()
        let conn = await local.loadEtsyConnection(ctx.shop.id)
        if (a.refresh && stored.signedIn) conn = await etsy.syncShop({ client, data: local, shopId: ctx.shop.id })
        const connected = stored.apiKey && stored.signedIn && !!conn?.etsy_shop_id
        return {
          connected,
          message: connected ? null : !stored.apiKey ? 'No Etsy keystring saved. Guma → Settings → Etsy.' : 'Etsy sign-in needed. Guma → Settings → Etsy → Connect Etsy.',
          shop_name: conn?.etsy_shop_name ?? null,
          shop_id: conn?.etsy_shop_id ?? null,
          token_expires_at: stored.expiresAt ? new Date(stored.expiresAt).toISOString() : null,
          sign_in_lasts_until: stored.refreshExpiresAt ? new Date(stored.refreshExpiresAt).toISOString() : null,
          shipping_profiles: conn?.shipping_profiles ?? [],
          processing_profiles: conn?.readiness_states ?? [],
          return_policies: conn?.return_policies ?? [],
          synced_at: conn?.synced_at ?? null,
        }
      },
    },
    {
      name: 'guma_etsy_taxonomy_search',
      description:
        'Find an Etsy category (taxonomy_id) by keyword in Etsy\'s seller taxonomy, deepest matches first, e.g. "magnet", "wall decor", "map". The taxonomy is fetched from Etsy once and cached; refresh: true fetches it again.',
      inputSchema: obj({ query: str('Words that must all appear in the category path.'), refresh: bool('Fetch the taxonomy from Etsy again.'), limit: count('Default 25.') }, ['query']),
      handler: async (a, ctx) => {
        let found = await local.searchEtsyTaxonomy(ctx.shop.id, String(a.query), Number(a.limit ?? 25))
        if (a.refresh || found.cached === 0) {
          await etsy.refreshTaxonomy(etsyDeps(ctx))
          found = await local.searchEtsyTaxonomy(ctx.shop.id, String(a.query), Number(a.limit ?? 25))
        }
        return { matches: found.rows, categories_cached: found.cached, fetched_at: found.fetched_at }
      },
    },
    {
      name: 'guma_etsy_create_draft',
      description:
        'Create the Etsy listing for a product as a DRAFT (never active), then upload its photos in order (the first is the hero) and up to 2 videos, and save the listing id on the product. Refuses, with every reason, unless the description carries all required text blocks, the title and tags meet Etsy\'s rules, the media meets the limits, and the price came from guma_product_price. Refuses a product that already has a listing: use guma_etsy_update_draft. dry_run: true returns the exact request without calling Etsy. Publishing is done by the person in the Guma app, not by any tool.',
      inputSchema: obj({ product_id: str(''), dry_run: bool('Return the exact payload; send nothing.') }, ['product_id']),
      writes: true,
      handler: async (a, ctx) => etsy.createDraft(etsyDeps(ctx), nodeFiles, String(a.product_id), { dryRun: !!a.dry_run }),
    },
    {
      name: 'guma_etsy_update_draft',
      description:
        'Push a product\'s changes (title, description, tags, category, profiles, price, quantity) to its existing Etsy listing, with a before/after diff of every field. Text goes through updateListing, price and quantity through Etsy\'s inventory call. media: true also uploads the product\'s photos and videos again (Etsy keeps the old ones until the person removes them there). Same checks as create. dry_run: true shows the diff and requests without sending. Never changes whether a listing is published.',
      inputSchema: obj({ product_id: str(''), dry_run: bool('Show the diff; send nothing.'), media: bool('Also upload photos and videos.') }, ['product_id']),
      writes: true,
      handler: async (a, ctx) => etsy.updateDraft(etsyDeps(ctx), nodeFiles, String(a.product_id), { dryRun: !!a.dry_run, media: !!a.media }),
    },
    {
      name: 'guma_etsy_get_listing',
      description:
        'Read a product\'s Etsy listing back -- state, url, price, quantity, tags, images and videos -- and bring the product\'s Etsy state up to date in Guma. Use after creating or updating a draft, to confirm what Etsy actually has.',
      inputSchema: obj({ product_id: str('') }, ['product_id']),
      writes: true,
      handler: async (a, ctx) => etsy.getListing(etsyDeps(ctx), String(a.product_id)),
    },
  ]
}
void DEFAULT_TEXTS


/* ------------------------------------------------------------------ *
 * Product lines: one Etsy listing, many Shelf products (CG, 19 Dec 2026)
 * ------------------------------------------------------------------ */

function lineDeps(ctx: ShopContext): etsyLines.LineDeps {
  return { client: etsyClient(ctx.shop.id), data: local, shopId: ctx.shop.id }
}

/** A line as a model should see it: members, the offering grid, what stops it. */
async function lineView(ctx: ShopContext, lineId: string) {
  const line = await local.loadProductLine(ctx.shop.id, lineId)
  const t = mergeTexts((await local.loadListingTexts(ctx.shop.id)) as never)
  const conn = await local.loadEtsyConnection(ctx.shop.id)
  const shipping = shippingProfileInfo(line.etsy_shipping_profile_id, conn?.shipping_profiles)
  const blocks = lineRequiredBlocks(line, t)
  const problems = lineProblems(line, t, shipping)
  const grid = inventoryBody(line, line.etsy_readiness_state_id ? Number(line.etsy_readiness_state_id) : null, null)
  return {
    ...line,
    etsy_inventory_seen: line.etsy_inventory_seen ? 'remembered (used to notice edits made on Etsy)' : null,
    variations: [line.axis1_name, line.axis2_name].filter(Boolean),
    matrix: grid.products.map((p) => ({
      choice: p.property_values.map((v) => `${v.property_name}: ${v.values[0]}`).join(', '),
      sku: p.sku || null,
      price: p.offerings[0]!.price,
      quantity: p.offerings[0]!.quantity,
      enabled: p.offerings[0]!.is_enabled,
      member: p.sku ? true : 'no member: sent disabled',
    })),
    required_blocks: blocks.map((b) => ({ label: b.label, text: b.text || null })),
    missing_blocks: blockProblems(line.description_md, blocks),
    problems,
    ready_for_etsy: problems.length === 0,
    activity: await local.listLineEvents(ctx.shop.id, line.id, 20),
  }
}

const LINE_PROPS = {
  line_id: str('Leave out to create a line. From guma_lines_list to change one.'),
  from_product_id: str(
    'Create the line from a product that already has its own Etsy listing: copies its title, description, tags, profiles and photos, and moves the listing id to the line (no new listing is made). Only when creating.',
  ),
  name: str('One line per island, e.g. "Maui – hang + magnet". Required for a new line.'),
  scale: str('e.g. 1:465k, when every choice shares one. With a Size variation, each member\'s Size value carries it.'),
  format: str('e.g. hang + magnet'),
  series_id: str('From guma_list_series.'),
  family_id: str('From guma_shelf_families: the family this listing sells from, e.g. Maui.'),
  listing_title: str('Etsy title: up to 140 characters; %, :, & and + at most once each.'),
  description_md: str('The whole Etsy description. It must carry every required block of every member: see guma_line_get.'),
  tags: { type: 'array', items: { type: 'string' }, description: 'Up to 13, each up to 20 characters.' },
  etsy_taxonomy_id: str('From guma_etsy_taxonomy_search.'),
  etsy_shipping_profile_id: str('From guma_etsy_status.'),
  etsy_readiness_state_id: str('From guma_etsy_status.'),
  etsy_return_policy_id: str('From guma_etsy_status.'),
  axis1_name: str('The first variation buyers pick. Default "Color".'),
  axis2_name: str('The second variation, or "" for none. Default "Size". Leave it out ("") while the island comes in one size: a one-option dropdown only adds a click.'),
  axis1_property_id: num('The Etsy property of the first variation: 200 = Etsy\'s own Primary color (shows in Etsy\'s color filter; values must be Etsy color names such as Green, Blue), 52047899002 = Secondary color, 513 = custom (default).'),
  axis2_property_id: num('The Etsy property of the second variation: 514 = custom (default), or 200 / 52047899002 as above.'),
  photo_etsy_image_ids: {
    type: 'array',
    items: { type: ['string', 'null'] },
    description: 'With photos: the listing_image_id each photo already has on the line\'s Etsy listing, in the same order (null for one not on Etsy yet). The sync then links those instead of uploading copies.',
  },
  photo_axis: num('Which variation the members\' linked photos follow: 1 or 2. Etsy links photos to one variation only.'),
  photos: { type: 'array', items: { type: 'string' }, description: `Absolute paths, in order, first is the hero. At most ${20} (Etsy's limit). Replaces the list; a photo already on Etsy keeps its image id.` },
  videos: { type: 'array', items: { type: 'string' }, description: 'Up to 2 absolute paths, trimmed already. Replaces the list.' },
}

export function lineTools(): ToolDef[] {
  return [
    {
      name: 'guma_lines_list',
      description: 'Product lines: one Etsy listing each, where the buyer picks a variation (e.g. Color and Size; one line per island, so each island keeps its own title and tags in Etsy search) and each choice is a Shelf product. Name, members, stock and Etsy state.',
      inputSchema: obj({}),
      handler: async (_a, ctx) =>
        (await local.listProductLines(ctx.shop.id)).map((l) => ({
          line_id: l.id,
          name: l.name,
          variations: [l.axis1_name, l.axis2_name].filter(Boolean),
          members: l.members.map((m) => ({ choice: [m.axis1_value, m.axis2_value].filter(Boolean).join(' / '), sku: m.sku, units_left: m.units_left, price: m.price })),
          etsy_listing_id: l.etsy_listing_id,
          etsy_state: l.etsy_state,
        })),
    },
    {
      name: 'guma_line_get',
      description:
        'One product line in full: its listing fields and photos, every member (product, stock, price, sku, linked photo), the whole variation matrix as Etsy will get it (a combination no member stands for goes in disabled), the required text blocks (the union of the members\': magnets on any member adds the magnet warning), what still stops a sync, and the activity log.',
      inputSchema: obj({ line_id: str('From guma_lines_list.') }, ['line_id']),
      handler: async (a, ctx) => lineView(ctx, String(a.line_id)),
    },
    {
      name: 'guma_line_upsert',
      description:
        'Create a product line, or change one: listing words, profiles, variation names, which variation photos follow, and the photo list. from_product_id turns a product with its own listing into a line that keeps that listing. Takes no price: each member\'s price is its product\'s, set by the person in Guma.',
      inputSchema: obj(LINE_PROPS),
      writes: true,
      handler: async (a, ctx) => {
        const shop = ctx.shop.id
        const problems: string[] = []
        if ('tags' in a) problems.push(...tagProblems(parseTags(a.tags)))
        if ('listing_title' in a && a.listing_title != null) problems.push(...titleProblems(String(a.listing_title)))
        if ('photos' in a && Array.isArray(a.photos) && a.photos.length > 20) problems.push(`${a.photos.length} photos; an Etsy listing holds 20.`)
        for (const path of [...(Array.isArray(a.photos) ? a.photos : []), ...(Array.isArray(a.videos) ? a.videos : [])])
          if (!String(path).startsWith('/')) problems.push(`path must be absolute: ${path}`)
          else if (!(await nodeFiles.facts(String(path))).exists) problems.push(`not found: ${path}`)
        if ('name' in a && !String(a.name ?? '').trim()) problems.push('name is blank.')
        // Counted before anything is saved, against the photos the line will have.
        if (Array.isArray(a.photo_etsy_image_ids)) {
          const have = Array.isArray(a.photos)
            ? a.photos.length
            : a.line_id
              ? (await local.loadProductLine(shop, String(a.line_id))).media.filter((m) => m.kind === 'photo').length
              : a.from_product_id
                ? (await local.loadProductListing(shop, String(a.from_product_id))).media.filter((m) => m.kind === 'photo').length
                : 0
          if (a.photo_etsy_image_ids.length !== have) problems.push(`photo_etsy_image_ids has ${a.photo_etsy_image_ids.length} entries for ${have} photos.`)
        }
        if (a.from_product_id && a.line_id) problems.push('from_product_id is only for creating a line.')
        if (problems.length) throw new Error(`Nothing saved:\n- ${problems.join('\n- ')}`)
        const patch: Record<string, unknown> = {}
        for (const k of ['name', 'scale', 'format', 'series_id', 'family_id', 'listing_title', 'description_md', 'etsy_taxonomy_id', 'etsy_shipping_profile_id', 'etsy_readiness_state_id', 'etsy_return_policy_id', 'axis1_name'])
          if (k in a) patch[k] = a[k]
        if ('axis2_name' in a) patch.axis2_name = String(a.axis2_name ?? '').trim() || null
        for (const k of ['axis1_property_id', 'axis2_property_id']) if (a[k] != null) patch[k] = Number(a[k])
        if ('photo_axis' in a) patch.photo_axis = a.photo_axis == null ? null : Number(a.photo_axis)
        if ('tags' in a) patch.tags = parseTags(a.tags)
        let lineId = a.line_id ? String(a.line_id) : null
        if (a.from_product_id) {
          const p = await local.loadProductListing(shop, String(a.from_product_id))
          const taken = await local.linesOfProduct(shop, p.id)
          if (taken.length) throw new Error(`That product is already in the line "${taken[0]!.name}".`)
          const base = {
            name: p.name,
            series_id: p.series_id,
            listing_title: p.listing_title,
            description_md: p.description_md,
            tags: p.tags,
            when_made: p.when_made,
            etsy_taxonomy_id: p.etsy_taxonomy_id,
            etsy_shipping_profile_id: p.etsy_shipping_profile_id,
            etsy_readiness_state_id: p.etsy_readiness_state_id,
            etsy_return_policy_id: p.etsy_return_policy_id,
          }
          lineId = await local.saveProductLine(shop, null, { ...base, ...patch } as never)
          if (!('photos' in a) && !('videos' in a)) await local.setProductLineMedia(shop, lineId, p.media.filter((m) => m.kind !== 'handout').map((m) => ({ kind: m.kind, path: m.path })))
          if (p.etsy_listing_id) {
            // The listing moves to the line; the product no longer has one of its own.
            // Onto the line first: a failure between the two must not leave a
            // live listing that nothing in Guma knows about.
            await local.setProductLineEtsy(shop, lineId, { etsy_listing_id: p.etsy_listing_id, etsy_state: p.etsy_state, etsy_last_synced_at: p.etsy_last_synced_at })
            await local.setProductEtsy(shop, p.id, { etsy_listing_id: null, etsy_state: 'none' })
            await local.logProductEvent(shop, p.id, { tool: 'guma_line_upsert', listingId: p.etsy_listing_id, result: 'ok', detail: `listing moved to product line ${lineId}` })
          }
          await local.logLineEvent(shop, lineId, { tool: 'guma_line_upsert', listingId: p.etsy_listing_id, result: 'ok', detail: `line made from product ${p.id} (${p.name})` })
        } else {
          lineId = await local.saveProductLine(shop, lineId, patch as never)
        }
        if ('photos' in a || 'videos' in a) {
          const current = (await local.loadProductLine(shop, lineId)).media
          const list = (v: unknown, kind: ProductMediaKind) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => ({ kind, path: String(x) }))
          const keep = (kind: ProductMediaKind) => current.filter((m) => m.kind === kind).map((m) => ({ kind, path: m.path }))
          await local.setProductLineMedia(shop, lineId, [...('photos' in a ? list(a.photos, 'photo') : keep('photo')), ...('videos' in a ? list(a.videos, 'video') : keep('video'))])
        }
        if (Array.isArray(a.photo_etsy_image_ids)) {
          const photos = (await local.loadProductLine(shop, lineId)).media.filter((m) => m.kind === 'photo')
          for (const [i, id] of (a.photo_etsy_image_ids as unknown[]).entries())
            if (id != null && String(id).trim()) await local.setLineMediaImageId(shop, lineId, photos[i]!.path, String(id).trim())
          await local.logLineEvent(shop, lineId, { tool: 'guma_line_upsert', result: 'ok', detail: `photo image ids set: ${(a.photo_etsy_image_ids as unknown[]).map((x) => x ?? '-').join(', ')}` })
        }
        return lineView(ctx, lineId)
      },
    },
    {
      name: 'guma_line_add_member',
      description:
        'Put a Shelf product in a line as one choice, e.g. Color "Forest green", Size "1:465k – 6.3 in". color (a name from the shop\'s color list, see guma_shelf_families) limits its stock to the Shelf pieces in that color, so one product in two colors is two choices with no split. sku is generated when left out (e.g. MAUI-GRE-465). photo_path links one of the line\'s photos to the choice. member_id changes an existing member instead: what is left out stays as it was, and "" clears it.',
      inputSchema: obj(
        {
          line_id: str(''),
          member_id: str('To change a member rather than add one.'),
          product_id: str('From guma_products_list.'),
          color: str('Only the pieces in this color count as its stock, e.g. Blue. Leave out for the whole product.'),
          batch_label: str('Older way to say the same: only batches with this typed label. Prefer color.'),
          axis1_value: str('e.g. Maui'),
          axis2_value: str('e.g. Forest green. Needed when the line has a second variation.'),
          sku: str('Stable and unique; generated from the line\'s scale and the values when left out.'),
          photo_path: str('One of the line\'s photo paths.'),
        },
        ['line_id', 'product_id', 'axis1_value'],
      ),
      writes: true,
      handler: async (a, ctx) => {
        const shop = ctx.shop.id
        const line = await local.loadProductLine(shop, String(a.line_id))
        const prefix = (line.name.normalize('NFKD').replace(/[^A-Za-z ]/g, '').trim().split(/\s+/)[0] ?? 'GUMA').slice(0, 4).toUpperCase()
        // Changing a member changes what was named and nothing else: leaving
        // out its color used to clear it, and its stock became every color's.
        const was = a.member_id ? line.members.find((m) => m.id === String(a.member_id)) : undefined
        if (a.member_id && !was) throw new Error(`No member ${a.member_id} in this line. guma_line_get lists them.`)
        const kept = (k: 'batch_label' | 'axis2_value' | 'photo_path') => (k in a ? (a[k] ? String(a[k]) : null) : (was?.[k] ?? null))
        const axis2 = kept('axis2_value')
        const sku = a.sku ? String(a.sku) : (was?.sku ?? suggestSku(prefix || 'GUMA', String(a.axis1_value), axis2))
        if (a.photo_path && !line.media.some((m) => m.kind === 'photo' && m.path === String(a.photo_path)))
          throw new Error(`${a.photo_path} is not one of the line's photos. Add it with guma_line_upsert first.`)
        let colorId: string | null = 'color' in a ? null : (was?.color_id ?? null)
        if (a.color) {
          const found = (await local.listColors(shop)).find((c) => c.name.toLowerCase() === String(a.color).trim().toLowerCase())
          if (!found) throw new Error(`${a.color} is not in the color list. guma_shelf_families shows it; guma_set_piece_color adds one.`)
          colorId = found.id
        }
        const id = await local.saveLineMember(shop, line.id, {
          id: a.member_id ? String(a.member_id) : undefined,
          product_id: String(a.product_id),
          batch_label: kept('batch_label'),
          color_id: colorId,
          axis1_value: String(a.axis1_value),
          axis2_value: axis2,
          sku,
          photo_path: kept('photo_path'),
        })
        await local.logLineEvent(shop, line.id, { tool: 'guma_line_add_member', result: 'ok', detail: `${a.axis1_value}${a.axis2_value ? ` / ${a.axis2_value}` : ''} = product ${a.product_id}${a.color ? ` (color ${a.color})` : a.batch_label ? ` (label ${a.batch_label})` : ''}, sku ${sku}` })
        const view = await lineView(ctx, line.id)
        return { member_id: id, sku, photo_problems: photoLinkProblems(await local.loadProductLine(shop, line.id)), line: view }
      },
    },
    {
      name: 'guma_line_remove_member',
      description:
        'Take a member out of a line, in Guma only. The Shelf product stays as it is. On Etsy the choice disappears at the next guma_etsy_line_sync (to keep it but stop selling, leave it in at 0 stock: it is sent disabled).',
      inputSchema: obj({ line_id: str(''), member_id: str('From guma_line_get.') }, ['line_id', 'member_id']),
      writes: true,
      handler: async (a, ctx) => {
        const line = await local.loadProductLine(ctx.shop.id, String(a.line_id))
        const m = line.members.find((x) => x.id === String(a.member_id))
        if (!m) throw new Error('No such member in this line.')
        await local.detachLineMember(ctx.shop.id, line.id, m.id)
        await local.logLineEvent(ctx.shop.id, line.id, { tool: 'guma_line_remove_member', result: 'ok', detail: `${m.axis1_value}${m.axis2_value ? ` / ${m.axis2_value}` : ''} (${m.sku}) taken out` })
        return lineView(ctx, line.id)
      },
    },
    {
      name: 'guma_line_price',
      description:
        'guma_product_price for every member of a line, as one table: price (the person\'s), cost of one piece, Etsy\'s cut, what is kept, margin. Members sharing a product share its price. A member with no price is listed as such; guma_etsy_line_sync refuses until it has one. Report the figures as returned.',
      inputSchema: obj({ line_id: str('') }, ['line_id']),
      writes: true,
      handler: async (a, ctx) => {
        const line = await local.loadProductLine(ctx.shop.id, String(a.line_id))
        const done = new Map<string, Awaited<ReturnType<typeof priceCheck>> | { error: string }>()
        for (const m of line.members)
          if (!done.has(m.product_id))
            done.set(m.product_id, await priceCheck(ctx, m.product_id).catch((e: Error) => ({ error: e.message })))
        return line.members.map((m) => {
          const r = done.get(m.product_id)!
          return 'error' in r
            ? { choice: [m.axis1_value, m.axis2_value].filter(Boolean).join(' / '), sku: m.sku, product: m.product_name, price: null, problem: r.error }
            : { choice: [m.axis1_value, m.axis2_value].filter(Boolean).join(' / '), sku: m.sku, product: m.product_name, price: r.price, cost_per_piece: r.cost_per_piece, fee: r.fee, kept: r.kept, margin: r.margin, margin_pct: r.margin_pct, below_cost: r.below_cost, note: r.note }
        })
      },
    },
    {
      name: 'guma_etsy_line_sync',
      description:
        'Push a product line to its Etsy listing: title, description, tags and profiles; photos not yet on it; then the whole inventory, one offering per member (its price, quantity = its Shelf stock, its sku; a member at 0 stock is disabled, not dropped); then photos linked to options. Reads the listing\'s inventory first and refuses if its variations were changed on Etsy since Guma last synced, unless force_inventory: true. Never publishes or unpublishes: an active listing stays active. A line with no listing gets a DRAFT. dry_run: true shows the full before and after of the listing and every offering, and sends nothing.',
      inputSchema: obj(
        {
          line_id: str(''),
          dry_run: bool('Show everything that would be sent; send nothing.'),
          force_inventory: bool('Replace variations that were changed on Etsy. Only after the person has seen the dry run.'),
          videos: bool('Upload the line\'s videos too (always on a new listing). Default false.'),
        },
        ['line_id'],
      ),
      writes: true,
      handler: async (a, ctx) => etsyLines.syncLine(lineDeps(ctx), nodeFiles, String(a.line_id), { dryRun: !!a.dry_run, forceInventory: !!a.force_inventory, videos: !!a.videos }),
    },
    {
      name: 'guma_etsy_remove_images',
      description:
        'Remove images from a listing by listing_image_id, e.g. old photos after new ones were uploaded. Needs confirm: true, never removes the last image, and logs every removal. Etsy keeps a copy, so an image removed by mistake can be put back by its id. Never removes a listing.',
      inputSchema: obj(
        {
          line_id: str('The line whose listing it is.'),
          product_id: str('Or the product, for a single listing.'),
          listing_image_ids: { type: 'array', items: { type: 'string' }, description: 'From guma_etsy_line_sync dry run (other_images_on_listing) or guma_etsy_get_listing.' },
          confirm: bool('Must be true.'),
        },
        ['listing_image_ids', 'confirm'],
      ),
      writes: true,
      handler: async (a, ctx) =>
        etsyLines.removeImages(lineDeps(ctx), { lineId: a.line_id ? String(a.line_id) : undefined, productId: a.product_id ? String(a.product_id) : undefined }, (a.listing_image_ids ?? []).map(String), a.confirm === true),
    },
  ]
}

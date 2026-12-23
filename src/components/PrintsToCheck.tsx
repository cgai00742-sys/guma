/**
 * Prints to check — every print the printer logged, waiting for a person to
 * say how it came off and where it belongs (CG, 24 Nov 2026).
 *
 * The first Prusa Connect sync wrote straight onto RS850: how each print
 * came off, which project, which assembly the pieces went into. A day later
 * CG found a plate had failed on quality, and Guma would not let him say so
 * (its pieces were already placed), nor tie it to the reprint that had
 * already been recorded.
 *
 * So prints wait here first. What the printer said is shown as fact; what
 * Guma guesses (the project) is offered beside the field, never filled in;
 * how it came off is always the person's call. Approving puts prints on
 * their projects OLDEST FIRST, so a failure queues its reprint before the
 * reprint arrives and the two are linked without anyone linking them.
 *
 * It lives at the top of Projects, not on a page of its own (CG, 25 Nov:
 * "what a user needs to check off when entering the Projects tab ... less
 * is more"), and shows nothing at all when nothing is waiting.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import * as data from '../lib/data'
import { listInbox, decideInbox, setInboxStatus, listJobs, listAssemblies, listClients, listShelf, listFamilies, listColors } from '../lib/data'
import type { AssemblyRow, ClientRow, InboxDecision, InboxRow, JobListRow, ProductFamily, ProductRow, ShopColor, ShopContext } from '../lib/data.types'
import { placeOf } from '../lib/data.types'
import { startProject, type StartInput } from '../lib/startProject'
import { plateName, withGuesses, wrongScale, type GuessedRow } from '../lib/plateName'
import { approveInbox, measureKeptFiles, notReady, objectCalls } from '../lib/printInbox'
import { addLine, familyHome, guessLine, newLineFrom } from '../lib/making'
import ColorPick from './ColorPick'
import { LineFields } from './InHouse'
import { Flash, useFlash } from './Saving'
import { SizeNote } from './PieceSizes'
import { PrintPictures } from './PrintPhotos'

const REASONS = ['Quality', 'Adhesion', 'Warping', 'Layer shift', 'Spaghetti', 'Stringing', 'Cancelled', 'Test print']
/** Shown before "show the rest": the oldest few, since they go first. */
const FIRST = 4

function when(iso: string | null): string {
  if (!iso) return 'date unknown'
  const day = iso.slice(0, 10)
  const time = /T(\d\d:\d\d)/.exec(iso)?.[1]
  return time ? `${day} ${time}` : day
}

function hm(min: number | null): string {
  if (min == null) return '—'
  const h = Math.floor(min / 60)
  const m = Math.round(min - h * 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

/** How many prints are waiting -- for the Dashboard and a project page. A
 *  missing or failing read counts as none rather than breaking the page. */
export function useWaitingPrints(ctx: ShopContext | null, deps: unknown[] = []): InboxRow[] {
  const [rows, setRows] = useState<InboxRow[]>([])
  useEffect(() => {
    if (!ctx) return
    let live = true
    Promise.resolve()
      .then(() => listInbox(ctx.shop.id, 'new'))
      .then(
        (r) => live && setRows(Array.isArray(r) ? r : []),
        () => {},
      )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx?.shop.id, ...deps])
  return rows
}

export function PrintsToCheck({ ctx }: { ctx: ShopContext }) {
  const [search, setSearch] = useSearchParams()
  const only = search.get('prints')
  // Every print, not only the waiting ones: where the others went is what
  // the guesses are made from, so filing one updates the rest at once.
  const [every, setEvery] = useState<InboxRow[] | null>(null)
  const [jobs, setJobs] = useState<JobListRow[]>([])
  const rows = useMemo(() => (every ? withGuesses(every, jobs) : null), [every, jobs])
  const [assemblies, setAssemblies] = useState<Record<string, AssemblyRow[]>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Why a print would not approve, shown on its own card too: the banner
  // at the top is out of sight from a card far down the list (CG, 6 Dec).
  const [stuck, setStuck] = useState<{ id: string; said: string } | null>(null)
  // The file names a printer the shop does not have: ask which machine ran
  // it, in a pop-up, then approve again (CG, 6 Dec).
  const [askMachine, setAskMachine] = useState<{ id: string; fileName: string; model: string | null } | null>(null)
  const [all, setAll] = useState(false)
  const [flash, say] = useFlash()

  const reload = useCallback(async () => {
    const [r, j] = await Promise.all([listInbox(ctx.shop.id, 'all'), listJobs(ctx.shop.id)])
    const list = Array.isArray(r) ? r : []
    latest.current = Object.fromEntries(list.map((x) => [x.id, x.decision]))
    setEvery(list)
    // A family's project takes prints whatever stage it was left at.
    setJobs(j.filter((x) => x.phase !== 'delivered' || x.facts.byFamily))
  }, [ctx.shop.id])
  useEffect(() => {
    // Read safely: a shop whose data layer has no Inbox shows no section.
    Promise.resolve()
      .then(reload)
      .catch(() => setEvery([]))
  }, [reload])

  // Prints kept before Guma read sizes are measured from their kept files,
  // once, in the background. The approved ones too: they are what a new
  // print's size is checked against.
  const measuring = useRef(false)
  useEffect(() => {
    if (!every || measuring.current) return
    measuring.current = true
    void measureKeptFiles(ctx.shop.id, data, every).then(async (any) => {
      if (!any) return
      const fresh = new Map((await listInbox(ctx.shop.id, 'all')).map((r) => [r.id, r.objects]))
      // Only the sizes: an answer given meanwhile is not read over.
      setEvery((rs) => rs?.map((r) => ({ ...r, objects: fresh.get(r.id) ?? r.objects })) ?? null)
    }).catch(() => {})
  }, [every, ctx.shop.id])

  // The assemblies of every project a waiting print points at.
  useEffect(() => {
    if (!rows) return
    const want = [...new Set(rows.map((r) => r.decision.jobId).filter((x): x is string => !!x))].filter((id) => !(id in assemblies))
    if (!want.length) return
    void Promise.all(want.map(async (id) => [id, await listAssemblies(ctx.shop.id, id)] as const)).then((pairs) =>
      setAssemblies((a) => ({ ...a, ...Object.fromEntries(pairs) })),
    )
  }, [rows, assemblies, ctx.shop.id])

  const shown = useMemo(() => (rows ?? []).filter((r) => !only || r.decision.jobId === only || r.suggestedJobId === only), [rows, only])
  const byFamily = (r: InboxRow) => jobs.some((j) => j.jobId === r.decision.jobId && !!j.facts.byFamily)
  const ready = shown.filter((r) => !notReady(r, byFamily(r)))
  const guessable = shown.filter((r) => !r.decision.jobId && r.suggestedJobId && jobs.some((j) => j.jobId === r.suggestedJobId))
  const jobName = (id: string | null | undefined) => {
    const j = jobs.find((x) => x.jobId === id)
    return j ? j.title : null
  }

  // Every save on this screen goes through one queue, in order, each built
  // on the newest answer for that print -- two quick changes to one print
  // each started from the print as drawn, so the second undid the first;
  // and Approve waits for the queue, so it never reads a print mid-save.
  const writes = useRef<Promise<unknown>>(Promise.resolve())
  const latest = useRef<Record<string, InboxDecision>>({})

  async function decide(row: InboxRow, patch: Partial<InboxDecision>) {
    const base = latest.current[row.id] ?? row.decision
    const next = { ...base, ...patch }
    // A new project means a new set of assemblies; an assembly chosen on
    // the old one is gone. The Shelf is the shop's, so it stays.
    if ('jobId' in patch && patch.jobId !== base.jobId) {
      next.assemblyId = null
      if (next.place?.kind === 'assembly') next.place = null
    }
    latest.current[row.id] = next
    setEvery((rs) => rs?.map((r) => (r.id === row.id ? { ...r, decision: next } : r)) ?? null)
    const write = writes.current.then(() => decideInbox(ctx.shop.id, row.id, next))
    writes.current = write.catch(() => {})
    try {
      await write
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      await reload()
    }
  }

  async function approve(ids: string[]) {
    setBusy(true)
    setError(null)
    setStuck(null)
    try {
      await writes.current
      const res = await approveInbox(ctx, data, ids)
      const bad = res.find((r) => !r.ok)
      const good = res.filter((r) => r.ok).length
      if (good) say(`${good} print${good === 1 ? '' : 's'} put on ${good === 1 ? 'its project' : 'their projects'}.`)
      if (bad?.needsMachine) {
        const r = rows?.find((x) => x.id === bad.id)
        setAskMachine({ id: bad.id, fileName: r?.fileName ?? 'This print', model: bad.needsMachine.model })
      } else if (bad) {
        setError(`Stopped at ${bad.said} The prints after it are still waiting — they may be its reprints.`)
        setStuck({ id: bad.id, said: bad.said })
      }
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** A project made from the picker, and the other waiting prints that look
   *  like it -- the same pieces, or its name on the plate or the file --
   *  offered, not filed (CG, 25 Nov: 18 prints of one 32-inch model, no
   *  project for them yet). */
  const [made, setMade] = useState<{ jobId: string; title: string } | null>(null)
  // Four letters or more: a short name ("Fins") would match unrelated files.
  const alike = made
    ? (rows ?? []).filter(
        (r) =>
          !r.decision.jobId &&
          !wrongScale(r, made.title) &&
          (r.suggestedJobId === made.jobId ||
            (made.title.length >= 4 && [plateName(r).title, r.fileName].some((n) => n.toLowerCase().includes(made.title.toLowerCase())))),
      )
    : []

  /** Several prints at once, one after another: saved together, SQLite
   *  turned some away as busy and those prints silently kept no project. */
  async function decideEach(list: InboxRow[], patch: (r: InboxRow) => Partial<InboxDecision>) {
    setBusy(true)
    try {
      for (const r of list) await decide(r, patch(r))
    } finally {
      setBusy(false)
    }
  }

  // What is on the Shelf, for "the good pieces go", and the families, sizes
  // and colors in-house pieces are filed under.
  const [products, setProducts] = useState<ProductRow[]>([])
  const [families, setFamilies] = useState<ProductFamily[]>([])
  const [colors, setColors] = useState<ShopColor[]>([])
  const reloadLines = useCallback(async () => {
    const [p, f, c] = await Promise.all([listShelf(ctx.shop.id, true), listFamilies(ctx.shop.id), listColors(ctx.shop.id)])
    setProducts(Array.isArray(p) ? p.filter((x) => !x.archived) : [])
    setFamilies(Array.isArray(f) ? f.filter((x) => !x.archived) : [])
    setColors(Array.isArray(c) ? c : [])
  }, [ctx.shop.id])
  useEffect(() => {
    Promise.resolve()
      .then(reloadLines)
      .catch(() => {})
  }, [reloadLines, rows?.length])

  /** A family picked: its prints go on the one project behind it. */
  async function pickFamily(row: InboxRow, familyId: string) {
    setBusy(true)
    setError(null)
    try {
      const jobId = await familyHome(ctx.shop.id, data, familyId)
      setJobs((await listJobs(ctx.shop.id)).filter((x) => x.phase !== 'delivered' || x.facts.byFamily))
      await reloadLines()
      await decide(row, { jobId })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** A size or layout started from a print, and that piece put on it. */
  async function startLine(row: InboxRow, label: string, familyId: string, line: { layout: string; scale: string; setOf: number | null }): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      const id = await addLine(ctx.shop.id, data, families.find((f) => f.id === familyId) ?? null, line)
      await reloadLines()
      await decide(row, { lines: { ...((latest.current[row.id] ?? row.decision).lines ?? {}), [label]: id } })
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  // Clients, for the "For a client" form -- read when first wanted.
  const [clients, setClients] = useState<ClientRow[] | null>(null)
  const wantClients = () => {
    if (clients) return
    Promise.resolve()
      .then(() => listClients(ctx.shop.id))
      .then((c) => setClients(c), () => setClients([]))
  }

  /** Start the project and file this print in it. True when it worked, so
   *  the form closes only then and keeps what was typed otherwise. */
  async function createFor(row: InboxRow, input: StartInput): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      const jobId = await startProject(ctx, data, input, 'Prints to check')
      setJobs(await listJobs(ctx.shop.id).then((j) => j.filter((x) => x.phase !== 'delivered' || x.facts.byFamily)))
      if (input.kind === 'client') setClients(null)
      if (input.kind === 'family') await reloadLines()
      await decide(row, { jobId })
      const title = input.title.trim()
      setMade({ jobId, title })
      say(
        input.kind === 'client'
          ? `${title} started for ${(clients ?? []).find((c) => c.name.trim().toLowerCase() === input.clientName.trim().toLowerCase())?.name ?? input.clientName.trim()} — it is on the board at Intake, waiting for its quote.`
          : input.kind === 'family'
            ? `${title} is a family now, on In-house.`
            : `${title} started as a one-off build.`,
      )
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function setAside(row: InboxRow) {
    setBusy(true)
    try {
      await setInboxStatus(ctx.shop.id, row.id, 'ignored')
      say(`${row.fileName} set aside — not counted on any project.`)
      await reload()
    } finally {
      setBusy(false)
    }
  }

  // Nothing waiting: no section at all. The flash still shows what just
  // happened, so approving the last print is not met with silence.
  if (!rows || (shown.length === 0 && !only)) return flash ? <div className="wrap" style={{ paddingTop: 12 }}><Flash message={flash} /></div> : null
  const list = all ? shown : shown.slice(0, FIRST)

  return (
    <div className="wrap" style={{ paddingTop: 16 }} id="prints-to-check">
      <div className="pane" style={{ marginBottom: 0 }}>
        <div className="section-head" style={{ marginBottom: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>
              {shown.length} print{shown.length === 1 ? '' : 's'} to check
            </h3>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)', marginTop: 3 }}>
              from your printer · oldest first · nothing reaches a project until you say how it came off
            </div>
          </div>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {only && (
              <span className="chip">
                {jobName(only) ?? 'one project'}{' '}
                <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 0 }} onClick={() => setSearch({})}>
                  show all
                </button>
              </span>
            )}
            {guessable.length > 0 && (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                title="Take Guma's guess of the project on every print that has one and no project yet. You still say how each came off."
                onClick={() => void decideEach(guessable, (r) => ({ jobId: r.suggestedJobId }))}
              >
                Use the suggested project for {guessable.length}
              </button>
            )}
            <button type="button" className="btn sm primary" disabled={busy || ready.length === 0} onClick={() => void approve(ready.map((r) => r.id))}>
              {busy ? 'Approving…' : `Approve ${ready.length} ready`}
            </button>
          </span>
        </div>

        <Flash message={flash} />
        {made && alike.length > 0 && (
          <div className="attn warn" role="note" style={{ marginBottom: 8 }}>
            <span>
              {alike.length} other print{alike.length === 1 ? ' looks' : 's look'} like {made.title}.{' '}
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => {
                  const to = made.jobId
                  setMade(null)
                  void decideEach(alike, () => ({ jobId: to }))
                }}
              >
                File {alike.length === 1 ? 'it' : `all ${alike.length}`} in {made.title}
              </button>{' '}
              <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 0 }} onClick={() => setMade(null)}>
                no
              </button>
            </span>
          </div>
        )}
        {askMachine && (
          <MachinePicker
            fileName={askMachine.fileName}
            model={askMachine.model}
            machines={ctx.printerRows.filter((p) => !Number(p.archived))}
            onPick={(printerId) => {
              const r = rows?.find((x) => x.id === askMachine.id)
              setAskMachine(null)
              if (r) void decide(r, { printerId }).then(() => approve([r.id]))
            }}
            onCancel={() => {
              setStuck({ id: askMachine.id, said: `Guma needs to know which machine printed it — the file says ${askMachine.model ?? 'no printer'}.` })
              setAskMachine(null)
            }}
          />
        )}
        {error && (
          <div className="attn crit" role="alert" style={{ marginBottom: 8 }}>
            <span>{error}</span>
          </div>
        )}

        {list.map((row) => (
          <InboxCard
            key={row.id}
            ctx={ctx}
            row={row}
            jobs={jobs}
            assemblies={row.decision.jobId ? (assemblies[row.decision.jobId] ?? []) : []}
            busy={busy}
            onDecide={(p) => void decide(row, p)}
            onApprove={() => void approve([row.id])}
            stuck={stuck?.id === row.id ? stuck.said : null}
            onIgnore={() => void setAside(row)}
            onCreate={(input) => createFor(row, input)}
            clients={clients}
            wantClients={wantClients}
            products={products}
            families={families}
            colors={colors}
            onColorsChanged={reloadLines}
            onFamily={(id) => void pickFamily(row, id)}
            onLine={(label, familyId, line) => startLine(row, label, familyId, line)}
          />
        ))}
        {shown.length > FIRST && (
          <button type="button" className="linkbtn" style={{ width: 'auto' }} onClick={() => setAll((x) => !x)}>
            {all ? 'Show fewer' : `Show the other ${shown.length - FIRST}`}
          </button>
        )}
      </div>
    </div>
  )
}

function InboxCard({
  ctx,
  row,
  jobs,
  assemblies,
  busy,
  onDecide,
  onApprove,
  stuck,
  onIgnore,
  onCreate,
  clients,
  wantClients,
  products,
  families,
  colors,
  onColorsChanged,
  onFamily,
  onLine,
}: {
  ctx: ShopContext
  row: GuessedRow
  jobs: JobListRow[]
  assemblies: AssemblyRow[]
  busy: boolean
  onDecide: (patch: Partial<InboxDecision>) => void
  onApprove: () => void
  stuck: string | null
  onIgnore: () => void
  onCreate: (input: StartInput) => Promise<boolean>
  clients: ClientRow[] | null
  wantClients: () => void
  products: ProductRow[]
  families: ProductFamily[]
  colors: ShopColor[]
  onColorsChanged: () => Promise<void>
  onFamily: (familyId: string) => void
  onLine: (label: string, familyId: string, line: { layout: string; scale: string; setOf: number | null }) => Promise<boolean>
}) {
  // The new-project form, open or not: what kind, its name, the client.
  const [naming, setNaming] = useState<{ kind: 'family' | 'inhouse' | 'client'; title: string; client: string } | null>(null)
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const clash = naming && naming.kind !== 'family' && naming.title.trim() ? jobs.find((j) => same(j.title, naming.title)) : undefined
  const known = naming?.kind === 'client' && naming.client.trim() ? (clients ?? []).find((c) => same(c.name, naming.client)) : undefined
  const canCreate = !!naming && !!naming.title.trim() && !clash && (naming.kind !== 'client' || !!naming.client.trim())
  const listId = `clients-${row.id}`
  const calls = objectCalls(row)
  const failed = calls.filter((c) => c.call === 'failed')
  const d = row.decision
  const decided = row.status !== 'new'
  const job = jobs.find((j) => j.jobId === d.jobId)
  const byFamily = !!job?.facts.byFamily
  const home = byFamily ? families.find((f) => f.job_id === job!.jobId) : undefined
  const missing = notReady(row, byFamily)
  const inhouse = job?.facts.kind === 'inhouse'
  // The plate names the print: a 3MF reused for its settings keeps its old
  // file name (CG, 22 Dec).
  const plate = plateName(row)
  // A family holds every scale, so no plate is the wrong size for it.
  const off = job && !byFamily ? wrongScale(row, job.title) : null
  const twin = off ? jobs.find((j) => same(j.title, off.twin)) : undefined
  const fileMaterial = row.materialText ?? 'the file’s'
  // Any answer here is the inspection: until one is given, nothing is
  // highlighted and the print cannot be approved.
  const setCall = (label: string, call: 'good' | 'failed') =>
    onDecide({ inspected: true, objects: { ...(d.objects ?? {}), ...Object.fromEntries(calls.map((c) => [c.label, c.call])), [label]: call } })
  const setAll = (call: 'good' | 'failed') => onDecide({ inspected: true, objects: Object.fromEntries(calls.map((c) => [c.label, call])) })
  const asked = !!d.inspected || decided
  const over = row.minutes != null && row.estMinutes != null && row.minutes > row.estMinutes * 1.5 + 10

  return (
    <div className="pane" data-testid={`inbox-${row.id}`} style={{ opacity: decided ? 0.7 : 1, marginBottom: 10, background: 'var(--bg)' }}>
      {/* What the printer said: facts, not choices. */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ color: row.state === 'stopped' ? 'var(--warn)' : 'var(--ok)', fontFamily: 'var(--mono)', fontSize: 11 }}>
          {row.state === 'stopped' ? 'STOPPED' : 'FINISHED'}
        </span>
        {plate.from === 'plate' ? (
          <b style={{ fontSize: 14 }}>{plate.title}</b>
        ) : (
          <b style={{ fontFamily: 'var(--mono)', fontSize: 12, wordBreak: 'break-all' }}>{row.fileName}</b>
        )}
        <span className="pmeta">
          ended {when(row.endedAt)} · ran {hm(row.minutes)}
          {row.estMinutes != null ? ` (sliced ${hm(row.estMinutes)})` : ''}
          {row.facts.job != null ? ` · Connect job ${row.facts.job}` : ''}
        </span>
        {decided && <span className="chip" style={{ marginLeft: 'auto' }}>{row.status === 'approved' ? 'approved' : 'set aside'}</span>}
      </div>
      {row.measuredScale && (
        <div className="attn warn" role="note" style={{ marginTop: 6 }}>
          <span>
            {plate.namedScale ? `The pieces are named ${plate.namedScale}, but they measure ${row.measuredScale}` : `The pieces measure ${row.measuredScale}`}, going by the same
            pieces you approved before. Guma goes by the size.
          </span>
        </div>
      )}
      {plate.from === 'plate' && (
        <div className="hint" style={{ marginTop: 4, wordBreak: 'break-all' }}>
          File: <span style={{ fontFamily: 'var(--mono)' }}>{row.fileName}</span>
          {plate.fileScale ? ` — the file name says ${plate.fileScale}, the plate is ${plate.scale}. Guma goes by the plate.` : ''}
        </div>
      )}
      {(row.facts.spools?.length || row.facts.cancelled?.length || row.facts.notes?.length || over) && (
        <div className="hint" style={{ marginTop: 4 }}>
          {row.facts.spools?.length ? `Spools: ${row.facts.spools.map((s) => `${s.name}${s.material ? ` (${s.material})` : ''} ${Math.round(s.grams * 10) / 10} g`).join(', ')}. ` : ''}
          {row.facts.cancelled?.length ? `Cancelled in Connect: ${row.facts.cancelled.join(', ')}. ` : ''}
          {over ? 'Ran far longer than sliced — paused, or left on the bed? ' : ''}
          {(row.facts.notes ?? []).join(' ')}
        </div>
      )}

      {/* The photo first: it is what the inspection is made from. */}
      <PrintPictures ctx={ctx} inboxId={row.id} />

      {!decided && (
        <div className="grid2" style={{ marginTop: 10, gap: 12 }}>
          <div className="fld">
            <label>Family or project</label>
            {/* Names only: the reference number is for paperwork, the name
                is how a project is found (CG, 25 Nov). The last option
                starts one, for a print whose project does not exist yet. */}
            {naming == null ? (
              <select
                aria-label="Project"
                value={home ? `fam:${home.id}` : (d.jobId ?? '')}
                onChange={(e) => {
                  if (e.target.value === '__new') setNaming({ kind: 'inhouse', title: row.newTitle, client: '' })
                  else if (e.target.value === '__family') setNaming({ kind: 'family', title: newLineFrom(row.newTitle, row.newTitle, null, families).familyName, client: '' })
                  else if (e.target.value.startsWith('fam:')) onFamily(e.target.value.slice(4))
                  else onDecide({ jobId: e.target.value || null })
                }}
                disabled={busy}
              >
                <option value="">— not decided —</option>
                {families.length > 0 && (
                  <optgroup label="Families you make">
                    {families.map((f) => (
                      <option key={f.id} value={`fam:${f.id}`}>
                        {f.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Projects">
                  {/* A project now read by family is reached through it. */}
                  {jobs.filter((j) => !j.facts.byFamily || (j.jobId === d.jobId && !home)).map((j) => (
                    <option key={j.jobId} value={j.jobId}>
                      {j.title}
                    </option>
                  ))}
                </optgroup>
                <option value="__family">+ New family…</option>
                <option value="__new">+ New project…</option>
              </select>
            ) : (
              <form
                className="pane"
                style={{ margin: 0, padding: 10, display: 'grid', gap: 8 }}
                aria-label="Start a new project"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setNaming(null)
                }}
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!canCreate || busy) return
                  const input: StartInput =
                    naming.kind === 'client'
                      ? { kind: 'client', title: naming.title, clientName: naming.client }
                      : { kind: naming.kind, title: naming.title }
                  void onCreate(input).then((ok) => ok && setNaming(null))
                }}
              >
                <div className="seg" role="group" aria-label="Whose project">
                  <button type="button" aria-pressed={naming.kind === 'family'} onClick={() => setNaming({ ...naming, kind: 'family' })}>
                    A family you make
                  </button>
                  <button type="button" aria-pressed={naming.kind === 'inhouse'} onClick={() => setNaming({ ...naming, kind: 'inhouse' })}>
                    Your own, built once
                  </button>
                  <button
                    type="button"
                    aria-pressed={naming.kind === 'client'}
                    onClick={() => {
                      wantClients()
                      setNaming({ ...naming, kind: 'client' })
                    }}
                  >
                    For a client
                  </button>
                </div>
                {naming.kind === 'client' && (
                  <div>
                    <input
                      list={listId}
                      value={naming.client}
                      placeholder="Client — pick one, or type a new name"
                      aria-label="Client"
                      onChange={(e) => setNaming({ ...naming, client: e.target.value })}
                    />
                    <datalist id={listId}>
                      {(clients ?? []).map((c) => (
                        <option key={c.id} value={c.name} />
                      ))}
                    </datalist>
                    {naming.client.trim() && (
                      <div className="hint">
                        {known ? `${known.name}, already in Clients — their details stay as they are.` : `A new client, “${naming.client.trim()}”. Add their details in Clients after.`}
                      </div>
                    )}
                  </div>
                )}
                <input
                  autoFocus
                  value={naming.title}
                  placeholder={naming.kind === 'client' ? 'What it is, e.g. Proa hull fittings' : naming.kind === 'family' ? 'Name the family, e.g. Maui' : 'Name the project, e.g. 32 Inch Wood Filled Model'}
                  aria-label="New project name"
                  onChange={(e) => setNaming({ ...naming, title: e.target.value })}
                />
                {clash && (
                  <div className="hint" style={{ color: 'var(--warn)' }}>
                    You already have “{clash.title}”.{' '}
                    <button
                      type="button"
                      className="linkbtn"
                      style={{ width: 'auto', marginTop: 0 }}
                      onClick={() => {
                        onDecide({ jobId: clash.jobId })
                        setNaming(null)
                      }}
                    >
                      use it
                    </button>
                  </div>
                )}
                <div className="hint" style={{ marginTop: 0 }}>
                  {naming.kind === 'client'
                    ? 'Goes on the board at Intake with an unpriced draft quote — it still needs quoting before it moves on.'
                    : naming.kind === 'family'
                      ? 'One design in every size, color and layout, like Maui.'
                      : 'Your own work, made once: no quote, its own stages and checklist.'}
                </div>
                <div className="btnrow" style={{ marginTop: 0 }}>
                  <button type="submit" className="btn sm primary" disabled={busy || !canCreate}>
                    {busy ? 'Starting…' : 'Start it'}
                  </button>
                  <button type="button" className="btn sm ghost" onClick={() => setNaming(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
            {off && naming == null && (
              <div className="attn warn" role="note" style={{ marginTop: 6 }}>
                <span>
                  This plate is {off.plate}, but {job!.title} is {off.project}. Filed here, two sizes share one project’s costs and piece counts.{' '}
                  {twin ? (
                    <button type="button" className="btn sm" disabled={busy} onClick={() => onDecide({ jobId: twin.jobId })}>
                      Use {twin.title}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => {
                        if (!inhouse) wantClients()
                        setNaming({ kind: inhouse ? 'inhouse' : 'client', title: off.twin, client: inhouse ? '' : job!.clientName })
                      }}
                    >
                      Start {off.twin}…
                    </button>
                  )}
                </span>
              </div>
            )}
            {row.suggestedJobId && d.jobId !== row.suggestedJobId && (
              <div className="hint" style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <span>
                  {d.jobId ? 'Guma guessed another: ' : 'Guma’s guess: '}
                  {/* Rows saved before 25 Nov carry the reference number. */}
                  {(row.suggestReason ?? '').replace(/\b[A-Z]+-\d{4}-\d{4}\s/g, '')}
                </span>
                <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 0 }} onClick={() => onDecide({ jobId: row.suggestedJobId })}>
                  use {jobs.find((j) => j.jobId === row.suggestedJobId)?.title ?? 'it'}
                </button>
              </div>
            )}
          </div>
          <div className="fld">
            <label>Spool it ran on</label>
            <select value={d.materialId ?? ''} onChange={(e) => onDecide({ materialId: e.target.value || null })} disabled={busy}>
              <option value="">As the file says ({fileMaterial})</option>
              {ctx.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            {row.facts.spools?.length ? <div className="hint">Grams come from what the printer measured, not the file.</div> : null}
          </div>
        </div>
      )}

      {/* How it came off: always the person's call. */}
      <div className="objresults" role="group" aria-label={`How ${row.fileName} came off`} style={{ marginTop: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
          <span className="lbl">How it came off{asked ? '' : ' — your inspection'}</span>
          {!decided && !asked && calls.length > 0 && (
            <>
              <button type="button" className="btn sm" onClick={() => setAll('good')}>
                ✓ All came off clean
              </button>
              <button type="button" className="btn sm" onClick={() => setAll('failed')}>
                ✕ All failed
              </button>
            </>
          )}
          {!decided && asked && calls.length > 1 && (
            <>
              <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 0, fontSize: 11 }} onClick={() => setAll('good')}>
                all good
              </button>
              <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 0, fontSize: 11 }} onClick={() => setAll('failed')}>
                all failed
              </button>
            </>
          )}
        </div>
        {calls.length === 0 && <div className="hint">Guma has no copy of the file, so it cannot list the objects.</div>}
        {calls.map((c) => {
          const o = row.objects?.find((x) => x.label === c.label)
          const odd = row.oddSizes[c.label]
          return (
            <div key={c.label} className={`objrow ${c.call === 'failed' ? 'failed' : ''}`.trim()}>
              <span style={{ flex: 1 }}>
                {c.label}
                {o && o.qty > 1 ? ` ×${o.qty}` : ''}
                <SizeNote sizes={o?.sizes} />
                {odd && (
                  <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--warn)' }}>
                    measures {odd}
                  </span>
                )}
              </span>
              <span className="seg" role="group" aria-label={`How ${c.label} came off`}>
                <button type="button" disabled={decided} className={`segbtn printed ${asked && c.call === 'good' ? 'on' : ''}`} aria-pressed={asked && c.call === 'good'} onClick={() => setCall(c.label, 'good')}>
                  ✓ Good
                </button>
                <button type="button" disabled={decided} className={`segbtn reprint ${asked && c.call === 'failed' ? 'on' : ''}`} aria-pressed={asked && c.call === 'failed'} onClick={() => setCall(c.label, 'failed')}>
                  ✕ Failed
                </button>
              </span>
            </div>
          )
        })}
      </div>

      {!decided && !asked && (row.state === 'stopped' || row.facts.cancelled?.length) ? (
        <div className="hint" style={{ marginTop: 4 }}>
          {row.state === 'stopped' ? 'The printer stopped it part way' : `Connect cancelled ${row.facts.cancelled!.join(', ')}`} — did anything still come off?
        </div>
      ) : null}

      {!decided && asked && failed.length > 0 && (
        <div className="fld" style={{ marginTop: 8 }}>
          <label>Why it failed — it goes back on the parts list to reprint</label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
            {REASONS.map((r) => (
              <button key={r} type="button" className={`chip ${d.reason === r ? 'on' : ''}`} onClick={() => onDecide({ reason: r })}>
                {r}
              </button>
            ))}
          </div>
          <SavedOnLeave label="Why it failed, in your words" value={d.reason ?? ''} placeholder="Or say it in your words" onSave={(v) => onDecide({ reason: v })} />
        </div>
      )}

      {!decided && byFamily && asked && failed.length < calls.length && (
        <FamilyPieces
          row={row}
          labels={calls.filter((c) => c.call === 'good').map((c) => c.label)}
          title={job!.title}
          homeId={home?.id ?? null}
          products={products}
          families={families}
          colors={colors}
          shopId={ctx.shop.id}
          busy={busy}
          onDecide={onDecide}
          onColorsChanged={onColorsChanged}
          onLine={onLine}
        />
      )}

      {!decided && inhouse && !byFamily && asked && failed.length < calls.length && (() => {
        // The same places the project's Made list sends pieces to.
        const place = placeOf(d)
        const value = !place ? '' : place.kind === 'kept' ? 'kept' : place.kind === 'assembly' ? `asm:${place.assemblyId}` : place.productId ? `shelf:${place.productId}` : 'shelf:new'
        const firstGood = calls.find((c) => c.call === 'good')?.label ?? ''
        const typed = place?.kind === 'shelf' && !place.productId ? (place.name ?? '') : ''
        const sameName = place?.kind === 'shelf' && !place.productId ? products.find((p) => p.name.trim().toLowerCase() === (typed.trim() || firstGood).trim().toLowerCase()) : undefined
        const openAsm = assemblies.filter((a) => a.status === 'open')
        return (
          <div className="fld" style={{ marginTop: 8 }}>
            <label>The good pieces go</label>
            <select
              value={value}
              disabled={busy}
              aria-label="Where the good pieces go"
              onChange={(e) => {
                const v = e.target.value
                if (!v) onDecide({ place: null, assemblyId: null })
                else if (v === 'kept') onDecide({ place: { kind: 'kept' }, assemblyId: null })
                else if (v === 'shelf:new') onDecide({ place: { kind: 'shelf', productId: null, name: '' }, assemblyId: null })
                else if (v.startsWith('shelf:')) onDecide({ place: { kind: 'shelf', productId: v.slice(6) }, assemblyId: null })
                else onDecide({ place: { kind: 'assembly', assemblyId: v.slice(4) }, assemblyId: null })
              }}
            >
              <option value="">Stay in Made — place them later</option>
              <optgroup label="The Shelf, to sell">
                <option value="shelf:new">A new product…</option>
                {products.map((p) => (
                  <option key={p.id} value={`shelf:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              {openAsm.length > 0 && (
                <optgroup label="Into an assembly">
                  {openAsm.map((a) => (
                    <option key={a.id} value={`asm:${a.id}`}>
                      {a.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="kept">Keep — not for sale</option>
            </select>
            {place?.kind === 'shelf' && !place.productId && (
              <>
                <SavedOnLeave
                  style={{ marginTop: 6 }}
                  label="New product name"
                  value={typed}
                  placeholder={firstGood ? `Product name — blank uses “${firstGood}”` : 'Product name'}
                  onSave={(v) => onDecide({ place: { kind: 'shelf', productId: null, name: v } })}
                />
                <div className="hint">
                  {sameName
                    ? `“${sameName.name}” is already on the Shelf — these join it as a new batch.`
                    : 'A new product on the Shelf, costed from this print. Set its price on the Shelf.'}
                </div>
              </>
            )}
            {place?.kind === 'shelf' && place.productId && <div className="hint">A new batch of it on the Shelf, costed from this print.</div>}
            {place?.kind === 'kept' && <div className="hint">Yours to keep — not for sale.</div>}
          </div>
        )
      })()}

      {!decided && stuck && (
        <div className="attn crit" role="alert" style={{ marginTop: 10 }}>
          <span>Could not approve — {stuck}</span>
        </div>
      )}

      <div className="btnrow" style={{ marginTop: 10, alignItems: 'center' }}>
        {!decided ? (
          <>
            <button type="button" className="btn sm primary" disabled={busy || !!missing} onClick={onApprove}>
              Approve
            </button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={onIgnore} title="A calibration, a test, someone else's print — not part of any project.">
              Not a project
            </button>
            {missing && <span className="hint" style={{ marginTop: 0 }}>{missing}</span>}
          </>
) : (
          job && (
            <Link to={`/project/${job.jobId}`} className="linkbtn" style={{ width: 'auto' }}>
              On {job.title} →
            </Link>
          )
        )}
      </div>
    </div>
  )
}

/** In-house work by family: which size and layout each good piece is, the
 *  color of all of them, and where they go. Guesses are offered beside each
 *  field, never filled in. */
function FamilyPieces({
  row,
  labels,
  title,
  homeId,
  products,
  families,
  colors,
  shopId,
  busy,
  onDecide,
  onColorsChanged,
  onLine,
}: {
  row: InboxRow
  labels: string[]
  title: string
  homeId: string | null
  products: ProductRow[]
  families: ProductFamily[]
  colors: ShopColor[]
  shopId: string
  busy: boolean
  onDecide: (patch: Partial<InboxDecision>) => void
  onColorsChanged: () => Promise<void>
  onLine: (label: string, familyId: string, line: { layout: string; scale: string; setOf: number | null }) => Promise<boolean>
}) {
  const d = row.decision
  const lines = d.lines ?? {}
  const [starting, setStarting] = useState<{ label: string; familyId: string; layout: string; scale: string; setOf: string } | null>(null)
  const set = (patch: Record<string, string>) => onDecide({ lines: { ...lines, ...patch } })
  // The family the print was filed under comes first.
  const ordered = [...families].sort((a, b) => Number(b.id === homeId) - Number(a.id === homeId))
  const guesses = Object.fromEntries(labels.filter((l) => !lines[l]).flatMap((l) => {
    const id = guessLine(l, title, products, families)
    return id ? [[l, id] as const] : []
  }))
  const open = (label: string) => {
    const n = newLineFrom(label, title, null, families)
    setStarting({ label, familyId: n.familyId ?? homeId ?? families[0]?.id ?? '', layout: n.layout, scale: n.scale, setOf: '' })
  }
  const options = (
    <>
      {ordered.map((f) => {
        const mine = products.filter((p) => p.family_id === f.id)
        return mine.length ? (
          <optgroup key={f.id} label={f.name}>
            {mine.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </optgroup>
        ) : null
      })}
      {products.some((p) => !p.family_id) && (
        <optgroup label="Not in a family">
          {products.filter((p) => !p.family_id).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </optgroup>
      )}
    </>
  )
  const place = placeOf(d)
  return (
    <>
      <div className="fld" style={{ marginTop: 8 }}>
        <label>Which size and layout</label>
        <div style={{ display: 'grid', gap: 6 }}>
          {labels.map((l) => (
            <div key={l}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {labels.length > 1 && <span style={{ flex: '1 1 160px', wordBreak: 'break-word' }}>{l}</span>}
                <select
                  aria-label={`Size and layout of ${l}`}
                  value={lines[l] ?? ''}
                  disabled={busy}
                  style={{ flex: '2 1 220px', width: 'auto' }}
                  onChange={(e) => (e.target.value === '__new' ? open(l) : set({ [l]: e.target.value }))}
                >
                  <option value="">— not said —</option>
                  {options}
                  <option value="__new">+ A new size or layout…</option>
                </select>
              </div>
              {!lines[l] && guesses[l] && (
                <div className="hint" style={{ marginTop: 2 }}>
                  Guma’s guess: {products.find((p) => p.id === guesses[l])!.name}.{' '}
                  <button type="button" className="linkbtn" style={{ display: 'inline', width: 'auto', marginTop: 0 }} disabled={busy} onClick={() => set({ [l]: guesses[l] })}>
                    use it
                  </button>
                </div>
              )}
              {starting?.label === l && (
                <form
                  className="cnew"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void onLine(l, starting.familyId, { layout: starting.layout, scale: starting.scale, setOf: Number(starting.setOf) || null }).then((ok) => ok && setStarting(null))
                  }}
                >
                  <select aria-label="Family" value={starting.familyId} style={{ width: 'auto' }} onChange={(e) => setStarting({ ...starting, familyId: e.target.value })}>
                    {ordered.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                    <option value="">Not in a family</option>
                  </select>
                  <LineFields value={starting} onChange={(v) => setStarting({ ...starting, ...v })} />
                  <button type="submit" className="btn sm primary" disabled={busy || !(starting.layout.trim() || starting.scale.trim())}>Add</button>
                  <button type="button" className="btn sm" onClick={() => setStarting(null)}>Cancel</button>
                </form>
              )}
            </div>
          ))}
          {labels.length > 1 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {Object.keys(guesses).length > 1 && (
                <button type="button" className="btn sm" disabled={busy} onClick={() => set(guesses)}>
                  Use the {Object.keys(guesses).length} guesses
                </button>
              )}
              <select aria-label="All of them are" value="" disabled={busy} style={{ width: 'auto' }} onChange={(e) => e.target.value && set(Object.fromEntries(labels.map((l) => [l, e.target.value])))}>
                <option value="">All of them are…</option>
                {options}
              </select>
            </div>
          )}
        </div>
      </div>
      <div className="fld" style={{ marginTop: 8 }}>
        <label>Color</label>
        <ColorPick shopId={shopId} colors={colors} value={d.colorId ?? null} onPick={(id) => onDecide({ colorId: id })} onChanged={onColorsChanged} label="Color of these pieces" />
      </div>
      <div className="fld" style={{ marginTop: 8 }}>
        <label>The good pieces go</label>
        <select
          aria-label="Where the good pieces go"
          value={place?.kind === 'shelf' || place?.kind === 'kept' ? place.kind : ''}
          disabled={busy}
          onChange={(e) => onDecide({ assemblyId: null, place: e.target.value === 'shelf' ? { kind: 'shelf', productId: null } : e.target.value === 'kept' ? { kind: 'kept' } : null })}
        >
          <option value="">Wait on In-house, place them later</option>
          <option value="shelf">On the Shelf, to sell</option>
          <option value="kept">Keep, not for sale</option>
        </select>
      </div>
    </>
  )
}

/** Which machine ran a print whose file names a printer the shop does not
 *  have -- sliced on the wrong profile, or a model name Guma cannot read.
 *  One tap answers it and approves; the plate remembers the machine. */
function MachinePicker({
  fileName,
  model,
  machines,
  onPick,
  onCancel,
}: {
  fileName: string
  model: string | null
  machines: { id: string; name: string; model: string }[]
  onPick: (printerId: string) => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal?.()
    return () => d?.close?.()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="machine-title"
      onCancel={(e) => {
        e.preventDefault()
        onCancel()
      }}
      style={{ width: 'min(520px, 95vw)' }}
    >
      <div className="dlg-head">
        <h3 id="machine-title">Which machine printed this?</h3>
      </div>
      <div className="dlg-body">
        <p style={{ marginTop: 0 }}>
          <b style={{ wordBreak: 'break-all' }}>{fileName}</b> was sliced for <b>{model ?? 'an unknown printer'}</b>, which is none of your machines. Pick the one it really ran on — the
          plate remembers it.
        </p>
        <div style={{ display: 'grid', gap: 8 }}>
          {machines.map((m) => (
            <button key={m.id} type="button" className="btn" style={{ justifyContent: 'space-between', display: 'flex' }} onClick={() => onPick(m.id)}>
              <span>{m.name}</span>
              <span className="pmeta">{m.model}</span>
            </button>
          ))}
          {machines.length === 0 && <div className="hint">You have no machines yet — add one in Equipment first.</div>}
        </div>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </dialog>
  )
}

/** A text box that saves when you leave it or press Enter, not on every
 *  key: each save is a database write, and a burst of them could land out
 *  of order (25 Nov). Follows the saved value when it changes elsewhere. */
function SavedOnLeave({
  value,
  onSave,
  label,
  placeholder,
  style,
}: {
  value: string
  onSave: (v: string) => void
  label: string
  placeholder?: string
  style?: React.CSSProperties
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => {
    if (text !== value) onSave(text)
  }
  return (
    <input
      style={style}
      aria-label={label}
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
      }}
    />
  )
}

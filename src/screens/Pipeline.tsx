/**
 * Pipeline board. Ported from design-package/design/Pipeline Board.dc.html —
 * same seven columns, same drag-and-drop, same card anatomy — wired to real
 * projects instead of the mockup's SEED array.
 *
 * THE SIGNAL STRIP, and why its three slots mean something different here.
 *
 * guma.css's own comment on .proj .flag is emphatic: the strip is three
 * FIXED slots, position is meaning, and a slot is never omitted because a
 * dark slot is data too. The design named those slots STEWARD · RISK ·
 * WINDOW. Guma has no steward assignment — jobs.steward_id exists as a
 * column but nothing writes it — so slot 1 would be dark on every card
 * forever, which is not "no signal", it is a fabricated uniform one.
 *
 * So the slots are kept, in the same order, in the same shapes, and
 * redefined to the three things this app genuinely knows:
 *
 *   slot 1  MONEY   (red)   unpaid deposit, unpaid balance, or no quote at
 *                           all. The design's reasoning for red on slot 1
 *                           was "unowned work is blocked work"; unsecured
 *                           work is the same sentence with a different
 *                           subject.
 *   slot 2  TIME    (warn)  overdue, or stalled with no update in a
 *                           fortnight.
 *   slot 3  PROMISE (info)  the delivery window is at risk, or the price
 *                           is under the shop's own minimum.
 *
 * Every one of those is computed by src/lib/gates.ts from a fact already
 * on the row. The card's left edge takes the worst lit slot's color via
 * data-sev, exactly as the design intended, so the board reads by pattern
 * at column scale without anybody reading a word.
 *
 * Progress % is still left out: jobs.progress_pct defaults to 0 and
 * nothing moves it, so a bar would read "stalled at 0%" on every card
 * forever. The gate counter took its place in the footer — that number is
 * real, and it is a better answer to "how far along is this" anyway.
 */
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  listJobs,
  updateJobPhase,
  updateJobPriority,
  type JobKind,
  type JobListRow,
  type JobPhase,
  type JobPriority,
  type ShopContext,
} from '../lib/data'
import PhaseMoveDialog from '../components/PhaseMoveDialog'
import { makeMoney } from '../lib/pricing'
import InHouse from '../components/InHouse'
import { flagsFor, gateStatus, phaseIndex, phaseLabel, worstTone, type Flag } from '../lib/gates'
import { filterBy } from '../lib/search'
import { useSeries, whereLabel } from '../lib/useSeries'
import { asSearchItem } from '../lib/searchItems'
import { LESSON_KEY, LOOP_COLUMNS, LOOP_STEPS, dropPhase, loopStepOf, type LoopStep } from '../lib/loop'

/** One hue per loop step, from the same palette as the columns. */
const STEP_HUE: Record<LoopStep, string> = {
  plan: 'var(--violet)',
  make: 'var(--ember)',
  review: 'var(--warn)',
  learn: 'var(--biolum)',
  deliver: 'var(--ok)',
}

const COLUMN_HUE: Record<JobPhase, string> = {
  intake: 'var(--gray)',
  design: 'var(--info)',
  approval: 'var(--violet)',
  scheduled: 'var(--teal)',
  building: 'var(--ember)',
  review: 'var(--warn)',
  delivered: 'var(--ok)',
}

const PRIORITY_ORDER: JobPriority[] = ['low', 'medium', 'high', 'urgent']
const nextPriority = (p: JobPriority): JobPriority =>
  PRIORITY_ORDER[(PRIORITY_ORDER.indexOf(p) + 1) % PRIORITY_ORDER.length]

/** The three fixed slots, in order. See the block comment above. */
const SLOTS = [
  { cls: 'f-steward', keys: ['deposit', 'balance', 'unquoted', 'unagreed'], name: 'Money' },
  { cls: 'f-risk', keys: ['overdue', 'stalled'], name: 'Time' },
  { cls: 'f-window', keys: ['window', 'under-minimum'], name: 'Promise' },
] as const

interface Decorated extends JobListRow {
  flags: Flag[]
  gateDone: number
  gateTotal: number
  /** Where this sits on the learning loop (client work only; loop.ts). */
  step: LoopStep
}

export default function Pipeline({ ctx, viewSwitch }: { ctx: ShopContext; viewSwitch?: React.ReactNode }) {
  const navigate = useNavigate()
  const [jobs, setJobs] = useState<JobListRow[] | null>(null)
  const seriesRows = useSeries(ctx.shop.id)
  const { money } = useMemo(() => makeMoney(ctx.shop.currency, ctx.shop.locale), [ctx.shop.currency, ctx.shop.locale])
  const [error, setError] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  /** The column a card is being dragged over, by its key. */
  const [overCol, setOverCol] = useState<string | null>(null)
  /** A drop that needs a word first: going back, or going on with things open. */
  const [asking, setAsking] = useState<{ job: JobListRow; to: JobPhase } | null>(null)
  /** A loop step picked in the header: only its cards are shown. */
  const [stepFilter, setStepFilter] = useState<LoopStep | null>(null)
  const [query, setQuery] = useState('')
  const [flaggedOnly, setFlaggedOnly] = useState(false)
  /** Archived work is off the board by default and one toggle away. The
   *  board answers "what needs attention"; a project delivered in March
   *  needs none, and a board nobody can read is a board nobody reads. */
  const [showArchived, setShowArchived] = useState(false)
  /**
   * Which half of the business this board is showing.
   *
   * Client work climbs seven stages; the shop's own work climbs three of
   * its own (see lib/gates.ts). Putting both on one board means either ten
   * columns or in-house cards sitting under headings like "Client
   * approval", and for a shop whose own work IS most of the work, the
   * second one is worse than the first.
   *
   * The switch only appears once there is in-house work to switch to. A
   * control for a thing the shop has never done is clutter with a promise
   * attached.
   */
  /**
   * In-house first.
   *
   * A shop's own work -- prototypes, test plates, the things it designs and
   * sells itself -- was behind the second tab and called "Mine", which says
   * whose it is rather than what it is. For a shop whose own work is most
   * of the work, the board opened on the half that was usually empty.
   *
   * It falls back to client work when the shop HAS no in-house projects, so
   * a purely commission shop does not open on an empty board. Decided once,
   * when the jobs first load, rather than on every change -- otherwise
   * finishing your last in-house project would yank the board out from
   * under you.
   */
  const [kind, setKind] = useState<JobKind>('inhouse')
  const [kindSettled, setKindSettled] = useState(false)

  useEffect(() => {
    let cancelled = false
    listJobs(ctx.shop.id)
      .then((rows) => {
        if (!cancelled) setJobs(rows)
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [ctx.shop.id])

  /** Flags and gate progress, computed once per row per render rather than
   *  inside the card, so the stat tiles and the columns agree by
   *  construction instead of by two copies of the same call. */
  // Drafts are deliberately absent. A board that fills up with prices
  // nobody has agreed to stops being a board -- see 0008_drafts.sql. They
  // are one click away in the list, and the count below says how many.
  const drafts = useMemo(() => (jobs ?? []).filter((j) => !j.facts.takenInAt).length, [jobs])

  const decorated: Decorated[] = useMemo(
    () =>
      (jobs ?? [])
        .filter((j) => j.facts.takenInAt)
        .filter((j) => showArchived || !j.facts.archivedAt)
        .map((j) => {
          const gate = gateStatus(j.phase, j.gateAnswers, j.facts)
          // Review splits into Review and Learn: with every other check
          // cleared, only the lesson is left.
          const reviewOpen =
            j.phase === 'review' ? gate.items.filter((i) => i.key !== LESSON_KEY && !i.checked).length : 0
          return {
            ...j,
            flags: flagsFor(j.facts),
            gateDone: gate.done,
            gateTotal: gate.total,
            step: loopStepOf(
              j.phase,
              reviewOpen,
              j.facts.kind,
              // In-house Working counts as Make once anything is printed or logged.
              j.facts.hasActuals || j.facts.copiesDone > 0,
            ),
          }
        }),
    [jobs, showArchived],
  )

  const stats = useMemo(() => {
    const client = decorated.filter((j) => j.facts.kind === 'client')
    const active = client.filter((j) => j.phase !== 'delivered')
    return {
      active: active.length,
      building: client.filter((j) => j.phase === 'building').length,
      flagged: active.filter((j) => j.flags.length > 0).length,
      overdue: active.filter((j) => j.flags.some((f) => f.key === 'overdue')).length,
      unpaid: client.filter((j) => j.facts.depositOwed > 0 || j.facts.balanceOwed > 0).length,
    }
  }, [decorated])

  /**
   * The board's own search, run through the shared matcher.
   *
   * It used to be three lowercase includes() over title, client and ref,
   * OR'd together. That is fine until somebody types two words -- "hafen
   * bracket" matched nothing, because no single field contains both -- or
   * types an accent one way when the client was entered the other, or
   * searches a stage by name. Running search.ts here means the board, the
   * list and the top bar agree about what exists, which is the whole point
   * of there being one matcher.
   */
  const filtered = useMemo(
    () =>
      filterBy(
        decorated.filter((j) => !(flaggedOnly && j.flags.length === 0)),
        query,
        asSearchItem.project,
      ),
    [decorated, query, flaggedOnly],
  )

  /**
   * The columns. Client work is read as the learning loop: four columns,
   * each holding several stages (loop.ts), so the board always fits and
   * Delivered is never off the right edge. Each card names its own stage.
   * In-house work is not a board: it goes by family (components/InHouse.tsx,
   * Chach, 23 Dec 2026).
   */
  const columns = useMemo(() => {
    const mine = filtered.filter((j) => j.facts.kind === 'client')
    const shown = stepFilter ? mine.filter((j) => j.step === stepFilter) : mine
    return LOOP_COLUMNS.map((col) => ({
      key: col.key as string,
      label: col.label,
      hue: STEP_HUE[col.key],
      jobs: shown.filter((j) => col.phases.includes(j.phase)),
      target: (j: JobListRow) => dropPhase(j.phase, col.key),
    }))
  }, [filtered, stepFilter])

  /** How many projects of the kind on show sit on each loop step, before the step filter. */
  const stepCounts = useMemo(() => {
    const counts: Record<LoopStep, number> = { plan: 0, make: 0, review: 0, learn: 0, deliver: 0 }
    for (const j of filtered) if (j.facts.kind === 'client') counts[j.step]++
    return counts
  }, [filtered])

  /** Titles and lessons by id, for "continues from" on a card. */
  const byId = useMemo(() => new Map((jobs ?? []).map((j) => [j.jobId, j])), [jobs])

  /** How many of the shop's own jobs exist at all -- decides whether the
   *  switch is worth showing. Counted before filtering, so searching for
   *  something that happens to be client work does not make the switch
   *  vanish mid-typing. */
  const mineCount = useMemo(
    () => decorated.filter((j) => j.facts.kind === 'inhouse').length,
    [decorated],
  )

  /** Settle the opening tab once, from the data, then leave it alone. */
  useEffect(() => {
    if (kindSettled || jobs === null) return
    if (mineCount === 0) setKind('client')
    setKindSettled(true)
  }, [jobs, mineCount, kindSettled])

  /** What the stage a card is in still needs, the optional things aside. */
  const stillOpen = (job: JobListRow) =>
    gateStatus(job.phase, job.gateAnswers, job.facts).items.filter((i) => !i.optional && (!i.checked || i.noteMissing))
  const goesBack = (job: JobListRow, to: JobPhase) => phaseIndex(to, job.facts.kind) < phaseIndex(job.phase, job.facts.kind)

  /** A drop on another column: back needs a reason, and on with things
   *  still open says what they are. Anything else just moves. */
  function drop(job: JobListRow, to: JobPhase) {
    setDragId(null)
    setOverCol(null)
    if (goesBack(job, to) || stillOpen(job).length > 0) setAsking({ job, to })
    else void move(job.jobId, to)
  }

  async function move(jobId: string, toPhase: JobPhase, note: string | null = null) {
    setDragId(null)
    setOverCol(null)
    const prior = jobs
    if (!prior) return
    const job = prior.find((j) => j.jobId === jobId)
    if (!job || job.phase === toPhase) return
    // Optimistic, same as the mockup's instant local setState — a real
    // write happens underneath, and reverts the board if it fails.
    //
    // Dragging does not enforce the gate: a board that refuses a drop just
    // looks broken. PhaseMoveDialog says what is open, and the person
    // decides. The card keeps showing what is outstanding either way.
    setJobs(prior.map((j) => (j.jobId === jobId ? { ...j, phase: toPhase } : j)))
    try {
      await updateJobPhase(ctx.shop.id, jobId, ctx.profile.id, toPhase, note)
      setJobs(await listJobs(ctx.shop.id))
    } catch (e) {
      setJobs(prior)
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function cyclePriority(job: JobListRow) {
    const prior = jobs
    if (!prior) return
    const next = nextPriority(job.priority)
    setJobs(prior.map((j) => (j.jobId === job.jobId ? { ...j, priority: next } : j)))
    try {
      await updateJobPriority(ctx.shop.id, job.jobId, next)
    } catch (e) {
      setJobs(prior)
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    // guma.css's own body:has(.board)/.wrap:has(.board) rules give this
    // page its whole flex/height chain automatically (see that comment
    // block in guma.css) — no manual layout needed here.
    <div className="wrap" style={{ paddingTop: 16, paddingBottom: 20 }}>
      <div className="section-head" style={{ flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px' }}>
          <h2>Projects</h2>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--txt-3)', marginTop: 3 }}>
            {!jobs ? 'Loading…' : kind === 'inhouse' ? 'What you made, by family · the Shelf is where it sells' : 'Drag a card between columns · click a name to open it'}
          </div>
        </div>
        {viewSwitch}
        <Link to="/intake" className="btn primary" style={{ textDecoration: 'none' }}>
          New project
        </Link>
      </div>

      {asking && (
        <PhaseMoveDialog
          move={{
            title: asking.job.title,
            from: phaseLabel(asking.job.phase, asking.job.facts.kind),
            to: phaseLabel(asking.to, asking.job.facts.kind),
            back: goesBack(asking.job, asking.to),
            missing: goesBack(asking.job, asking.to)
              ? []
              : stillOpen(asking.job).map((i) => ({ label: i.label, fix: i.noteMissing ? 'Ticked, but it needs a note.' : i.fix })),
          }}
          onMove={(note) => {
            const { job, to } = asking
            setAsking(null)
            void move(job.jobId, to, note)
          }}
          onOpen={() => navigate(`/project/${asking.job.jobId}`)}
          onCancel={() => setAsking(null)}
        />
      )}

      {error && (
        <div className="alert" style={{ marginBottom: 8 }}>
          <span>{error}</span>
        </div>
      )}

      {kind === 'client' && <div className="kpis" style={{ margin: '0 0 12px' }}>
        <Kpi label="Active" value={stats.active} />
        <Kpi label="In build" value={stats.building} />
        <Kpi
          label="Flagged"
          value={stats.flagged}
          tone={stats.flagged > 0 ? 'warn' : 'good'}
          onClick={() => setFlaggedOnly((v) => !v)}
          pressed={flaggedOnly}
        />
        <Kpi label="Overdue" value={stats.overdue} tone={stats.overdue > 0 ? 'alert' : 'good'} />
        <Kpi label="With money owed" value={stats.unpaid} tone={stats.unpaid > 0 ? 'alert' : 'good'} />
      </div>}

      <div className="filters" style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
        {mineCount > 0 && (
          <div className="seg" role="group" aria-label="Whose work to show">
            <button
              type="button"
              aria-pressed={kind === 'inhouse'}
              onClick={() => setKind('inhouse')}
            >
              In-house
            </button>
            <button
              type="button"
              aria-pressed={kind === 'client'}
              onClick={() => setKind('client')}
            >
              For clients
            </button>
          </div>
        )}
        {kind === 'client' && (jobs ?? []).some((j) => j.facts.archivedAt) && (
          <button
            type="button"
            className={`btn sm ${showArchived ? 'primary' : ''}`.trim()}
            aria-pressed={showArchived}
            onClick={() => setShowArchived((v) => !v)}
            title="Archived projects are still counted everywhere — they are just off the board."
          >
            {showArchived ? 'Hide archived' : 'Show archived'}
          </button>
        )}
        <input
          value={query}
          type="search"
          aria-label={kind === 'inhouse' ? 'Find a family, size or build' : 'Find a project by name, client, reference or stage'}
          placeholder={kind === 'inhouse' ? 'Find a family, size or build' : 'Find a project by name, client, reference or stage'}
          style={{ maxWidth: 300 }}
          onChange={(e) => setQuery(e.target.value)}
        />
        {(query || flaggedOnly) && (
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              setQuery('')
              setFlaggedOnly(false)
            }}
          >
            Clear
          </button>
        )}
        {kind === 'client' && (
          <span className="hint" style={{ marginTop: 0 }}>
            {filtered.filter((j) => j.facts.kind === 'client').length} of {decorated.filter((j) => j.facts.kind === 'client').length} shown
            {flaggedOnly ? ' · flagged only' : ''}
          </span>
        )}
        {drafts > 0 && (
          <Link
            to="/projects?view=list&show=drafts"
            className="chip"
            style={{ textDecoration: 'none', marginLeft: 'auto' }}
            title="Saved prices for projects that have not been started. They are not on the board on purpose."
          >
            {drafts} draft{drafts === 1 ? '' : 's'} →
          </Link>
        )}
      </div>

      {jobs !== null && jobs.length === 0 ? (
        <StartHere shop={ctx.shop} />
      ) : (
      <>
      {jobs !== null && jobs.length > 0 && kind === 'inhouse' && <InHouse ctx={ctx} money={money} query={query} />}
      {jobs !== null && jobs.length > 0 && kind === 'client' && (
        <LoopStrip
          counts={stepCounts}
          picked={stepFilter}
          onPick={(s) => setStepFilter((cur) => (cur === s ? null : s))}
        />
      )}
      {kind === 'client' && <div className="board">
        {columns.map((col) => (
          <section
            key={col.key}
            className={overCol === col.key ? 'col drag-over' : 'col'}
            onDragOver={(e) => {
              e.preventDefault()
              if (overCol !== col.key) setOverCol(col.key)
            }}
            onDragLeave={(e) => {
              const related = e.relatedTarget instanceof Node ? e.relatedTarget : null
              if (!(related && e.currentTarget.contains(related)) && overCol === col.key) {
                setOverCol(null)
              }
            }}
            onDrop={(e) => {
              e.preventDefault()
              const job = dragId ? byId.get(dragId) : undefined
              const to = job ? col.target(job) : null
              if (job && to) drop(job, to)
              else {
                setDragId(null)
                setOverCol(null)
              }
            }}
          >
            <h3>
              <i className="dot" style={{ background: col.hue }} />
              {col.label}
              <span className="count">{col.jobs.length}</span>
            </h3>
            <div className="stack">
              {col.jobs.map((job) => (
                <Card
                  key={job.jobId}
                  job={job}
                  where={whereLabel(jobs ?? [], seriesRows, job.jobId)}
                  stage={phaseLabel(job.phase, 'client')}
                  extra={<LoopNote job={job} parent={job.facts.relatedTo ? byId.get(job.facts.relatedTo) ?? null : null} />}
                  dragging={dragId === job.jobId}
                  onOpen={() => navigate(`/project/${job.jobId}`)}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', job.jobId)
                    setDragId(job.jobId)
                  }}
                  onDragEnd={() => {
                    setDragId(null)
                    setOverCol(null)
                  }}
                  onCyclePriority={() => void cyclePriority(job)}
                />
              ))}
              {col.jobs.length === 0 && (
                <div className="empty">{stepFilter ? 'Nothing on this step' : 'Drop a project here'}</div>
              )}
            </div>
          </section>
        ))}
      </div>}
      </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */

function Card({
  job,
  dragging,
  onOpen,
  onDragStart,
  onDragEnd,
  onCyclePriority,
  where,
  stage = null,
  extra = null,
}: {
  job: Decorated
  /** The card's own stage, when its column holds several. */
  stage?: string | null
  /** Under the card: the loop's note (continues from, next plan). */
  extra?: React.ReactNode
  /** "BathyTopo › Hawaiian Islands" when this card lives in a program. */
  where: string | null
  dragging: boolean
  onOpen: () => void
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
  onCyclePriority: () => void
}) {
  const sev = worstTone(job.flags)
  const gateShort = job.gateTotal > 0 ? `${job.gateDone} of ${job.gateTotal} done` : 'delivered'

  return (
    <article
      className={dragging ? 'proj dragging' : 'proj'}
      data-sev={sev ?? undefined}
      draggable
      tabIndex={0}
      aria-label={`${job.title}, ${job.clientName}, ${job.priority} priority, ${gateShort}${
        job.flags.length ? `, ${job.flags.length} flags` : ''
      }`}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
    >
      <i className="grip" />
      <button
        type="button"
        className="pname"
        style={{
          background: 'none',
          border: 'none',
          padding: 0,
          font: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          color: 'inherit',
          width: '100%',
        }}
        onClick={onOpen}
        title="Open this project"
      >
        {job.title}
      </button>
      <div className="pmeta">
        {/* In a program, WHERE it lives says more than who it is for:
            every in-house card reads "In-house", and a board of islands
            named only "Oʻahu" and "Maui" loses which program they belong to. */}
        {where ?? job.clientName} · {job.ref}
      </div>
      {stage && (
        <div className="pstage" style={{ ['--hue' as string]: COLUMN_HUE[job.phase] }}>
          {stage}
        </div>
      )}

      {/* Three fixed slots, always all three, lit or dark. See the block
          comment at the top of this file for what each one means. */}
      <div className="flag" title={job.flags.map((f) => `${f.label} — ${f.cause}`).join('\n') || 'No flags'}>
        {SLOTS.map((slot) => {
          const hit = job.flags.filter((f) => (slot.keys as readonly string[]).includes(f.key))
          return (
            <span
              key={slot.cls}
              className={`flagchip ${slot.cls} ${hit.length ? 'on' : ''}`.trim()}
              aria-label={hit.length ? `${slot.name}: ${hit.map((f) => f.label).join(', ')}` : `${slot.name}: clear`}
            />
          )
        })}
      </div>

      <div className="pfoot">
        <span className="pct" title="Gate items cleared for this stage">
          {gateShort}
        </span>
        {job.facts.neededBy && (
          <span className="pct" title="Needed by">
            · {job.facts.neededBy.slice(5)}
          </span>
        )}
        <button
          type="button"
          className={`badge p-${job.priority}`}
          style={{
            marginLeft: 'auto',
            border: 'none',
            appearance: 'none',
            font: 'inherit',
            cursor: 'pointer',
          }}
          title="Click to change priority"
          onClick={onCyclePriority}
        >
          {job.priority}
        </button>
      </div>
      {extra}
    </article>
  )
}

/**
 * The learning loop, across the top of the client board (CG, 12 Dec 2026):
 * plan with the client, make it, review it, learn from it, deliver it, and
 * from there plan the next one. Each step counts its projects; picking one
 * shows only those, picking it again shows everything.
 */
function LoopStrip({
  counts,
  picked,
  onPick,
}: {
  counts: Record<LoopStep, number>
  picked: LoopStep | null
  onPick: (step: LoopStep) => void
}) {
  return (
    <nav className="loop" aria-label="The learning loop: pick a step to show only its projects">
      <div className="loop-steps">
        {LOOP_STEPS.map((s, i) => (
          <Fragment key={s.key}>
            <button
              type="button"
              className="loop-step"
              aria-pressed={picked === s.key}
              style={{ ['--hue' as string]: STEP_HUE[s.key] }}
              onClick={() => onPick(s.key)}
              title={picked === s.key ? 'Show every step again' : `Show only ${s.label}`}
            >
              <span className="n">{counts[s.key]}</span>
              <span className="t">
                <b>{s.label}</b>
                <small>{s.sub}</small>
              </span>
            </button>
            {i < LOOP_STEPS.length - 1 && (
              <span className="loop-arrow" aria-hidden="true">
                →
              </span>
            )}
          </Fragment>
        ))}
      </div>
      <div className="loop-return">
        <span>
          ↺ Each delivery can start the next plan with the same client, carrying what you learned
        </span>
      </div>
    </nav>
  )
}

/** The loop's line on a client card: where it came from, or where it goes next. */
function LoopNote({ job, parent }: { job: Decorated; parent: JobListRow | null }) {
  if (job.phase === 'delivered') {
    return (
      <Link
        to={`/intake?next=${encodeURIComponent(job.jobId)}`}
        className="ploop"
        draggable={false}
        title={
          job.lessons
            ? `Carries what you learned: ${job.lessons}`
            : job.facts.kind === 'inhouse'
              ? 'Opens a new piece in the same series, linked to this one'
              : 'Opens a new quote for this client, linked to this project'
        }
      >
        {job.facts.kind === 'inhouse' ? '↺ Start the next piece' : '↺ Start the next plan'}
      </Link>
    )
  }
  if (job.step === 'learn' && !job.lessons) {
    return (
      <div className={job.facts.kind === 'inhouse' ? 'ploop' : 'ploop warn'}>
        Learn: write what this {job.facts.kind === 'inhouse' ? 'piece' : 'build'} taught
      </div>
    )
  }
  if (parent && job.phase !== 'review') {
    return (
      <div className="ploop" title={parent.lessons ? `Learned last time: ${parent.lessons}` : undefined}>
        ↺ Continues from {parent.title}
        {parent.lessons ? ' · lesson carried' : ''}
      </div>
    )
  }
  return null
}

function Kpi({
  label,
  value,
  tone,
  onClick,
  pressed,
}: {
  label: string
  value: number
  tone?: 'good' | 'warn' | 'alert'
  onClick?: () => void
  pressed?: boolean
}) {
  const className = `kpi${tone ? ` ${tone}` : ''}${onClick ? ' click' : ''}`
  const body = (
    <>
      <div className="lbl">{label}</div>
      <div style={{ fontFamily: 'var(--mono)', fontSize: 20 }}>{value}</div>
    </>
  )
  if (!onClick) return <div className={className}>{body}</div>
  return (
    <button
      type="button"
      className={className}
      aria-pressed={pressed}
      style={{
        textAlign: 'left',
        font: 'inherit',
        cursor: 'pointer',
        outline: pressed ? '1px solid var(--ember)' : undefined,
      }}
      onClick={onClick}
    >
      {body}
    </button>
  )
}

/**
 * The board, before there is anything on it.
 *
 * An empty board used to be seven empty columns each saying "Drop a project
 * here", which tells a new owner nothing about what Guma is for or what to
 * do first. This is the only screen in the app that gets to teach, because
 * it is the only one a new shop is guaranteed to see — and it disappears
 * for good the moment there is one project, which is the right lifespan for
 * an instruction.
 *
 * The three steps are the real order of the work, not a feature tour: price
 * something, tell Guma what it actually costs you, then log what it really
 * took. The middle one is here because a shop that skips it gets a margin
 * figure that is flattering and wrong, and will not find that out for a
 * year.
 */
function StartHere({ shop }: { shop: ShopContext['shop'] }) {
  const costsKnown =
    shop.electricity_rate_kwh != null && shop.overhead_monthly != null && shop.failure_pct != null

  const steps: { n: number; title: string; body: string; to?: string; cta?: string; done?: boolean }[] = [
    {
      n: 1,
      title: 'Price a job',
      body:
        'Enter something you are quoting right now, or something you quoted last month and want to check. ' +
        'The price builds line by line as you type — design time, material, machine hours, finishing — and ' +
        'nothing is saved until you say so.',
      to: '/intake',
      cta: 'New project',
    },
    {
      n: 2,
      title: 'Tell Guma what it costs you to run',
      body: costsKnown
        ? 'Done — your electricity rate, your overhead and your failure allowance are all on file, so the cost figure on every quote is the real one.'
        : 'Your electricity rate, your monthly overhead and what you lose to failed plates. Until these are in, ' +
          'Guma counts them as nothing and every margin it shows you is better than the truth.',
      to: '/settings',
      cta: costsKnown ? 'Review them' : 'Fill these in',
      done: costsKnown,
    },
    {
      n: 3,
      title: 'Take it in and work it',
      body:
        'A saved price is a draft and stays off this board. Take it in when the client says yes, and it appears ' +
        'here at Intake with a short checklist for each stage. Log what the job actually took as you go, and the ' +
        'project page will show you quoted against actual, line by line.',
    },
  ]

  return (
    <div className="pane" style={{ maxWidth: 720, marginTop: 4 }}>
      <h3>Nothing here yet</h3>
      <p style={{ fontSize: 14, color: 'var(--txt-2)', maxWidth: '64ch', margin: '0 0 4px' }}>
        This board is where your projects live once they are real. Three things to do first — the
        whole thing takes about ten minutes.
      </p>

      <ol style={{ listStyle: 'none', padding: 0, margin: '16px 0 0' }}>
        {steps.map((s) => (
          <li
            key={s.n}
            style={{
              display: 'grid',
              gridTemplateColumns: '30px minmax(0,1fr)',
              gap: 14,
              alignItems: 'start',
              padding: '14px 0',
              borderTop: '1px solid var(--line)',
            }}
          >
            <span
              aria-hidden
              style={{
                width: 26,
                height: 26,
                borderRadius: '50%',
                display: 'grid',
                placeItems: 'center',
                fontFamily: 'var(--mono)',
                fontSize: 12,
                background: s.done ? 'var(--ok)' : 'var(--panel-2)',
                color: s.done ? 'var(--panel)' : 'var(--txt-2)',
                border: '1px solid var(--line)',
              }}
            >
              {s.done ? '✓' : s.n}
            </span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{s.title}</div>
              <div
                style={{
                  fontSize: 13,
                  color: 'var(--txt-2)',
                  lineHeight: 1.55,
                  marginTop: 3,
                  maxWidth: '62ch',
                }}
              >
                {s.body}
              </div>
              {s.to && (
                <Link
                  to={s.to}
                  className={s.n === 1 ? 'btn primary sm' : 'btn sm'}
                  style={{ textDecoration: 'none', display: 'inline-flex', marginTop: 9 }}
                >
                  {s.cta}
                </Link>
              )}
            </div>
          </li>
        ))}
      </ol>

      <div className="hint" style={{ marginTop: 14 }}>
        Guma does not drive your printers and never will — that is OctoPrint's and Klipper's job. It
        is the part that decides whether the shop survives: what a job costs you, what you charge,
        and what is left.
      </div>
    </div>
  )
}

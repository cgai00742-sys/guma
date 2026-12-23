/**
 * Where the pieces already made go (Chach, 23 Dec 2026). One card per
 * in-house project: every different piece it made, the size and layout Guma
 * thinks it is, and its color. Guesses are offered beside the field, never
 * filled in, and nothing is written until the card is saved. A saved project
 * keeps its prints, dates and costs, and can still be opened.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import * as data from '../lib/data'
import type { MakingItem, ProductFamily, ProductRow, SeriesRow, ShopColor } from '../lib/data.types'
import { guessLine, newLineFrom, sortProject, type MakingView, type PieceGroup, type SortChoice } from '../lib/making'
import { LineFields } from './InHouse'
import { ColorChip } from './ColorPick'

/** What is said about one piece so far. */
interface Answer {
  /** A line's id, 'new', or '' for not said. */
  to: string
  familyId: string
  familyName: string
  layout: string
  scale: string
  setOf: string
  colorId: string
}
const BLANK: Answer = { to: '', familyId: '', familyName: '', layout: '', scale: '', setOf: '', colorId: '' }
const NONE = 'none'

export function SortPieces({
  shopId,
  rows,
  all,
  products,
  families,
  colors,
  series,
  busy,
  act,
  onClose,
}: {
  shopId: string
  rows: MakingView['toSort']
  /** Every in-house piece, for what a project already has in a family. */
  all: MakingItem[]
  products: ProductRow[]
  families: ProductFamily[]
  colors: ShopColor[]
  series: SeriesRow[]
  busy: boolean
  act: (change: () => Promise<string | void>) => Promise<boolean>
  onClose: () => void
}) {
  return (
    <section className="pane" aria-label="Sort your pieces" style={{ marginBottom: 12 }}>
      <div className="section-head" style={{ marginBottom: 8 }}>
        <div>
          <h3 style={{ margin: 0 }}>Where each piece goes</h3>
          <div className="hint" style={{ marginTop: 3 }}>
            Save one project at a time. Its prints, dates and costs stay as they are.
          </div>
        </div>
        <button type="button" className="btn sm" style={{ marginLeft: 'auto' }} onClick={onClose}>
          Close
        </button>
      </div>
      {rows.length === 0 && <div className="hint">All sorted.</div>}
      {rows.map((r) => (
        <SortCard
          key={r.job.jobId}
          shopId={shopId}
          row={r}
          placed={all.filter((i) => i.jobId === r.job.jobId && i.productId)}
          products={products}
          families={families.filter((f) => !f.archived)}
          colors={colors.filter((c) => !c.archived)}
          series={series}
          busy={busy}
          act={act}
        />
      ))}
    </section>
  )
}

function SortCard({
  shopId,
  row,
  placed,
  products,
  families,
  colors,
  series,
  busy,
  act,
}: {
  shopId: string
  row: MakingView['toSort'][number]
  placed: MakingItem[]
  products: ProductRow[]
  families: ProductFamily[]
  colors: ShopColor[]
  series: SeriesRow[]
  busy: boolean
  act: (change: () => Promise<string | void>) => Promise<boolean>
}) {
  const { job, pieces, decided } = row
  const seriesId = job.facts.seriesId ?? null
  const seriesName = series.find((s) => s.id === seriesId)?.name ?? null
  const [answers, setAnswers] = useState<Record<string, Answer>>({})
  const of = (g: PieceGroup) => answers[g.label] ?? BLANK
  const set = (g: PieceGroup, patch: Partial<Answer>) => setAnswers((a) => ({ ...a, [g.label]: { ...(a[g.label] ?? BLANK), ...patch } }))

  /** Guma's guess: a line that exists, else a new one named from the piece. */
  const guess = (g: PieceGroup): { answer: Partial<Answer>; says: string } => {
    const id = guessLine(g.label, job.title, products, families)
    if (id) return { answer: { to: id }, says: products.find((p) => p.id === id)!.name }
    const n = newLineFrom(g.label, job.title, seriesName, families)
    return {
      answer: { to: 'new', familyId: n.familyId ?? '', familyName: n.familyName, layout: n.layout, scale: n.scale },
      says: `a new line, ${[n.familyName, n.layout, n.scale].filter(Boolean).join(' · ')}`,
    }
  }
  // A piece that never came off good can be left: its cost counts either way,
  // and a shelf line should not be made for something never printed.
  const unsaid = pieces.filter((g) => !of(g).to && g.good > 0)
  const missing = pieces.filter((g) => {
    const a = of(g)
    if (!a.to) return g.good > 0
    if (a.to !== 'new') return false
    return (a.familyId === '' && !a.familyName.trim()) || !(a.layout.trim() || a.scale.trim())
  })
  const allColor = pieces.length > 1

  const save = () =>
    act(async () => {
      const choices: SortChoice[] = pieces
        .filter((g) => of(g).to)
        .map((g) => {
          const a = of(g)
          return {
            items: g.items,
            colorId: a.colorId || null,
            ...(a.to === 'new'
              ? {
                  newLine: {
                    familyId: a.familyId && a.familyId !== NONE ? a.familyId : null,
                    familyName: a.familyId === NONE ? '' : a.familyId ? families.find((f) => f.id === a.familyId)!.name : a.familyName,
                    layout: a.layout,
                    scale: a.scale,
                    setOf: Number(a.setOf) || null,
                  },
                }
              : { productId: a.to }),
          }
        })
      const already = placed.map((i) => products.find((p) => p.id === i.productId)?.family_id ?? null)
      await sortProject(shopId, data, job, choices, already, products, seriesId)
      return `${job.title} sorted.`
    })

  return (
    <div className="pane" data-testid={`sort-${job.jobId}`} style={{ background: 'var(--bg)', marginBottom: 10 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <b>{job.title}</b>
        <Link to={`/project/${job.jobId}`} className="hint" style={{ marginTop: 0 }}>open it</Link>
        {placed.length > 0 && (
          <span className="hint" style={{ marginTop: 0 }}>
            {placed.length} piece{placed.length === 1 ? ' already has' : 's already have'} a size
          </span>
        )}
      </div>

      {pieces.length === 0 && (
        <div className="hint">{placed.length ? 'Every piece it made already has its size on the Shelf.' : 'It has made no pieces yet.'}</div>
      )}
      {pieces.map((g) => {
        const a = of(g)
        const says = a.to ? null : guess(g)
        return (
          <div key={g.label} className="sortrow">
            <div>
              <div style={{ wordBreak: 'break-word' }}>{g.label}</div>
              <div className="rowsub">
                {[g.good ? `${g.good} good` : '', g.failed ? `${g.failed} failed` : ''].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div style={{ display: 'grid', gap: 6 }}>
              <select
                aria-label={`Where ${g.label} goes`}
                value={a.to}
                disabled={busy}
                onChange={(e) => {
                  if (e.target.value === 'new') {
                    const n = newLineFrom(g.label, job.title, seriesName, families)
                    set(g, { to: 'new', familyId: n.familyId ?? '', familyName: n.familyName, layout: n.layout, scale: n.scale })
                  } else set(g, { to: e.target.value })
                }}
              >
                <option value="">{g.good > 0 ? '— not said —' : '— leave it, it never came off good —'}</option>
                {families.map((f) => {
                  const mine = products.filter((p) => !p.archived && p.family_id === f.id)
                  return mine.length ? (
                    <optgroup key={f.id} label={f.name}>
                      {mine.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </optgroup>
                  ) : null
                })}
                <optgroup label="Not in a family">
                  {products.filter((p) => !p.archived && !p.family_id).map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </optgroup>
                <option value="new">+ A new size or layout…</option>
              </select>
              {says && (
                <div className="hint" style={{ marginTop: 0 }}>
                  Guma’s guess: {says.says}.{' '}
                  <button type="button" className="linkbtn" style={{ display: 'inline', width: 'auto', marginTop: 0 }} disabled={busy} onClick={() => set(g, says.answer)}>
                    use it
                  </button>
                </div>
              )}
              {a.to === 'new' && (
                <div className="cnew" style={{ marginTop: 0 }}>
                  <select aria-label={`Family of ${g.label}`} value={a.familyId} style={{ width: 'auto' }} onChange={(e) => set(g, { familyId: e.target.value })}>
                    {families.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                    <option value="">+ New family</option>
                    <option value={NONE}>Not in a family</option>
                  </select>
                  {a.familyId === '' && (
                    <input aria-label={`New family for ${g.label}`} placeholder="Family name" value={a.familyName} style={{ width: 150 }} onChange={(e) => set(g, { familyName: e.target.value })} />
                  )}
                  <LineFields value={a} onChange={(v) => set(g, v)} />
                </div>
              )}
              {a.to && g.good > 0 && (
                <div className="cchips" role="group" aria-label={`Color of ${g.label}`}>
                  {colors.map((c) => (
                    <ColorChip key={c.id} color={c} pressed={a.colorId === c.id} onClick={() => set(g, { colorId: a.colorId === c.id ? '' : c.id })} />
                  ))}
                  {!a.colorId && <span className="rowsub">color, if you know it</span>}
                </div>
              )}
            </div>
          </div>
        )
      })}

      <div className="btnrow" style={{ marginTop: 10, alignItems: 'center' }}>
        <button type="button" className="btn sm primary" disabled={busy || missing.length > 0} onClick={() => void save()}>
          {pieces.length ? 'Save these' : 'Show it by family'}
        </button>
        {unsaid.length > 1 && (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => setAnswers((cur) => ({ ...cur, ...Object.fromEntries(unsaid.map((g) => [g.label, { ...BLANK, ...guess(g).answer }])) }))}
          >
            Use the {unsaid.length} guesses
          </button>
        )}
        {allColor && colors.length > 0 && (
          <select
            aria-label={`One color for all of ${job.title}`}
            value=""
            style={{ width: 'auto' }}
            disabled={busy}
            onChange={(e) => setAnswers((cur) => ({ ...cur, ...Object.fromEntries(pieces.map((g) => [g.label, { ...(cur[g.label] ?? BLANK), colorId: e.target.value }])) }))}
          >
            <option value="">All one color…</option>
            {colors.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        )}
        {!decided && (
          <button
            type="button"
            className="btn sm ghost"
            disabled={busy}
            title="Something you make once. It keeps its stages and checklist."
            onClick={() => void act(async () => { await data.setJobByFamily(shopId, job.jobId, false); return `${job.title} stays a one-off build.` })}
          >
            It’s a one-off build
          </button>
        )}
        {missing.length > 0 && <span className="hint" style={{ marginTop: 0 }}>{missing.length} still to say</span>}
      </div>
    </div>
  )
}

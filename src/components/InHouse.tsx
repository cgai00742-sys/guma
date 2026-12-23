/**
 * In-house, by family (Chach, 23 Dec 2026: "the shelf makes more sense and
 * the projects section is still confusing. Perhaps the projects section
 * needs to be organized like the shelf").
 *
 * Series › family › one line per size and layout › colors, in the Shelf's own
 * rows. The Shelf answers what is for sale; this answers what was made and
 * still needs a place. A repeat print raises the count on its line, a new
 * color is a chip, a new size or layout is a line. One-off builds are listed
 * under it and keep their stages.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import * as data from '../lib/data'
import type { JobListRow, MakingData, MakingItem, ProductFamily, ProductRow, SeriesRow, ShopColor, ShopContext } from '../lib/data.types'
import { addLine, buildMaking, familyHome, placeLine, wholeSets, type MakingFamily, type MakingLine } from '../lib/making'
import { phaseLabel } from '../lib/gates'
import { toISODate } from '../lib/dates'
import { filterBy } from '../lib/search'
import ColorPick, { ColorChip } from './ColorPick'
import { Flash, useFlash } from './Saving'
import { SortPieces } from './SortPieces'

interface Loaded {
  data: MakingData
  products: ProductRow[]
  families: ProductFamily[]
  colors: ShopColor[]
  jobs: JobListRow[]
  series: SeriesRow[]
}

const LINK = { width: 'auto', marginTop: 0 } as const

export default function InHouse({ ctx, money, query = '' }: { ctx: ShopContext; money: (n: number) => string; query?: string }) {
  const shopId = ctx.shop.id
  const navigate = useNavigate()
  const [at, setAt] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [openFams, setOpenFams] = useState<Set<string>>(new Set())
  const [openLine, setOpenLine] = useState<string | null>(null)
  const [sorting, setSorting] = useState(false)
  const [adding, setAdding] = useState(false)
  const [flash, say] = useFlash()

  const load = useCallback(async () => {
    const [making, products, families, colors, jobs, series] = await Promise.all([
      data.listMaking(shopId),
      data.listShelf(shopId, true),
      data.listFamilies(shopId),
      data.listColors(shopId),
      data.listJobs(shopId),
      data.listSeries(shopId),
    ])
    setAt({ data: making, products, families, colors, jobs, series })
  }, [shopId])
  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [load])

  const view = useMemo(() => (at ? buildMaking(at) : null), [at])

  /** One change, then everything read again. True when it worked. */
  const act = useCallback(
    async (change: () => Promise<string | void>): Promise<boolean> => {
      setBusy(true)
      setError(null)
      try {
        const said = await change()
        if (said) say(said)
        return true
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        return false
      } finally {
        await load().catch(() => {})
        setBusy(false)
      }
    },
    [load, say],
  )

  if (!at || !view)
    return error ? (
      <div className="alert"><span>{error}</span></div>
    ) : (
      <div className="hint">Loading…</div>
    )

  const wanted = <T,>(rows: T[], text: (r: T) => string): T[] => filterBy(rows, query, (r) => ({ kind: 'project', id: '', to: '', title: text(r) }))
  const matches = (f: MakingFamily, seriesName: string | null) =>
    !query.trim() || wanted([f], () => [f.family?.name ?? 'Not in a family', seriesName, ...f.lines.map((l) => l.product.name)].join(' ')).length > 0
  const colorById = new Map(at.colors.map((c) => [c.id, c]))
  const reloadColors = async () => {
    const colors = await data.listColors(shopId)
    setAt((a) => (a ? { ...a, colors } : a))
  }
  const toggle = (id: string) =>
    setOpenFams((cur) => {
      const next = new Set(cur)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const lineRows = (l: MakingLine, inFamily: boolean) => {
    const open = openLine === l.product.id
    return (
      <Fragment key={l.product.id}>
        <tr className={`row click shelfrow ${inFamily ? 'inrow' : ''}`} onClick={() => setOpenLine(open ? null : l.product.id)}>
          <td>
            <button type="button" className="linkbtn rowname" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpenLine(open ? null : l.product.id) }}>
              {l.name}
            </button>
            {l.product.scale && !l.product.name.includes(l.product.scale) && <span className="rowscale">{l.product.scale}</span>}
            {l.setOf > 1 && <span className="rowscale">set of {l.setOf}</span>}
            {l.colors.length > 0 && (
              <span className="cchips" style={{ display: 'flex', marginTop: 3 }}>
                {l.colors.map((c) => (
                  <ColorChip
                    key={c.colorId ?? 'none'}
                    color={c.colorId ? (colorById.get(c.colorId) ?? null) : null}
                    count={c.made}
                    title={`${c.made} made`}
                    onClick={() => setOpenLine(open ? null : l.product.id)}
                  />
                ))}
              </span>
            )}
          </td>
          <td className="r">{l.made}</td>
          <td className="r">{l.left}</td>
          <td>
            <LineStatus line={l} />
          </td>
        </tr>
        {open && (
          <tr>
            <td colSpan={4} style={{ background: 'var(--panel-2)' }}>
              <LineDetail
                line={l}
                shopId={shopId}
                colors={at.colors}
                money={money}
                busy={busy}
                onColorsChanged={reloadColors}
                onColor={(items, colorId) => void act(() => data.fileItems(shopId, items.map((i) => i.id), { colorId }))}
                onPlace={(items, to) =>
                  void act(async () => {
                    const res = await placeLine(shopId, data, l.product, items, to.kind === 'shelf' ? { kind: 'shelf', colorId: to.colorId, madeOn: toISODate(new Date()) } : { kind: 'kept', colorId: to.colorId })
                    const what = `${res.units} ${l.setOf > 1 ? (res.units === 1 ? 'set' : 'sets') : res.units === 1 ? 'piece' : 'pieces'}`
                    return to.kind === 'shelf' ? `${what} put on the Shelf.` : `${what} kept, not for sale.`
                  })
                }
                onUnkeep={(items) =>
                  void act(async () => {
                    for (const i of items) await data.placeItems(shopId, i.jobId, [i.id], { kind: 'back' })
                    return 'No longer kept. Ready to place again.'
                  })
                }
              />
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  const familyRows = (f: MakingFamily) => {
    const fam = f.family!
    // A search opens what it found.
    const open = openFams.has(fam.id) || !!query.trim()
    return (
      <Fragment key={fam.id}>
        <tr className={`famrow ${open ? 'open' : ''}`.trim()} onClick={() => toggle(fam.id)}>
          <td>
            <button type="button" className="linkbtn rowname fam" aria-expanded={open} onClick={(e) => { e.stopPropagation(); toggle(fam.id) }}>
              <span className="car" aria-hidden>▸</span>
              {fam.name}
            </button>
            <span className="rowscale">
              {f.lines.length} {f.lines.length === 1 ? 'size or layout' : 'sizes and layouts'}
            </span>
          </td>
          <td className="r">{f.made}</td>
          <td className="r">{f.left}</td>
          <td>
            <StatusTag status={f.status} />
          </td>
        </tr>
        {open && f.lines.map((l) => lineRows(l, true))}
        {open && (
          <tr className="inrow">
            <td colSpan={4}>
              <FamilyFoot
                family={fam}
                failed={f.failedPrints}
                busy={busy}
                onAdd={(line) => act(async () => { setOpenLine(await addLine(shopId, data, fam, line)); return 'Added. It joins the Shelf when you put one there.' })}
                onOpenPrints={() =>
                  void act(async () => {
                    navigate(`/project/${await familyHome(shopId, data, fam.id)}`)
                  })
                }
              />
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  const sections = view.sections.map((s) => ({ ...s, families: s.families.filter((f) => matches(f, s.seriesName)) })).filter((s) => s.families.length > 0)
  const builds = wanted(view.builds.filter((j) => !j.facts.archivedAt), (j) => `${j.title} ${j.ref}`)
  const loose = view.loose && matches(view.loose, null) ? view.loose : null
  const undecided = view.toSort.filter((x) => !x.decided).length
  const strays = view.toSort.filter((x) => x.decided).reduce((t, x) => t + x.pieces.filter((p) => p.good > 0).length, 0)

  return (
    <div>
      <Flash message={flash} />
      {error && (
        <div className="alert" role="alert" style={{ marginBottom: 8 }}>
          <span>{error}</span>
        </div>
      )}

      {view.toSort.length > 0 && !sorting && (
        <div className="famsug">
          <span>
            {undecided > 0 ? (
              <>
                <b>
                  {undecided} project{undecided === 1 ? '' : 's'} to sort.
                </b>{' '}
                Check where Guma thinks each piece goes. Nothing moves until you save it.
              </>
            ) : (
              <>
                <b>
                  {strays} piece{strays === 1 ? '' : 's'} not in a size yet.
                </b>{' '}
                Say where {strays === 1 ? 'it goes' : 'they go'}.
              </>
            )}
          </span>
          <button type="button" className="btn sm primary" onClick={() => setSorting(true)}>
            Check the list
          </button>
        </div>
      )}
      {sorting && (
        <SortPieces
          shopId={shopId}
          rows={view.toSort}
          all={at.data.items}
          products={at.products}
          families={at.families}
          colors={at.colors}
          series={at.series}
          busy={busy}
          act={act}
          onClose={() => setSorting(false)}
        />
      )}

      <div className="pane" style={{ padding: 0, overflow: 'hidden' }}>
        <table className="making">
          <thead>
            <tr>
              <th>What you make</th>
              <th className="r">Made</th>
              <th className="r">Left</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {sections.map((s) => (
              <Fragment key={s.seriesId ?? 'none'}>
                <tr className="shelfsec">
                  <td colSpan={4}>{s.seriesId ? <>Series <b>{s.seriesName}</b></> : <b>Not in a series</b>}</td>
                </tr>
                {s.families.map(familyRows)}
              </Fragment>
            ))}
            {builds.length > 0 && (
              <>
                <tr className="shelfsec">
                  <td colSpan={4}><b>One-off builds</b> · these keep their stages and checklist</td>
                </tr>
                {builds.map((j) => (
                  <tr key={j.jobId} className="row click shelfrow" onClick={() => navigate(`/project/${j.jobId}`)}>
                    <td>
                      <Link to={`/project/${j.jobId}`} className="rowname" onClick={(e) => e.stopPropagation()}>
                        {j.title}
                      </Link>
                    </td>
                    <td className="r">{j.facts.unitsMade || '—'}</td>
                    <td className="r">—</td>
                    <td>
                      <span className={`chip ${j.phase === 'delivered' ? 'done' : ''}`.trim()}>{phaseLabel(j.phase, 'inhouse')}</span>
                    </td>
                  </tr>
                ))}
              </>
            )}
            {loose && (
              <>
                <tr className="shelfsec">
                  <td colSpan={4}><b>Not in a family</b></td>
                </tr>
                {loose.lines.map((l) => lineRows(l, false))}
              </>
            )}
            {sections.length === 0 && builds.length === 0 && !loose && (
              <tr>
                <td colSpan={4} style={{ color: 'var(--txt-3)', padding: '20px 12px' }}>
                  {query.trim() ? 'Nothing here by that name.' : 'No families yet. A family is one design in every size and color, like Maui.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop: 10 }}>
        {adding ? (
          <NewFamily
            series={at.series}
            busy={busy}
            onCancel={() => setAdding(false)}
            onAdd={async (name, seriesId) => {
              const ok = await act(async () => {
                const id = await data.saveFamily(shopId, null, { name, seriesId })
                setOpenFams((cur) => new Set([...cur, id]))
                return `${name.trim()} added.`
              })
              if (ok) setAdding(false)
            }}
          />
        ) : (
          <button type="button" className="btn sm" onClick={() => setAdding(true)}>
            Add a family
          </button>
        )}
      </div>
    </div>
  )
}

function StatusTag({ status }: { status: MakingFamily['status'] }) {
  const color = status.tone === 'warn' ? 'var(--warn)' : status.tone === 'ok' ? 'var(--ok)' : 'var(--txt-3)'
  return <span style={{ color }}>{status.tone === 'ok' ? `✓ ${status.text}` : status.text}</span>
}

function LineStatus({ line }: { line: MakingLine }) {
  const some = line.waiting.length > 0
  const parts: string[] = []
  if (line.kept) parts.push(`${line.kept} kept`)
  if (line.failedPrints) parts.push(`${line.failedPrints} failed or stopped`)
  return (
    <>
      {line.waitingUnits > 0 ? (
        <span style={{ color: 'var(--warn)' }}>{line.waitingUnits} not placed yet</span>
      ) : some ? (
        <span style={{ color: 'var(--warn)' }}>
          {line.waiting.length} piece{line.waiting.length === 1 ? '' : 's'}, set not complete
        </span>
      ) : line.made > 0 ? (
        <span style={{ color: 'var(--ok)' }}>✓ All placed</span>
      ) : null}
      {parts.length > 0 && <div className="rowsub">{parts.join(' · ')}</div>}
    </>
  )
}

/** One line opened: what waits for a place, then every piece by print. */
function LineDetail({
  line,
  shopId,
  colors,
  money,
  busy,
  onColorsChanged,
  onColor,
  onPlace,
  onUnkeep,
}: {
  line: MakingLine
  shopId: string
  colors: ShopColor[]
  money: (n: number) => string
  busy: boolean
  onColorsChanged: () => Promise<void>
  onColor: (items: MakingItem[], colorId: string | null) => void
  onPlace: (items: MakingItem[], to: { kind: 'shelf' | 'kept'; colorId: string | null }) => void
  onUnkeep: (items: MakingItem[]) => void
}) {
  const placeable = line.waiting.filter((i) => i.status === 'made')
  const inSet = line.waiting.length - placeable.length
  const groups = new Map<string | null, MakingItem[]>()
  for (const i of placeable) groups.set(i.colorId, [...(groups.get(i.colorId) ?? []), i])
  return (
    <div style={{ display: 'grid', gap: 10, padding: '4px 0' }}>
      {[...groups].map(([colorId, items]) => (
        <WaitingPieces
          key={`${colorId ?? 'none'}:${items.length}`}
          items={items}
          setOf={line.setOf}
          colorId={colorId}
          shopId={shopId}
          colors={colors}
          busy={busy}
          onColorsChanged={onColorsChanged}
          onColor={(id) => onColor(items, id)}
          onPlace={onPlace}
        />
      ))}
      {inSet > 0 && (
        <div className="hint" style={{ marginTop: 0 }}>
          {inSet} more {inSet === 1 ? 'is' : 'are'} in a set being put together on{' '}
          <Link to={`/project/${line.waiting.find((i) => i.status === 'set')!.jobId}`}>its project</Link>.
        </div>
      )}
      {placeable.length === 0 && inSet === 0 && <div className="hint" style={{ marginTop: 0 }}>{line.made > 0 ? 'Nothing waiting. Everything made has a place.' : 'Nothing made yet.'}</div>}
      <PrintHistory line={line} colors={colors} money={money} busy={busy} onUnkeep={onUnkeep} />
      {line.left > 0 && (
        <Link to="/shelf" className="linkbtn" style={LINK}>
          {line.left} on the Shelf →
        </Link>
      )}
    </div>
  )
}

function WaitingPieces({
  items,
  setOf,
  colorId,
  shopId,
  colors,
  busy,
  onColorsChanged,
  onColor,
  onPlace,
}: {
  items: MakingItem[]
  setOf: number
  colorId: string | null
  shopId: string
  colors: ShopColor[]
  busy: boolean
  onColorsChanged: () => Promise<void>
  onColor: (colorId: string | null) => void
  onPlace: (items: MakingItem[], to: { kind: 'shelf' | 'kept'; colorId: string | null }) => void
}) {
  const { sets } = wholeSets(items, setOf)
  const most = sets.length
  const [n, setN] = useState(most)
  const count = Math.min(Math.max(1, n || 1), Math.max(1, most))
  const chosen = sets.slice(0, count).flat()
  const word = setOf > 1 ? (most === 1 ? 'set' : 'sets') : most === 1 ? 'piece' : 'pieces'
  return (
    <div role="group" aria-label="Pieces to place" style={{ display: 'grid', gap: 6 }}>
      <div>
        <b>
          {most > 0 ? `${most} ${word}` : `${items.length} of ${setOf} pieces`} {most > 0 ? 'to place' : 'for the next set'}
        </b>
        {setOf > 1 && most > 0 && items.length > most * setOf && <span className="rowsub"> · {items.length - most * setOf} more toward the next one</span>}
      </div>
      <ColorPick shopId={shopId} colors={colors} value={colorId} onPick={(id) => id !== colorId && !busy && onColor(id)} onChanged={onColorsChanged} label="Color of these pieces" />
      {most > 0 && (
        <div className="btnrow" style={{ marginTop: 0, alignItems: 'center' }}>
          {most > 1 && (
            <input type="number" min={1} max={most} value={n} aria-label="How many" style={{ width: 64 }} onChange={(e) => setN(Number(e.target.value))} />
          )}
          <button type="button" className="btn sm primary" disabled={busy || !colorId} onClick={() => onPlace(chosen, { kind: 'shelf', colorId })}>
            Put on the Shelf
          </button>
          <button type="button" className="btn sm" disabled={busy || !colorId} onClick={() => onPlace(chosen, { kind: 'kept', colorId })}>
            Keep, not for sale
          </button>
          {!colorId && <span className="hint" style={{ marginTop: 0 }}>Pick the color first.</span>}
        </div>
      )}
    </div>
  )
}

/** Every print of this line, newest first: the date and cost each keeps. */
function PrintHistory({ line, colors, money, busy, onUnkeep }: { line: MakingLine; colors: ShopColor[]; money: (n: number) => string; busy: boolean; onUnkeep: (items: MakingItem[]) => void }) {
  const rows = new Map<string, MakingItem[]>()
  for (const i of line.items) {
    const k = i.runId ?? i.id
    rows.set(k, [...(rows.get(k) ?? []), i])
  }
  // A kept piece inside a finished set stays in its set.
  const keptLoose = line.setOf > 1 ? [] : line.keptItems
  if (rows.size === 0) return null
  const name = (id: string | null) => (id ? colors.find((c) => c.id === id)?.name : null)
  const PLACE: Record<MakingItem['status'], string> = { made: 'not placed yet', set: 'in a set', done: 'on the Shelf in a set', shelved: 'on the Shelf', kept: 'kept', failed: 'failed' }
  return (
    <details>
      <summary className="hint" style={{ cursor: 'pointer', marginTop: 0 }}>
        {rows.size} print{rows.size === 1 ? '' : 's'} behind this
        {line.failedPrints > 0 ? `, ${line.failedPrints} failed or stopped (${money(line.failedCost)})` : ''}
      </summary>
      {[...rows.values()].map((l) => {
        const states = new Map<string, number>()
        for (const i of l) states.set(PLACE[i.status], (states.get(PLACE[i.status]) ?? 0) + 1)
        return (
          <div key={l[0].id} className="histitem">
            <span className="rowscale" style={{ marginLeft: 0 }}>{l[0].printedOn ?? 'no date'}</span>
            <span>
              {[...states].map(([k, n]) => `${n} ${k}`).join(', ')}
              {name(l[0].colorId) ? ` · ${name(l[0].colorId)}` : ''} · {money(l.reduce((t, i) => t + i.unitCost, 0))} to print ·{' '}
              <Link to={`/project/${l[0].jobId}`}>open its project</Link>
            </span>
          </div>
        )
      })}
      {keptLoose.length > 0 && (
        <button type="button" className="linkbtn" style={LINK} disabled={busy} onClick={() => onUnkeep(keptLoose)}>
          Stop keeping {keptLoose.length === 1 ? 'the one kept' : `the ${keptLoose.length} kept`}
        </button>
      )}
    </details>
  )
}

function FamilyFoot({
  family,
  failed,
  busy,
  onAdd,
  onOpenPrints,
}: {
  family: ProductFamily
  failed: number
  busy: boolean
  onAdd: (line: { layout: string; scale: string; setOf: number | null }) => Promise<boolean>
  onOpenPrints: () => void
}) {
  const [form, setForm] = useState<{ layout: string; scale: string; setOf: string } | null>(null)
  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
      {form ? (
        <form
          className="cnew"
          style={{ marginTop: 0 }}
          onSubmit={(e) => {
            e.preventDefault()
            void onAdd({ layout: form.layout, scale: form.scale, setOf: Number(form.setOf) || null }).then((ok) => ok && setForm(null))
          }}
        >
          <LineFields value={form} onChange={setForm} />
          <button type="submit" className="btn sm primary" disabled={busy || !(form.layout.trim() || form.scale.trim())}>Add</button>
          <button type="button" className="btn sm" onClick={() => setForm(null)}>Cancel</button>
        </form>
      ) : (
        <button type="button" className="linkbtn" style={LINK} onClick={() => setForm({ layout: '', scale: '', setOf: '' })}>
          + Add a size or layout
        </button>
      )}
      <button type="button" className="linkbtn" style={LINK} disabled={busy} onClick={onOpenPrints} title="Its plate files, prints and costs. Prints from your printer land here.">
        {family.name}’s plates and prints →
      </button>
      {failed > 0 && <span className="rowsub">{failed} failed or stopped so far, counted in what it cost</span>}
    </div>
  )
}

/** Layout, scale and set size of a new line, the same wherever one starts. */
export function LineFields({ value, onChange }: { value: { layout: string; scale: string; setOf: string }; onChange: (v: { layout: string; scale: string; setOf: string }) => void }) {
  return (
    <>
      <input aria-label="Layout" placeholder="Layout, e.g. Hang + magnet" value={value.layout} style={{ width: 200 }} onChange={(e) => onChange({ ...value, layout: e.target.value })} />
      <input aria-label="Scale" placeholder="Scale, e.g. 1:465k" value={value.scale} style={{ width: 130 }} onChange={(e) => onChange({ ...value, scale: e.target.value })} />
      <input aria-label="Pieces in a set" type="number" min={1} placeholder="Set of" title="Only for a set: how many pieces make one" value={value.setOf} style={{ width: 80 }} onChange={(e) => onChange({ ...value, setOf: e.target.value })} />
    </>
  )
}

function NewFamily({ series, busy, onAdd, onCancel }: { series: SeriesRow[]; busy: boolean; onAdd: (name: string, seriesId: string | null) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [seriesId, setSeriesId] = useState('')
  return (
    <form
      className="cnew"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) void onAdd(name, seriesId || null)
      }}
    >
      <input autoFocus aria-label="Family name" placeholder="Family, e.g. Maui" value={name} style={{ width: 200 }} onChange={(e) => setName(e.target.value)} />
      <select aria-label="Series" value={seriesId} style={{ width: 'auto' }} onChange={(e) => setSeriesId(e.target.value)}>
        <option value="">No series</option>
        {series.map((s) => (
          <option key={s.id} value={s.id}>{s.name}</option>
        ))}
      </select>
      <button type="submit" className="btn sm primary" disabled={busy || !name.trim()}>Add</button>
      <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
    </form>
  )
}

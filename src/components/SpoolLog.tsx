/**
 * The spool log: which opened spools Guma has been told about.
 *
 * CG, 10 Dec 2026: "what I need is a way to make sure that an open spool
 * has been added in our program and if not to add it and mark it
 * accordingly ... End of the day I need to understand what has been added
 * into our program and what still needs to be added."
 *
 * Not a spool tracker. On hand still moves by purchase, print and count
 * against the material; this records that spool #N (the number written on
 * its tape) was opened, of which material, with a photo of the label. The
 * next number is offered, so a skipped one shows, and a print against a
 * material with no open spool on record shows too (see lib/spools.ts).
 */
import { useEffect, useMemo, useState } from 'react'
import { getSpoolPhoto, listMaterialRuns, listSpools, openSpool, setSpoolEmptied, updateSpool } from '../lib/data'
import type { MaterialRow, MaterialRunAt, ShopContext, SpoolRow } from '../lib/data.types'
import { formatDate, todayISO } from '../lib/dates'
import { osLocale } from '../lib/locale'
import { listNumbers, nextSpoolNumber, spoolFlags, type SpoolFlags } from '../lib/spools'

/** A phone photo is 4 MB; 1280px across reads the tape and stays ~200 KB. */
async function shrinkPhoto(file: File, max = 1280): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('That file is not a picture Guma can read.'))
      i.src = url
    })
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    if (!g) throw new Error('Could not resize the picture.')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, w, h)
    g.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', 0.8)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The log's flags, for the Dashboard. Quiet on failure: a flag is a hint. */
export function useSpoolFlags(ctx: ShopContext | null): SpoolFlags | null {
  const [flags, setFlags] = useState<SpoolFlags | null>(null)
  useEffect(() => {
    if (!ctx) return
    let live = true
    Promise.resolve()
      .then(() => Promise.all([listSpools(ctx.shop.id), listMaterialRuns(ctx.shop.id)]))
      .then(
      ([s, r]) => live && setFlags(spoolFlags(Array.isArray(s) ? s : [], Array.isArray(r) ? r : [])),
      () => {},
    )
    return () => {
      live = false
    }
  }, [ctx?.shop.id])
  return flags
}

/** "Wood PLA printed 12 Dec (2 prints)". */
export function unloggedLine(u: SpoolFlags['unlogged'][number], name: string, locale: string): string {
  const days = u.days.map((d) => formatDate(d, locale, 'short'))
  const when = days.length <= 2 ? days.join(' and ') : `${days[0]} to ${days[days.length - 1]}`
  return `${name} printed ${when} (${u.prints} print${u.prints === 1 ? '' : 's'}) with no open spool logged`
}

interface Draft {
  id: string | null
  number: string
  materialId: string
  openedOn: string
  note: string
  photo: string | null | undefined
}

export default function SpoolLog({ ctx, materials }: { ctx: ShopContext; materials: MaterialRow[] }) {
  const shopId = ctx.shop.id
  const locale = ctx.shop.locale || osLocale()
  const [spools, setSpools] = useState<SpoolRow[] | null>(null)
  const [runs, setRuns] = useState<MaterialRunAt[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [viewing, setViewing] = useState<{ number: number; src: string } | null>(null)

  const reload = () =>
    Promise.resolve()
      .then(() => Promise.all([listSpools(shopId), listMaterialRuns(shopId)]))
      .then(([s, r]) => {
        setSpools(s)
        setRuns(r)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))

  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId])

  const live = useMemo(() => materials.filter((m) => !m.archived), [materials])
  const nameOf = (id: string) => materials.find((m) => m.id === id)?.name ?? 'A material'
  const flags = useMemo(() => spoolFlags(spools ?? [], runs), [spools, runs])

  if (!spools) return null

  const next = nextSpoolNumber(spools)
  const open = spools.filter((s) => !s.emptiedOn)
  const done = spools.length - open.length
  const shown = showDone ? spools : open

  function start(materialId = '', number = next) {
    setSaid(null)
    setError(null)
    setDraft({ id: null, number: String(number), materialId, openedOn: todayISO(), note: '', photo: null })
  }

  async function save() {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      const input = {
        number: Number(draft.number),
        materialId: draft.materialId,
        openedOn: draft.openedOn,
        note: draft.note.trim() || null,
        ...(draft.photo !== undefined ? { photo: draft.photo } : {}),
      }
      if (draft.id) await updateSpool(shopId, draft.id, input)
      else await openSpool(shopId, input)
      setSaid(
        draft.id
          ? `Spool #${input.number} fixed.`
          : `Spool #${input.number} logged as ${nameOf(input.materialId)}.${draft.photo ? '' : ' Add a photo of its tape when you can.'}`,
      )
      setDraft(null)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function toggleEmpty(s: SpoolRow) {
    setError(null)
    try {
      await setSpoolEmptied(shopId, s.id, s.emptiedOn ? null : todayISO())
      setSaid(s.emptiedOn ? `Spool #${s.number} is back in use.` : `Spool #${s.number} marked empty.`)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function view(s: SpoolRow) {
    try {
      const src = await getSpoolPhoto(shopId, s.id)
      if (src) setViewing({ number: s.number, src })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function pick(file: File | undefined) {
    if (!file || !draft) return
    try {
      const photo = await shrinkPhoto(file)
      setDraft((d) => (d ? { ...d, photo } : d))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const ok = draft && Number.isInteger(Number(draft.number)) && Number(draft.number) > 0 && draft.materialId && draft.openedOn

  return (
    <div className="pane" style={{ marginTop: 14 }} data-testid="spool-log">
      <h3>Opened spools</h3>
      <p style={{ fontSize: 12, color: 'var(--txt-2)', margin: '0 0 8px' }}>
        {spools.length === 0
          ? 'Write a number on a piece of tape on each spool you open, starting at 1, and log it here with a photo of the tape. Guma flags a number that gets skipped, and any material printed with no open spool logged.'
          : `${open.length} open · ${done} finished · the next spool is #${next}.`}
      </p>

      {flags.count > 0 && (
        <div className="alert" style={{ marginBottom: 10, display: 'block' }} data-testid="spool-flags">
          <div className="fw" style={{ marginBottom: 4 }}>Still to add</div>
          {flags.skipped.length > 0 && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>
                Spool {listNumbers(flags.skipped)} {flags.skipped.length === 1 ? 'is' : 'are'} missing between the numbers logged. Find{' '}
                {flags.skipped.length === 1 ? 'it' : 'them'} and log {flags.skipped.length === 1 ? 'it' : 'them'}.
              </span>
              <button type="button" className="linkbtn" style={{ width: 'auto' }} onClick={() => start('', flags.skipped[0])}>
                Log #{flags.skipped[0]}
              </button>
            </div>
          )}
          {flags.unlogged.map((u) => (
            <div key={u.materialId} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>{unloggedLine(u, nameOf(u.materialId), locale)}.</span>
              <button type="button" className="linkbtn" style={{ width: 'auto' }} onClick={() => start(u.materialId)}>
                Log a spool of it
              </button>
            </div>
          ))}
        </div>
      )}

      {draft ? (
        <div style={{ background: 'var(--panel-2)', padding: '12px 14px', borderRadius: 6, marginBottom: 10 }}>
          <div className="btnrow" style={{ alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
            <div className="fld" style={{ margin: 0, width: 90 }}>
              <label className="lbl" htmlFor="spool-number">
                Number on the tape
              </label>
              <input
                id="spool-number"
                type="number"
                min="1"
                step="1"
                value={draft.number}
                onChange={(e) => setDraft({ ...draft, number: e.target.value })}
              />
            </div>
            <div className="fld" style={{ margin: 0, minWidth: 180 }}>
              <label className="lbl" htmlFor="spool-material">
                Material and color
              </label>
              <select id="spool-material" value={draft.materialId} onChange={(e) => setDraft({ ...draft, materialId: e.target.value })}>
                <option value="">Pick one…</option>
                {live.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="fld" style={{ margin: 0 }}>
              <label className="lbl" htmlFor="spool-opened">
                Opened on
              </label>
              <input id="spool-opened" type="date" value={draft.openedOn} onChange={(e) => setDraft({ ...draft, openedOn: e.target.value })} />
            </div>
            <div className="fld" style={{ margin: 0, minWidth: 160 }}>
              <label className="lbl" htmlFor="spool-note">
                Note (optional)
              </label>
              <input
                id="spool-note"
                value={draft.note}
                placeholder="e.g. on Hatsa T2, half used"
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
              />
            </div>
            <div className="fld" style={{ margin: 0 }}>
              <label className="lbl" htmlFor="spool-photo">
                Photo of the tape
              </label>
              <input id="spool-photo" type="file" accept="image/*" capture="environment" onChange={(e) => void pick(e.target.files?.[0])} />
            </div>
            {draft.photo && <img src={draft.photo} alt="The spool's tape" style={{ height: 48, borderRadius: 4 }} />}
          </div>
          <div className="btnrow" style={{ marginTop: 10, gap: 8 }}>
            <button type="button" className="btn sm primary" disabled={busy || !ok} onClick={() => void save()}>
              {busy ? 'Saving…' : draft.id ? 'Save the fix' : 'Log this spool'}
            </button>
            <button type="button" className="btn sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
          {!draft.id && Number(draft.number) !== next && Number(draft.number) > 0 && !flags.skipped.includes(Number(draft.number)) && (
            <div className="hint" style={{ marginTop: 6, color: 'var(--warn)' }}>
              The next number is #{next}. Logging #{draft.number} instead will leave a gap that gets flagged.
            </div>
          )}
        </div>
      ) : (
        <button type="button" className="btn primary" style={{ marginBottom: 10 }} onClick={() => start()} disabled={live.length === 0}>
          Open a spool (#{next})
        </button>
      )}

      {error && <div className="err">{error}</div>}
      {said && (
        <div className="hint" role="status" style={{ color: 'var(--ok)', marginBottom: 8 }}>
          {said}
        </div>
      )}

      {shown.length > 0 && (
        <table>
          <thead>
            <tr>
              <th className="r">#</th>
              <th>Material</th>
              <th>Opened</th>
              <th>Status</th>
              <th>Photo</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.id} style={s.emptiedOn ? { opacity: 0.55 } : undefined}>
                <td className="r mono fw">{s.number}</td>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <i style={{ width: 12, height: 12, borderRadius: 3, background: s.swatch, flex: 'none', border: '1px solid var(--line)' }} />
                    {s.materialName}
                  </div>
                  {s.note && <div className="pmeta" style={{ paddingLeft: 20 }}>{s.note}</div>}
                </td>
                <td style={{ fontSize: 12 }}>{formatDate(s.openedOn, locale, 'short')}</td>
                <td style={{ fontSize: 12 }}>{s.emptiedOn ? `empty since ${formatDate(s.emptiedOn, locale, 'short')}` : 'open'}</td>
                <td style={{ fontSize: 12 }}>
                  {s.hasPhoto ? (
                    <button type="button" className="linkbtn" style={{ width: 'auto' }} onClick={() => void view(s)}>
                      view
                    </button>
                  ) : (
                    <span style={{ color: 'var(--warn)' }}>none yet</span>
                  )}
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setSaid(null)
                        setDraft({ id: s.id, number: String(s.number), materialId: s.materialId, openedOn: s.openedOn, note: s.note ?? '', photo: undefined })
                      }}
                    >
                      {s.hasPhoto ? 'Edit' : 'Edit / add photo'}
                    </button>
                    <button type="button" className="btn sm" onClick={() => void toggleEmpty(s)}>
                      {s.emptiedOn ? 'Back in use' : 'Empty'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {done > 0 && (
        <button type="button" className="linkbtn" style={{ width: 'auto', marginTop: 6 }} onClick={() => setShowDone(!showDone)}>
          {showDone ? 'Hide finished spools' : `Show ${done} finished spool${done === 1 ? '' : 's'}`}
        </button>
      )}

      {viewing && (
        <div
          role="dialog"
          aria-label={`Spool #${viewing.number}`}
          onClick={() => setViewing(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', display: 'grid', placeItems: 'center', zIndex: 50, cursor: 'zoom-out' }}
        >
          <img src={viewing.src} alt={`Spool #${viewing.number}`} style={{ maxWidth: '90vw', maxHeight: '90vh', borderRadius: 6 }} />
        </div>
      )}
    </div>
  )
}

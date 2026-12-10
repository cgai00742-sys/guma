/**
 * The spool log: which opened spools Guma has been told about. Lives inside
 * Settings → Materials, not as a section of its own (CG, 10 Dec: "just
 * something that allows the user to update their inventory on the
 * materials side"): "I opened a spool" is a choice under + add stock, each
 * row shows its open spools, and History lists them to fix or finish.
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
import { useEffect, useState } from 'react'
import { getSpoolPhoto, listMaterialRuns, listSpools, setSpoolEmptied, updateSpool } from '../lib/data'
import type { ShopContext, SpoolRow } from '../lib/data.types'
import { formatDate, todayISO } from '../lib/dates'
import { listNumbers, spoolFlags, type SpoolFlags } from '../lib/spools'

/** A phone photo is 4 MB; 1280px across reads the tape and stays ~200 KB. */
export async function shrinkPhoto(file: File, max = 1280): Promise<string> {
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

/**
 * "Still to add", above the materials table. A skipped number cannot say
 * which material it is, so it only names the number; a material printed
 * with no open spool gets a button that opens its + add stock.
 */
export function SpoolFlagsNote({
  flags,
  nameOf,
  locale,
  onLog,
}: {
  flags: SpoolFlags
  nameOf: (id: string) => string
  locale: string
  onLog: (materialId: string) => void
}) {
  if (flags.count === 0) return null
  return (
    <div className="alert" style={{ marginBottom: 10, display: 'block' }} data-testid="spool-flags">
      <div className="fw" style={{ marginBottom: 4 }}>Spools still to add</div>
      {flags.skipped.length > 0 && (
        <div>
          Spool {listNumbers(flags.skipped)} {flags.skipped.length === 1 ? 'is' : 'are'} missing between the numbers logged. Find{' '}
          {flags.skipped.length === 1 ? 'it' : 'them'} and log {flags.skipped.length === 1 ? 'it' : 'them'} from the material&rsquo;s + add stock.
        </div>
      )}
      {flags.unlogged.map((u) => (
        <div key={u.materialId} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{unloggedLine(u, nameOf(u.materialId), locale)}.</span>
          <button type="button" className="linkbtn" style={{ width: 'auto' }} onClick={() => onLog(u.materialId)}>
            Log a spool of it
          </button>
        </div>
      ))}
    </div>
  )
}

/** One material's spools, under its History: see the tape, fix, finish. */
export function MaterialSpools({
  shopId,
  locale,
  spools,
  onChanged,
}: {
  shopId: string
  locale: string
  spools: SpoolRow[]
  onChanged: () => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const [viewing, setViewing] = useState<{ number: number; src: string } | null>(null)
  const [fix, setFix] = useState<{ s: SpoolRow; number: string; note: string; photo: string | undefined } | null>(null)
  if (spools.length === 0) return null

  const run = async (f: () => Promise<unknown>) => {
    setError(null)
    try {
      await f()
      await onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div style={{ marginTop: 12 }} data-testid="material-spools">
      <h4 style={{ margin: '0 0 6px' }}>Spools</h4>
      {spools.map((s) => (
        <div key={s.id} className="drow" style={{ opacity: s.emptiedOn ? 0.55 : 1, gap: 8, flexWrap: 'wrap' }}>
          <span className="dr-lab">
            <span className="mono fw">#{s.number}</span> · opened {formatDate(s.openedOn, locale, 'short')}
            {s.emptiedOn ? ` · empty since ${formatDate(s.emptiedOn, locale, 'short')}` : ''}
            {s.note ? ` · ${s.note}` : ''}
          </span>
          <span style={{ display: 'flex', gap: 6 }}>
            {s.hasPhoto ? (
              <button
                type="button"
                className="linkbtn"
                style={{ width: 'auto' }}
                onClick={() =>
                  void getSpoolPhoto(shopId, s.id).then((src) => src && setViewing({ number: s.number, src }), (e) => setError(String(e)))
                }
              >
                photo
              </button>
            ) : (
              <span style={{ color: 'var(--warn)', fontSize: 12 }}>no photo</span>
            )}
            <button type="button" className="btn sm" onClick={() => setFix({ s, number: String(s.number), note: s.note ?? '', photo: undefined })}>
              Fix
            </button>
            <button type="button" className="btn sm" onClick={() => void run(() => setSpoolEmptied(shopId, s.id, s.emptiedOn ? null : todayISO()))}>
              {s.emptiedOn ? 'Back in use' : 'Empty'}
            </button>
          </span>
          {fix?.s.id === s.id && (
            <div className="btnrow" style={{ width: '100%', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <div className="fld" style={{ margin: 0, width: 80 }}>
                <label className="lbl" htmlFor={`fix-spool-${s.id}`}>Number</label>
                <input id={`fix-spool-${s.id}`} type="number" min="1" step="1" value={fix.number} onChange={(e) => setFix({ ...fix, number: e.target.value })} />
              </div>
              <div className="fld" style={{ margin: 0, minWidth: 160 }}>
                <label className="lbl" htmlFor={`fix-spool-note-${s.id}`}>Note</label>
                <input id={`fix-spool-note-${s.id}`} value={fix.note} onChange={(e) => setFix({ ...fix, note: e.target.value })} />
              </div>
              <div className="fld" style={{ margin: 0 }}>
                <label className="lbl" htmlFor={`fix-spool-photo-${s.id}`}>{s.hasPhoto ? 'New photo' : 'Photo of the tape'}</label>
                <input
                  id={`fix-spool-photo-${s.id}`}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void shrinkPhoto(f).then((photo) => setFix((x) => (x ? { ...x, photo } : x)), (err) => setError(String(err)))
                  }}
                />
              </div>
              <button
                type="button"
                className="btn sm primary"
                onClick={() =>
                  void run(async () => {
                    await updateSpool(shopId, s.id, {
                      number: Number(fix.number),
                      materialId: s.materialId,
                      openedOn: s.openedOn,
                      note: fix.note.trim() || null,
                      ...(fix.photo !== undefined ? { photo: fix.photo } : {}),
                    })
                    setFix(null)
                  })
                }
              >
                Save
              </button>
              <button type="button" className="btn sm" onClick={() => setFix(null)}>Cancel</button>
            </div>
          )}
        </div>
      ))}
      {error && <div className="err">{error}</div>}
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

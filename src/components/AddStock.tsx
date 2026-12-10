/**
 * Put material on the shelf, from wherever the shortage is noticed.
 *
 * CG, 8 Oct 2026: "I can't add material, please fix throughout the
 * program." Adding stock worked -- but only behind a "Stock" button on a
 * Settings row, under a purchase form that asks what you paid. A shop
 * looking at "0 g" in a table, or "short 744g" on a project, had nowhere
 * to type the number. This is that place, used by Settings and the
 * Scheduled spool check alike, so both write the shelf the same way.
 *
 * Two ways, because they are two different facts:
 *  - Bought more: an amount and what was paid. Logged as a purchase, so
 *    it also corrects what the material costs (the weighted average).
 *  - Counted it: what is on the shelf right now. Logged as a count, so
 *    the gap from what Guma expected stays on the record.
 * A purchase with no price is refused rather than saved at $0 -- a free
 * kilo would quietly drag the average cost of every later quote down.
 *
 * And a third, where the screen passes `spoolNext` (Settings → Materials):
 *  - Opened a spool: the number written on its tape, and a photo of it.
 *    It does not move on hand (the spool was counted when it was bought);
 *    it tells Guma the spool exists, so one never logged gets flagged
 *    (CG, 10 Dec -- see lib/spools.ts).
 */
import { useState } from 'react'
import { openSpool, recordMaterialPurchase, recordStockCount } from '../lib/data'
import { todayISO } from '../lib/dates'
import BulkQty, { toBase } from './BulkQty'
import { shrinkPhoto } from './SpoolLog'

type Mode = 'bought' | 'counted' | 'opened'

export default function AddStock({
  shopId,
  actorId,
  material,
  onDone,
  compact = false,
  spoolNext,
  initialMode = 'bought',
}: {
  shopId: string
  actorId: string
  material: { id: string; name: string; unit: 'g' | 'ml'; onHand: number }
  onDone: (said: string) => void | Promise<void>
  compact?: boolean
  /** The next spool number; offers "I opened a spool" when given. */
  spoolNext?: number
  initialMode?: Mode
}) {
  const [mode, setMode] = useState<Mode>(spoolNext ? initialMode : initialMode === 'opened' ? 'bought' : initialMode)
  const [spoolNo, setSpoolNo] = useState(spoolNext ? String(spoolNext) : '')
  const [openedOn, setOpenedOn] = useState(todayISO())
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [paid, setPaid] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const base = toBase(amount)
  const okSpool = Number.isInteger(Number(spoolNo)) && Number(spoolNo) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(openedOn)
  const okAmount = mode === 'opened' ? okSpool : Number.isFinite(base) && (mode === 'counted' ? base >= 0 : base > 0)
  const okPaid = mode !== 'bought' || (paid.trim() !== '' && Number(paid) >= 0)
  const id = `as-${material.id}`

  async function save() {
    setBusy(true)
    setError(null)
    try {
      if (mode === 'opened') {
        const n = Number(spoolNo)
        await openSpool(shopId, { number: n, materialId: material.id, openedOn, note: note.trim() || null, photo })
        await onDone(`Spool #${n} of ${material.name} logged.${photo ? '' : ' Add a photo of its tape under History when you can.'}`)
        setNote('')
        setPhoto(null)
        return
      }
      if (mode === 'bought') {
        await recordMaterialPurchase(shopId, material.id, actorId, {
          purchasedOn: todayISO(),
          qty: base,
          totalCost: Number(paid),
          supplier: null,
          note: null,
        })
        await onDone(`Added ${Math.round(base).toLocaleString()}${material.unit} of ${material.name}.`)
      } else {
        await recordStockCount(shopId, material.id, actorId, { countedOn: todayISO(), counted: base, note: null })
        await onDone(`${material.name} counted at ${Math.round(base).toLocaleString()}${material.unit}.`)
      }
      setAmount('')
      setPaid('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginTop: compact ? 6 : 0 }}>
      <div className="btnrow" style={{ alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
        <div className="fld" style={{ margin: 0 }}>
          <label className="lbl" htmlFor={`${id}-mode`}>
            {material.name}
          </label>
          <select id={`${id}-mode`} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="bought">I bought more</option>
            <option value="counted">I counted what is there</option>
            {spoolNext !== undefined && <option value="opened">I opened a spool</option>}
          </select>
        </div>
        {mode === 'opened' && (
          <>
            <div className="fld" style={{ margin: 0, width: 90 }}>
              <label className="lbl" htmlFor={`${id}-spool`}>
                Number on the tape
              </label>
              <input id={`${id}-spool`} type="number" min="1" step="1" value={spoolNo} onChange={(e) => setSpoolNo(e.target.value)} />
            </div>
            <div className="fld" style={{ margin: 0 }}>
              <label className="lbl" htmlFor={`${id}-opened`}>
                Opened on
              </label>
              <input id={`${id}-opened`} type="date" value={openedOn} onChange={(e) => setOpenedOn(e.target.value)} />
            </div>
            <div className="fld" style={{ margin: 0, minWidth: 140 }}>
              <label className="lbl" htmlFor={`${id}-note`}>
                Note (optional)
              </label>
              <input id={`${id}-note`} value={note} placeholder="e.g. on Hatsa T2" onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="fld" style={{ margin: 0 }}>
              <label className="lbl" htmlFor={`${id}-photo`}>
                Photo of the tape
              </label>
              <input
                id={`${id}-photo`}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void shrinkPhoto(f).then(setPhoto, (err) => setError(err instanceof Error ? err.message : String(err)))
                }}
              />
            </div>
            {photo && <img src={photo} alt="The spool's tape" style={{ height: 40, borderRadius: 4 }} />}
          </>
        )}
        {mode !== 'opened' && (
        <div className="fld" style={{ margin: 0, minWidth: 140 }}>
          <label className="lbl" htmlFor={`${id}-amount`}>
            {mode === 'bought' ? 'How much came in' : 'On the shelf now'}
          </label>
          <BulkQty id={`${id}-amount`} unit={material.unit} value={amount} onChange={setAmount} placeholder="1" />
        </div>
        )}
        {mode === 'bought' && (
          <div className="fld" style={{ margin: 0, minWidth: 120 }}>
            <label className="lbl" htmlFor={`${id}-paid`}>
              What you paid, all in
            </label>
            <input
              id={`${id}-paid`}
              type="number"
              min="0"
              step="0.01"
              value={paid}
              style={{ width: 100 }}
              onChange={(e) => setPaid(e.target.value)}
            />
          </div>
        )}
        <button type="button" className="btn sm primary" disabled={busy || !okAmount || !okPaid} onClick={() => void save()}>
          {busy ? 'Saving…' : mode === 'bought' ? 'Add to the shelf' : mode === 'opened' ? 'Log this spool' : 'Record the count'}
        </button>
      </div>
      {!compact && (
        <div className="hint" style={{ marginTop: 4 }}>
          {mode === 'opened'
            ? `Write #${spoolNo || spoolNext} on a piece of tape on the spool. This doesn't change on hand; it lets Guma flag a spool that was opened and never logged.`
            : mode === 'bought'
            ? 'Logged as a purchase: it adds to on hand and corrects what this material costs you.'
            : `Sets on hand to what you counted. Guma expected ${Math.round(material.onHand).toLocaleString()}${material.unit}; any difference stays on the record.`}
        </div>
      )}
      {error && <div className="err">{error}</div>}
    </div>
  )
}

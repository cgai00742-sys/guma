/**
 * The pop-up when a card is dragged to another stage and something needs
 * saying first (Chach, 22 Dec 2026: "if a phase moves backward that should
 * trigger a reasoning text box", and "pop up boxes so it's obvious what is
 * missing").
 *
 * Back a stage: a written reason, required, kept in Activity with the move.
 * Forward with things still open: what they are, and the person decides.
 * The drop is never refused -- a board that ignores a drag looks broken,
 * and a wrong record has to be fixable.
 */
import { useEffect, useRef, useState } from 'react'

export interface PhaseMove {
  title: string
  from: string
  to: string
  back: boolean
  /** What the stage being left still needs. Empty when moving back. */
  missing: { label: string; fix?: string | null }[]
}

export default function PhaseMoveDialog({
  move,
  onMove,
  onOpen,
  onCancel,
}: {
  move: PhaseMove
  onMove: (note: string) => void
  onOpen: () => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [why, setWhy] = useState('')
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal?.()
    return () => d?.close?.()
  }, [])
  const n = move.missing.length
  return (
    <dialog
      ref={ref}
      aria-labelledby="phase-move-title"
      onCancel={(e) => {
        e.preventDefault()
        onCancel()
      }}
      style={{ width: 'min(520px, 95vw)' }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!move.back) onMove(`Moved with ${n} thing${n === 1 ? '' : 's'} still open: ${move.missing.map((m) => m.label).join('; ')}`)
          else if (why.trim()) onMove(why.trim())
        }}
      >
        <div className="dlg-head">
          <h3 id="phase-move-title">
            {move.back ? `Move back to ${move.to}?` : `${n} thing${n === 1 ? '' : 's'} left before ${move.to}`}
          </h3>
        </div>
        <div className="dlg-body">
          <p style={{ marginTop: 0 }}>
            <b>{move.title}</b> is in {move.from}.
          </p>
          {move.back ? (
            <div className="fld" style={{ marginBottom: 0 }}>
              <label className="lbl" htmlFor="phase-move-why">
                Why is it going back? (required)
              </label>
              <textarea
                id="phase-move-why"
                rows={3}
                autoFocus
                value={why}
                placeholder="A piece needs reprinting, moved by mistake, adding another size…"
                onChange={(e) => setWhy(e.target.value)}
              />
              <div className="hint">Kept in the project’s Activity.</div>
            </div>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {move.missing.map((m) => (
                <li key={m.label} style={{ marginBottom: 6 }}>
                  {m.label}
                  {m.fix && <div className="hint" style={{ marginTop: 0 }}>{m.fix}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn sm ghost" onClick={onCancel}>
            Leave it in {move.from}
          </button>
          {move.back ? (
            <button type="submit" className="btn sm primary" disabled={!why.trim()}>
              Move back
            </button>
          ) : (
            <>
              <button type="submit" className="btn sm">
                Move it anyway
              </button>
              <button type="button" className="btn sm primary" onClick={onOpen}>
                Open the project
              </button>
            </>
          )}
        </div>
      </form>
    </dialog>
  )
}

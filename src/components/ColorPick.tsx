/**
 * The shop's colors as swatch chips (CG, 19 Dec 2026: "a better way for the
 * shelf to identify different colors of pieces and update them more
 * easily"). One list for the whole shop, so Blue is the same Blue on every
 * product and on Etsy. A new color is added right here, and the list is
 * edited right here too: there is no colors page to look after.
 */
import { useState } from 'react'
import { saveColor } from '../lib/data'
import type { ShopColor } from '../lib/data.types'
import { ETSY_COLORS, colorGuess } from '../lib/families'

/** One color as a chip: swatch, name, and an optional count. */
export function ColorChip({
  color,
  count,
  pressed,
  onClick,
  title,
}: {
  /** null: pieces whose color has not been said. */
  color: Pick<ShopColor, 'name' | 'hex'> | null
  count?: number
  pressed?: boolean
  onClick?: () => void
  title?: string
}) {
  const none = color === null
  const cls = `cchip${none ? ' none' : ''}${count === 0 ? ' zero' : ''}`
  const body = (
    <>
      <i style={none ? undefined : { background: color.hex ?? 'transparent' }} />
      {none ? (count !== undefined ? `${count} · color?` : 'No color') : count !== undefined ? `${color.name} ${count}` : color.name}
    </>
  )
  return (
    <button
      type="button"
      className={cls}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={!onClick}
      title={title ?? (none ? 'Color not said yet' : color.name)}
      onClick={onClick}
    >
      {body}
    </button>
  )
}

/**
 * Pick one color from the list, or add one. `onPick` gets the id (null for
 * "no color" when `allowNone`). `onChanged` runs after the list itself
 * changed, so the screen can load it again.
 */
export default function ColorPick({
  shopId,
  colors,
  value,
  onPick,
  onChanged,
  allowNone = false,
  label = 'Color',
}: {
  shopId: string
  colors: ShopColor[]
  value: string | null
  onPick: (colorId: string | null) => void
  onChanged: () => void | Promise<void>
  allowNone?: boolean
  label?: string
}) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = colors.filter((c) => !c.archived)

  return (
    <div role="group" aria-label={label}>
      <div className="cchips">
        {live.map((c) => (
          <ColorChip key={c.id} color={c} pressed={value === c.id} onClick={() => onPick(c.id)} />
        ))}
        {allowNone && <ColorChip color={null} pressed={value === null} onClick={() => onPick(null)} />}
        <button type="button" className="cchip add" onClick={() => { setAdding((v) => !v); setEditing(false) }}>
          + new color
        </button>
        {live.length > 0 && (
          <button type="button" className="linkbtn" style={{ width: 'auto', margin: 0, fontSize: 11 }} onClick={() => { setEditing((v) => !v); setAdding(false) }}>
            {editing ? 'done' : 'edit colors'}
          </button>
        )}
      </div>
      {adding && (
        <NewColor
          shopId={shopId}
          onDone={async (id) => {
            setAdding(false)
            setError(null)
            await onChanged()
            if (id) onPick(id)
          }}
          onError={setError}
        />
      )}
      {editing && (
        <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
          {colors.map((c) => (
            <EditColor key={`${c.id}:${c.name}:${c.hex}:${c.etsy_color}:${c.archived}`} shopId={shopId} color={c} onSaved={onChanged} onError={setError} />
          ))}
          <div className="hint" style={{ margin: 0 }}>
            A new name shows everywhere this color is used. Hidden colors stay on the pieces that have them.
          </div>
        </div>
      )}
      {error && <div className="attn crit" style={{ marginTop: 6, fontSize: 12 }}>{error}</div>}
    </div>
  )
}

function NewColor({ shopId, onDone, onError }: { shopId: string; onDone: (id: string | null) => void; onError: (m: string) => void }) {
  const [name, setName] = useState('')
  const [hex, setHex] = useState<string | null>(null)
  const [etsy, setEtsy] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const guess = colorGuess(name)
  const shownHex = hex ?? guess.hex ?? '#888888'
  const shownEtsy = etsy ?? guess.etsyColor ?? ''
  return (
    <form
      className="cnew"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!name.trim()) return
        setBusy(true)
        try {
          const id = await saveColor(shopId, null, { name, hex: shownHex, etsyColor: shownEtsy || null })
          onDone(id)
        } catch (err) {
          onError(err instanceof Error ? err.message : String(err))
        } finally {
          setBusy(false)
        }
      }}
    >
      <input aria-label="New color name" placeholder="Ocean blue" value={name} maxLength={40} autoFocus onChange={(e) => setName(e.target.value)} style={{ width: 150 }} />
      <input aria-label="Swatch" type="color" value={shownHex} onChange={(e) => setHex(e.target.value)} />
      <select aria-label="Etsy color" value={shownEtsy} onChange={(e) => setEtsy(e.target.value)} title="The color Etsy files it under, for its color filter">
        <option value="">Etsy color…</option>
        {ETSY_COLORS.map((c) => (
          <option key={c} value={c}>{c}</option>
        ))}
      </select>
      <button type="submit" className="btn sm primary" disabled={busy || !name.trim()}>Add</button>
      <button type="button" className="btn sm" onClick={() => onDone(null)}>Cancel</button>
    </form>
  )
}

function EditColor({ shopId, color, onSaved, onError }: { shopId: string; color: ShopColor; onSaved: () => void | Promise<void>; onError: (m: string) => void }) {
  const [name, setName] = useState(color.name)
  const save = async (input: Parameters<typeof saveColor>[2]) => {
    try {
      await saveColor(shopId, color.id, input)
      await onSaved()
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err))
      setName(color.name)
    }
  }
  return (
    <div className="cnew" style={{ marginTop: 0, opacity: color.archived ? 0.6 : 1 }}>
      <input aria-label={`${color.name} name`} value={name} maxLength={40} style={{ width: 150 }} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== color.name && void save({ name })} />
      <input aria-label={`${color.name} swatch`} type="color" value={color.hex ?? '#888888'} onChange={(e) => void save({ hex: e.target.value })} />
      <select aria-label={`${color.name} Etsy color`} value={color.etsy_color ?? ''} onChange={(e) => void save({ etsyColor: e.target.value || null })}>
        <option value="">Etsy color…</option>
        {ETSY_COLORS.map((c) => (
          <option key={c} value={c}>{c}</option>
        ))}
      </select>
      <button type="button" className="btn sm" onClick={() => void save({ archived: !color.archived })}>
        {color.archived ? 'Show' : 'Hide'}
      </button>
    </div>
  )
}

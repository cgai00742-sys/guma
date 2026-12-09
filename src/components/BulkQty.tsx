/**
 * An amount of material typed the way it is bought: kilos of filament,
 * litres of resin. One unit, never a choice.
 *
 * CG, 9 Dec: two 1 kg wood spools went in as "+1 g" -- the form offered g
 * or kg, and a 1 typed against the wrong one priced Wood PLA at $16.90 a
 * gram for every quote after. Spools are sold by the kilo, so that is the
 * only unit asked for, and the grams it becomes are echoed underneath, so
 * a slip (10 for 1.0) shows before it is saved. The database still stores
 * grams (mL): that is the unit the slicer reports and prices are per.
 */
export function bulkUnit(unit: 'g' | 'ml'): 'kg' | 'L' {
  return unit === 'g' ? 'kg' : 'L'
}

/** The typed kilos (litres) as grams (mL); NaN when it is not a number. */
export function toBase(text: string): number {
  return text.trim() === '' ? NaN : Number(text) * 1000
}

export default function BulkQty({
  id,
  unit,
  value,
  onChange,
  placeholder,
  width = 90,
}: {
  id: string
  unit: 'g' | 'ml'
  value: string
  onChange: (text: string) => void
  placeholder?: string
  width?: number
}) {
  const base = toBase(value)
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          id={id}
          type="number"
          min="0"
          step="any"
          inputMode="decimal"
          value={value}
          placeholder={placeholder}
          style={{ width }}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="hint" style={{ margin: 0 }}>
          {bulkUnit(unit)}
        </span>
      </div>
      {Number.isFinite(base) && base > 0 && (
        <div className="hint" style={{ marginTop: 2 }} data-testid={`${id}-echo`}>
          = {Math.round(base).toLocaleString()} {unit}
        </div>
      )}
    </div>
  )
}

/**
 * How big a piece really is, from its outline on the plate (CG, 22 Dec 2026).
 *
 * Names lie: a 1:740k set was filed as 1:900k because of what its file was
 * called. The outline is what the printer was told to print, so its size is
 * right whatever the file or the model is named.
 *
 * `across` is the longest straight line across the piece: one ruler
 * measurement, and the same however the piece was turned on the bed. The
 * box is the smallest rectangle it fits in, for the same reason.
 */

/** Millimetres, to a tenth. */
export interface PieceSize {
  across: number
  /** The smallest rectangle the outline fits in, longer side first. */
  long: number
  short: number
}

type Point = [number, number]

/** The outline's outer corners (Andrew's monotone chain). */
function hull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: Point[]) => {
    const out: Point[] = []
    for (const c of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]]
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) break
        out.pop()
      }
      out.push(c)
    }
    return out.slice(0, -1)
  }
  return [...half(p), ...half(p.reverse())]
}

const tenth = (n: number) => Math.round(n * 10) / 10

/** The size of one outline; null when it is not one. */
export function sizeOfOutline(outline: unknown): PieceSize | null {
  if (!Array.isArray(outline)) return null
  const points = outline.filter((p): p is Point => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
  const h = hull(points)
  if (h.length < 3) return null
  let across = 0
  let box = { long: 0, short: 0, area: Infinity }
  h.forEach((a, i) => {
    for (const b of h) across = Math.max(across, Math.hypot(a[0] - b[0], a[1] - b[1]))
    // The smallest rectangle lies along one side of the hull.
    const b = h[(i + 1) % h.length]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (!len) return
    const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
    const along = h.map((p) => p[0] * ux + p[1] * uy)
    const over = h.map((p) => p[1] * ux - p[0] * uy)
    const w = Math.max(...along) - Math.min(...along)
    const d = Math.max(...over) - Math.min(...over)
    if (w * d < box.area) box = { long: Math.max(w, d), short: Math.min(w, d), area: w * d }
  })
  return { across: tenth(across), long: tenth(box.long), short: tenth(box.short) }
}

const mm = (n: number) => String(n < 20 ? n : Math.round(n))

/** "205 mm across"; "53 to 125 mm across" when copies of one name differ. */
export function sizeWords(sizes: PieceSize[] | undefined): string | null {
  if (!sizes?.length) return null
  const all = sizes.map((s) => s.across)
  const [low, high] = [mm(Math.min(...all)), mm(Math.max(...all))]
  return low === high ? `${high} mm across` : `${low} to ${high} mm across`
}

/** How the size was come by, and the box it fits in, for the tooltip. */
export function sizeTip(sizes: PieceSize[]): string {
  const box = sizes.length === 1 ? `. Fits a ${sizes[0].long} × ${sizes[0].short} mm rectangle` : ''
  return `Measured from the print file, corner to corner${box}.`
}

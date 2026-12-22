/**
 * Each piece's real size, on the project page (Chach, 22 Dec 2026) -- the
 * same words as in Prints to check. The page provides the sizes once; the
 * lists of pieces, some of them deep in the build sheet, say them.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import * as data from '../lib/data'
import type { SliceImportRow } from '../lib/data.types'
import { sizeTip, sizeWords, type PieceSize } from '../lib/pieceSize'
import { plateSizes, type SectionSizes } from '../lib/plateSizes'

const Sizes = createContext<SectionSizes>({})

export function PieceSizesProvider({ shopId, jobId, slices, children }: { shopId: string; jobId: string; slices: SliceImportRow[]; children: ReactNode }) {
  const [sizes, setSizes] = useState<SectionSizes>({})
  const plates = slices.map((s) => s.id).join(',')
  useEffect(() => {
    let live = true
    // A size is a help, not a need: without it the page is as it was.
    plateSizes(shopId, jobId, slices, data, (s) => live && setSizes(s), () => live).catch(() => {})
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, jobId, plates])
  return <Sizes.Provider value={sizes}>{children}</Sizes.Provider>
}

/** "205 mm across", muted, or nothing when the size is not known. */
export function SizeNote({ sizes }: { sizes: PieceSize[] | null | undefined }) {
  const words = sizeWords(sizes ?? undefined)
  if (!words) return null
  return (
    <span className="pmeta" style={{ marginLeft: 8, whiteSpace: 'nowrap' }} title={sizeTip(sizes!)}>
      {words}
    </span>
  )
}

/** The size of a piece on this project, by its lines on its plate. */
export function PieceSizeNote({ sections }: { sections: (string | null)[] }) {
  const known = useContext(Sizes)
  return <SizeNote sizes={sections.flatMap((id) => (id && known[id]) || [])} />
}

/**
 * The sizes of a project's pieces, by their line on the plate. Read from the
 * plate's kept file the first time the project is opened, then remembered.
 */
import type * as Local from './data.local'
import type { SliceImportRow } from './data.types'
import type { PieceSize } from './pieceSize'
import { givesOutlines, pieceSizes } from './sliceImport'
import { unpackFile } from './sliceFile'

/** By slice_sections id. Null: nobody has looked yet. */
export type SectionSizes = Record<string, PieceSize[] | null>

/**
 * Tells `onSizes` what is known at once, then again as each plate is
 * measured. One plate at a time: a kept file is tens of megabytes. `wanted`
 * is asked before each, so leaving the page stops the work.
 */
export async function plateSizes(
  shopId: string,
  jobId: string,
  slices: Pick<SliceImportRow, 'id' | 'fileName' | 'keptBytes' | 'sections'>[],
  api: Pick<typeof Local, 'sectionSizes' | 'saveSectionSizes' | 'sliceFileContent'>,
  onSizes: (s: SectionSizes) => void,
  wanted: () => boolean = () => true,
): Promise<void> {
  let sizes = await api.sectionSizes(shopId, jobId)
  onSizes(sizes)
  for (const s of slices) {
    if (!wanted()) return
    if (!givesOutlines(s.fileName) || s.keptBytes == null || !s.sections.some((x) => sizes[x.id] === null)) continue
    const kept = await api.sliceFileContent(shopId, s.id)
    if (!kept) continue
    // A file that cannot be read is not read again on every visit.
    const read = await unpackFile(kept.content)
      .then((bytes) => pieceSizes(s.fileName, bytes))
      .catch(() => new Map<string, PieceSize[]>())
    const mine = Object.fromEntries(s.sections.map((x) => [x.id, read.get(x.label) ?? []]))
    await api.saveSectionSizes(shopId, mine)
    sizes = { ...sizes, ...mine }
    if (wanted()) onSizes(sizes)
  }
}

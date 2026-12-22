/**
 * What a print is, read from the objects on its plate (CG, 22 Dec 2026).
 *
 * CG opens the 3MF of a print that came out well to keep its settings, and
 * swaps the models. PrusaSlicer goes on naming the G-code after the old
 * project, so "Hawaiʻi_PLATE-PROJECT_1-450k" held a 1:740k plate, and
 * "PuertoRico_HANG-MAGNET" held eight Mariana islands. The objects come from
 * the models themselves, so they are right when the file name is stale.
 *
 * So the plate names a print first, and the file name only when the objects
 * say nothing ("Body1", "Shape-Box"). The project is guessed the same way:
 * from where these pieces went before, then from the plate's own words. A
 * project whose title names one scale is never guessed for a plate at
 * another.
 *
 * Names can be wrong too, so the pieces are also measured (22 Dec 2026): the
 * same piece at 1:740k and at 1:900k differs in size by exactly that much,
 * and a print whose size does not fit its name goes by its size.
 *
 * Pure functions: the screen, the project page and guma-mcp all ask here, so
 * they cannot disagree.
 */
import type { InboxRow } from './data.types'
import { cleanScale, scaleIn, scaleOrder, scalesClash as clash, withScale } from './families'
import { nameFromFile } from './sortParts'

/** Lower case, without accents or ʻokina: "Hawaiʻi", "Hawai’i" and "Hawaii" are one. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ʻʼ‘’'`´]/g, '')
    .toLowerCase()
}

/** Words that say what kind of thing it is, not which. */
const COMMON = new Set(
  ('plate piece pieces part parts set project model print magnet hang wall mount plus top bottom base inch body shape box cube ' +
    'cylinder sphere torus object mesh solid component untitled instance copy sliced scaled down only and the for with island islands ' +
    'archipelago bathytopo petg pla abs asa tpu flex xlis gcode bgcode new test').split(' '),
)

/** The words that tell one thing from another. */
function tellingWords(text: string): string[] {
  const split = text.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
  return [...new Set(fold(split).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d/.test(w) && !COMMON.has(w.replace(/\d+$/, ''))))]
}

const letters = (s: string) => fold(s).replace(/[^a-z0-9]/g, '')
const withoutEnding = (f: string) => f.replace(/\.(gcode\.3mf|bgcode|gcode|3mf)$/i, '')

/** One object's name without the slicer's copy marks. */
const tidy = (label: string) =>
  label
    .replace(/\.(stl|3mf|obj|step|stp)$/i, '')
    .replace(/\s*\(Instance \d+\)$/i, '')
    .trim()

const withoutScale = (s: string) => withScale(s, ' ').replace(/\s+/g, ' ').trim()
const pieceKey = (label: string) => fold(tidy(label)).replace(/\s+/g, ' ')
const shapeKey = (label: string) => fold(withoutScale(tidy(label)))

type Plate = Pick<InboxRow, 'fileName' | 'objects'> & {
  /** The scale the pieces measure, when their names say another or none. */
  measuredScale?: string | null
}

/** The objects whose names mean something. None when the file had no labels
 *  (Guma then names its one object after the file) or only CAD defaults. */
function namedPieces(p: Plate): string[] {
  const stem = letters(withoutEnding(p.fileName))
  const seen = new Map<string, string>()
  for (const o of p.objects ?? []) {
    if (letters(o.label) === stem || !tellingWords(o.label).length) continue
    if (!seen.has(pieceKey(o.label))) seen.set(pieceKey(o.label), tidy(o.label))
  }
  return [...seen.values()]
}

/** The plate's one scale; null when it gives none, or several. */
function scaleOf(pieces: string[]): string | null {
  const all = new Set(pieces.map(scaleIn).filter((s): s is string => !!s))
  return all.size === 1 ? [...all][0] : null
}

export interface PlateName {
  title: string
  /** Whether the objects gave the name, or only the file name could. */
  from: 'plate' | 'file'
  scale: string | null
  /** The scale the file name gives, when the plate is another one. */
  fileScale: string | null
  /** The scale the pieces are named for, when they measure another one. */
  namedScale: string | null
}

/** "1-740k" in a name, written "1:740k". */
const scaleWritten = (s: string) => withScale(s, scaleIn(s) ?? '')

/** What to call a print: "Hawaiʻi PLATE 1:740k", or for several pieces
 *  "Lānaʻi, Oʻahu, Kahoʻolawe +5 · PIECE 1:740k". */
export function plateName(p: Plate): PlateName {
  const pieces = namedPieces(p)
  const inFile = scaleIn(p.fileName)
  if (!pieces.length) return { title: scaleWritten(nameFromFile(p.fileName)), from: 'file', scale: inFile, fileScale: null, namedScale: null }
  const named = scaleOf(pieces)
  const scale = p.measuredScale ?? named
  const fileScale = clash(scale, inFile) ? inFile : null
  const namedScale = clash(scale, named) ? named : null
  const sized = (title: string) => (namedScale ? withScale(title, scale!) : title)
  if (pieces.length === 1) return { title: sized(scaleWritten(pieces[0])), from: 'plate', scale, fileScale, namedScale }
  // The ending every piece shares is said once.
  const split = pieces.map((x) => x.split(/\s+/))
  let tail = 0
  while (split.every((w) => w.length > tail + 1 && w[w.length - 1 - tail] === split[0][split[0].length - 1 - tail])) tail++
  const short = split.map((w) => {
    const own = w.slice(0, w.length - tail).join(' ')
    return own.replace(/\s*\([^)]*\)$/, '') || own
  })
  const shared = tail ? scaleWritten(split[0].slice(-tail).join(' ')) : ''
  const more = short.length - 3
  return {
    title: sized(short.slice(0, 3).map(scaleWritten).join(', ') + (more > 0 ? ` +${more}` : '') + (shared ? ` · ${shared}` : '')),
    from: 'plate',
    scale,
    fileScale,
    namedScale,
  }
}

/** How much two measurements of one piece may differ and still agree. The
 *  real 1:740k, 1:900k and 1:465k islands agree within half a percent. */
const SAME = 0.03
const near = (a: number, b: number) => Math.abs(a - b) <= SAME * Math.max(a, b)

/** What is known of a piece's true size: how far across it would be at 1:1,
 *  and its proportions, which no change of scale alters. */
interface TrueSize {
  across: number
  shape: number
}

/**
 * True sizes learned from approved prints whose pieces name their scale. A
 * print on a project titled for another scale teaches nothing: its name is
 * in doubt. Neither does a piece whose prints disagree with each other
 * (null): Guma cannot tell which of them is named wrongly.
 */
function trueSizes(all: InboxRow[], jobs: GuessJob[]): Map<string, TrueSize | null> {
  const titles = new Map(jobs.map((j) => [j.jobId, j.title]))
  const known = new Map<string, TrueSize | null>()
  for (const r of all) {
    if (r.status !== 'approved' || !r.decision.jobId) continue
    for (const o of r.objects ?? []) {
      const scale = scaleIn(o.label)
      if (!scale || o.sizes?.length !== 1 || !tellingWords(o.label).length || clash(scale, scaleIn(titles.get(r.decision.jobId) ?? ''))) continue
      const size: TrueSize = { across: o.sizes[0].across * scaleOrder(scale), shape: o.sizes[0].short / o.sizes[0].long }
      const had = known.get(shapeKey(o.label))
      if (had === undefined) known.set(shapeKey(o.label), size)
      else if (had && !(near(had.across, size.across) && near(had.shape, size.shape))) known.set(shapeKey(o.label), null)
    }
  }
  return known
}

/** The scale each piece measures, by label, for those Guma knows the true
 *  size of. A piece in agreement with its name gets the name's scale; any
 *  other, the nearest scale the shop uses, or its own to the thousand. */
function measuredScales(p: Plate, known: Map<string, TrueSize | null>, used: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const o of p.objects ?? []) {
    const real = known.get(shapeKey(o.label))
    // Under a centimetre, rounding is too large a share of the size.
    if (!real || o.sizes?.length !== 1 || o.sizes[0].across < 10 || !near(real.shape, o.sizes[0].short / o.sizes[0].long)) continue
    const n = real.across / o.sizes[0].across
    const named = scaleIn(o.label)
    const off = (s: string) => Math.abs(scaleOrder(s) - n) / n
    const closest = [...used].sort((a, b) => off(a) - off(b))[0]
    const step = n >= 1e4 ? 1e3 : 1
    out.set(
      o.label,
      named && near(n, scaleOrder(named)) ? named : closest && off(closest) <= 0.01 ? closest : cleanScale(`1:${Math.round(n / step) * step}`)!,
    )
  }
  return out
}

/** The plate is one size and the project's title says another. `twin` is
 *  that project's name at the plate's size. */
export function wrongScale(p: Plate, projectTitle: string): { plate: string; project: string; twin: string } | null {
  const plate = plateName(p).scale
  const project = scaleIn(projectTitle)
  return clash(plate, project) ? { plate: plate!, project: project!, twin: withScale(projectTitle, plate!) } : null
}

export interface GuessJob {
  jobId: string
  title: string
}

/** A plate whose project is known: a person filed it there. */
export interface FiledPlate extends Plate {
  jobId: string
  at: string
}

export interface ProjectGuess {
  jobId: string | null
  reason: string | null
  /** What to call a project started for this print. */
  newTitle: string
}

/** Prints a person has put on a project, as something to learn from. */
export function filedFrom(rows: InboxRow[]): FiledPlate[] {
  return rows
    .filter((r) => r.status !== 'ignored' && r.decision.jobId)
    .map((r) => ({ fileName: r.fileName, objects: r.objects, jobId: r.decision.jobId!, at: r.endedAt ?? r.createdAt }))
}

/**
 * The project a print probably belongs to, and why -- a guess, shown as one.
 * `jobs` are the open projects; `filed` is what is already on them.
 */
export function guessProject(p: Plate, jobs: GuessJob[], filed: FiledPlate[]): ProjectGuess {
  const pieces = namedPieces(p)
  const { title, scale } = plateName(p)
  const jobOf = new Map(jobs.map((j) => [j.jobId, j]))
  const fits = (j: GuessJob) => !clash(scale, scaleIn(j.title))
  const found = (j: GuessJob, reason: string): ProjectGuess => ({ jobId: j.jobId, reason, newTitle: title })
  const newest = [...filed].filter((f) => jobOf.has(f.jobId)).sort((a, b) => b.at.localeCompare(a.at))

  /** The filed plate sharing the most of these pieces -- half at least. */
  const nearest = (key: (label: string) => string, ok: (j: GuessJob) => boolean) => {
    const mine = new Set(pieces.map(key))
    let best: { job: GuessJob; share: number } | null = null
    for (const f of newest) {
      const job = jobOf.get(f.jobId)!
      if (!mine.size || !ok(job)) continue
      const theirs = new Set(namedPieces(f).map(key))
      const share = [...mine].filter((k) => theirs.has(k)).length / mine.size
      if (share >= 0.5 && share > (best?.share ?? 0)) best = { job, share }
    }
    return best?.job ?? null
  }

  // 1. These same pieces, at this same size, went there before.
  const before = nearest(pieceKey, fits)
  if (before) return found(before, `The same pieces are already on ${before.title}.`)

  // 2. The same file -- unless its objects are not the ones filed then: a
  //    reused 3MF gives a different plate the same name.
  const name = letters(nameFromFile(p.fileName))
  const objectsOf = (x: Plate) => [...new Set((x.objects ?? []).map((o) => pieceKey(o.label)))].sort().join('|')
  const again = newest.find((f) => letters(nameFromFile(f.fileName)) === name && objectsOf(f) === objectsOf(p) && fits(jobOf.get(f.jobId)!))
  if (again) return found(jobOf.get(again.jobId)!, `This file is already a plate on ${jobOf.get(again.jobId)!.title}.`)

  // 3. The same pieces at another size, on a project named for that size:
  //    this print wants that project's twin, made or not.
  const twin = nearest(shapeKey, (j) => clash(scale, scaleIn(j.title)))
  if (twin && scale) {
    const newTitle = withScale(twin.title, scale)
    const made = jobs.find((j) => letters(j.title) === letters(newTitle))
    if (made) return { jobId: made.jobId, reason: `The same pieces as ${twin.title}, at ${scale}.`, newTitle }
    return { jobId: null, reason: `${twin.title} has these pieces, but this plate is ${scale}.`, newTitle }
  }

  // 4. The words of the plate, in one project's title.
  const byWords = (words: string[], from: string): ProjectGuess | null => {
    const scored = jobs.map((j) => ({ j, hit: words.filter((w) => tellingWords(j.title).includes(w)) })).filter((x) => x.hit.length)
    const top = Math.max(0, ...scored.map((x) => x.hit.length))
    const best = scored.filter((x) => x.hit.length === top)
    const sized = scale ? best.filter((x) => scaleIn(x.j.title) === scale) : []
    const one = sized.length === 1 ? sized[0] : best.length === 1 && fits(best[0].j) ? best[0] : null
    return one ? found(one.j, `${from} “${one.hit.join(' ')}”, like ${one.j.title}.`) : null
  }
  // A word has to be on half the pieces: one island of eight does not make
  // the plate that island's.
  const count = new Map<string, number>()
  for (const x of pieces) for (const w of tellingWords(x)) count.set(w, (count.get(w) ?? 0) + 1)
  const shared = [...count].filter(([, n]) => n * 2 >= pieces.length).map(([w]) => w)
  const plateWords = byWords(shared, 'The plate says')
  if (plateWords) return plateWords

  // 5. The only project at this scale.
  const atScale = pieces.length && scale ? jobs.filter((j) => scaleIn(j.title) === scale) : []
  if (atScale.length === 1) return found(atScale[0], `The plate is ${scale}, and so is ${atScale[0].title}.`)

  // 6. The file name, last. Not when that project's own plates carry the
  //    name on their pieces and this one does not: "PuertoRico_HANG-MAGNET"
  //    full of Mariana islands is a reused 3MF.
  const fileWords = tellingWords(nameFromFile(p.fileName))
  const byFile = byWords(fileWords, 'The file name says')
  if (byFile) {
    const title = tellingWords(jobOf.get(byFile.jobId!)!.title)
    const says = (x: string) => tellingWords(x).some((w) => fileWords.includes(w) && title.includes(w))
    const reused = pieces.length > 0 && !pieces.some(says) && newest.some((f) => f.jobId === byFile.jobId && namedPieces(f).some(says))
    if (!reused) return byFile
  }
  return { jobId: null, reason: null, newTitle: title }
}

export interface GuessedRow extends InboxRow {
  /** What to call a project started for this print. */
  newTitle: string
  measuredScale: string | null
  /** Pieces that measure another scale than the rest of the plate or their
   *  own name says, by label: one island of the wrong size in a set. */
  oddSizes: Record<string, string>
}

/** Waiting prints with today's guess in place of the one made when each
 *  arrived: filing one print teaches Guma where its likes go. An earlier
 *  guess stands when there is none now, unless it is the wrong size. A print
 *  already given a project keeps what it had. */
export function withGuesses(all: InboxRow[], jobs: GuessJob[]): GuessedRow[] {
  const known = trueSizes(all, jobs)
  const names = [...jobs.map((j) => j.title), ...all.flatMap((r) => (r.objects ?? []).map((o) => o.label))]
  const used = [...new Set(names.map(scaleIn).filter((s): s is string => !!s))]
  return all
    .filter((r) => r.status === 'new')
    .map((waiting) => {
      const scales = measuredScales(waiting, known, used)
      const one = new Set(scales.values())
      const wrong = [...scales].filter(([label, scale]) => scaleIn(label) !== scale)
      // The whole plate is another size when every piece measured says so,
      // and that is most of them; otherwise it is only those pieces.
      const whole = one.size === 1 && wrong.length === scales.size && wrong.length * 2 >= (waiting.objects?.length ?? 0)
      const r = { ...waiting, measuredScale: whole ? [...one][0] : null, oddSizes: whole ? {} : Object.fromEntries(wrong) }
      const g = guessProject(r, jobs, filedFrom(all.filter((x) => x.id !== r.id)))
      const row = { ...r, newTitle: g.newTitle }
      if (r.decision.jobId) return row
      if (g.jobId) return { ...row, suggestedJobId: g.jobId, suggestReason: g.reason }
      const old = jobs.find((j) => j.jobId === r.suggestedJobId)
      return old && wrongScale(r, old.title) ? { ...row, suggestedJobId: null, suggestReason: null } : row
    })
}

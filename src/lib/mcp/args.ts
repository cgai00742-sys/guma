/**
 * What a model sent, checked against the tool's own schema before the tool
 * runs.
 *
 * The schema was published but never enforced, so a misspelled field was
 * dropped in silence and the call still answered "ok", "12 hours" became
 * NaN, and "false" (a string) counted as yes. A refusal here names every
 * problem at once, in words the model can act on, and nothing is saved.
 */
import type { ShopContext } from '../data.types'
import type { ToolDef } from './tools'

interface Schema {
  type?: string | string[]
  enum?: unknown[]
  format?: string
  minimum?: number
  maximum?: number
  minLength?: number
  items?: Schema
  properties?: Record<string, Schema>
  required?: string[]
}

const isDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s
}

/** One value as the schema wants it. Problems are pushed, never thrown. */
function fit(name: string, s: Schema, v: unknown, problems: string[]): unknown {
  const types = s.type == null ? [] : Array.isArray(s.type) ? s.type : [s.type]
  const bad = (why: string) => {
    problems.push(`${name} ${why}`)
    return v
  }
  if (types.includes('array')) {
    let list: unknown = v
    if (typeof v === 'string') {
      const t = v.trim()
      if (t.startsWith('['))
        try {
          list = JSON.parse(t)
        } catch {
          return bad('is not a readable list.')
        }
      else list = t ? [t] : []
    }
    if (!Array.isArray(list)) return bad('must be a list.')
    return s.items ? list.map((x, i) => fit(`${name}[${i + 1}]`, s.items!, x, problems)) : list
  }
  if (v === null) return types.includes('null') ? null : bad('must not be null.')
  if (types.includes('number')) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
    if (!Number.isFinite(n)) return bad(`must be a plain number, not ${JSON.stringify(v)}.`)
    if (s.minimum != null && n < s.minimum) return bad(`must be at least ${s.minimum}.`)
    if (s.maximum != null && n > s.maximum) return bad(`must be at most ${s.maximum}.`)
    return n
  }
  if (types.includes('integer')) {
    const n = fit(name, { ...s, type: 'number' }, v, problems)
    return typeof n === 'number' && !Number.isInteger(n) ? bad('must be a whole number.') : n
  }
  if (types.includes('boolean')) {
    if (typeof v === 'boolean') return v
    if (v === 'true') return true
    if (v === 'false') return false
    return bad('must be true or false.')
  }
  if (types.includes('object')) {
    if (typeof v !== 'object' || Array.isArray(v)) return bad('must be an object.')
    const out: Record<string, unknown> = { ...(v as object) }
    for (const k of s.required ?? []) if (out[k] == null) problems.push(`${name}.${k} is missing.`)
    for (const [k, p] of Object.entries(s.properties ?? {})) if (out[k] != null) out[k] = fit(`${name}.${k}`, p, out[k], problems)
    return out
  }
  if (types.includes('string')) {
    // An id sent as a number is still that id.
    if (typeof v !== 'string' && typeof v !== 'number') return bad('must be text.')
    const text = String(v)
    if (s.enum && !s.enum.includes(text)) return bad(`must be one of: ${s.enum.join(', ')}.`)
    if (s.minLength && !text.trim()) return bad('is blank.')
    if (s.format === 'date' && !isDay(text)) return bad(`must be a real date written YYYY-MM-DD, not "${text}".`)
    if (s.format === 'date-time' && (!isDay(text.slice(0, 10)) || Number.isNaN(Date.parse(text)))) return bad(`must be a date and time such as 2026-11-24T10:22:00-10:00, not "${text}".`)
    return text
  }
  return v
}

/** The arguments ready for the handler, or every reason they are not. */
export function checkArgs(tool: Pick<ToolDef, 'name' | 'inputSchema'>, args: Record<string, unknown>): Record<string, any> {
  const schema = tool.inputSchema as Schema
  const props = schema.properties ?? {}
  const required = new Set(schema.required ?? [])
  const problems: string[] = []
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    const p = props[k]
    if (!p) {
      problems.push(`there is no "${k}" here. This tool takes: ${Object.keys(props).join(', ') || 'nothing'}.`)
      continue
    }
    if (v === undefined) continue
    const nullable = Array.isArray(p.type) && p.type.includes('null')
    if (!required.has(k)) {
      // Left empty: an optional field, id or date that says nothing.
      const blank = typeof v === 'string' && !v.trim() && (p.format != null || p.enum != null || /_id$/.test(k) || p.type === 'number' || p.type === 'integer')
      if (v === null || blank) {
        out[k] = null
        continue
      }
    } else if (v === null && !nullable) continue
    out[k] = fit(k, p, v, problems)
  }
  for (const k of required) if (!(k in out)) problems.push(`${k} is missing.`)
  if (problems.length) throw new Error(`Nothing done. ${tool.name}:\n- ${problems.join('\n- ')}`)
  return out
}

/** Check, run, and put a database refusal into words. */
export async function runTool(tool: ToolDef, args: Record<string, unknown> | null | undefined, ctx: ShopContext): Promise<unknown> {
  const clean = checkArgs(tool, args ?? {})
  try {
    return await tool.handler(clean, ctx)
  } catch (e) {
    if (e instanceof Error && /FOREIGN KEY constraint/i.test(e.message)) {
      const ids = Object.keys(clean).filter((k) => /_id$/.test(k) && clean[k])
      throw new Error(`Guma has nothing with one of the ids given (${ids.join(', ')}). Read them again with the tool that lists them.`)
    }
    throw e
  }
}

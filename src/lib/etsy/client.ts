/**
 * Etsy's Open API v3, as Guma talks to it.
 *
 * One client for both places that talk to Etsy -- the MCP server (drafts)
 * and the app (Connect, Publish) -- with everything that touches the outside
 * world passed in: fetch, the secret store, the clock and the wait. That is
 * what lets the tests run token refresh and rate-limit backoff with no
 * network and no Keychain.
 *
 * Checked against developer.etsy.com and its OpenAPI 3.0.0 spec (16 Dec 2026):
 *
 *   x-api-key      "<keystring>:<shared_secret>" on EVERY request
 *   Authorization  "Bearer <user_id>.<token>" -- the token Etsy hands back
 *                  already carries the user id prefix
 *   access token   3600 s; refresh token about 90 days
 *   refresh        POST https://api.etsy.com/v3/public/oauth/token, form:
 *                  grant_type=refresh_token, client_id, refresh_token
 *   429            retry-after (seconds); Etsy recommends exponential backoff
 *   errors         {"error": "..."}, passed to the caller word for word
 *
 * SECRETS never appear in an error, a log line or a result: every message
 * that leaves this file goes through redact(), which knows the current
 * keystring, shared secret and tokens.
 */

export const ETSY_API = 'https://api.etsy.com/v3/application'
export const ETSY_TOKEN_URL = 'https://api.etsy.com/v3/public/oauth/token'
export const ETSY_AUTHORIZE_URL = 'https://www.etsy.com/oauth/connect'
/** listings_d is left out on purpose: nothing in Guma may delete a listing. */
export const ETSY_SCOPES = ['listings_r', 'listings_w', 'shops_r', 'shops_w'] as const

/** The Keychain items, by name. Values are JSON. */
export type SecretName = 'api_key' | 'tokens'

export interface SecretStore {
  get(name: SecretName): Promise<string | null>
  set(name: SecretName, value: string): Promise<void>
  remove(name: SecretName): Promise<void>
}

export interface ApiKey {
  keystring: string
  shared_secret: string
}

export interface Tokens {
  access_token: string
  refresh_token: string
  /** ms since epoch */
  expires_at: number
  refresh_expires_at: number
}

export const SIGN_IN_NEEDED = 'Etsy sign-in needed'

/** Thrown when there is no usable token and a person has to sign in again. */
export class EtsySignInNeeded extends Error {
  constructor(why?: string) {
    super(why ? `${SIGN_IN_NEEDED}: ${why}` : SIGN_IN_NEEDED)
    this.name = 'EtsySignInNeeded'
  }
}

/** Etsy said no. `message` carries Etsy's own words. */
export class EtsyError extends Error {
  readonly status: number
  readonly etsyMessage: string
  constructor(status: number, etsyMessage: string) {
    super(`Etsy ${status}: ${etsyMessage}`)
    this.name = 'EtsyError'
    this.status = status
    this.etsyMessage = etsyMessage
  }
}

/** Replace every known secret in a piece of text. */
export function redact(text: string, secrets: (string | null | undefined)[]): string {
  let out = text
  for (const s of secrets) {
    if (!s || s.length < 6) continue
    out = out.split(s).join('[redacted]')
    // A bearer token without its "<user_id>." prefix is still the token.
    const dot = s.indexOf('.')
    if (dot > 0 && s.length - dot > 8) out = out.split(s.slice(dot + 1)).join('[redacted]')
  }
  return out
}

export interface ClientDeps {
  fetch: typeof fetch
  secrets: SecretStore
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Called after a refresh, so the app can show the new expiry. */
  onTokens?: (t: Tokens) => void | Promise<void>
  /** How many times a 429 is retried before giving up. */
  maxRetries?: number
}

export interface RequestOpts {
  query?: Record<string, string | number | undefined>
  form?: URLSearchParams
  json?: unknown
  multipart?: FormData
  /** false for the few endpoints that need only the API key. */
  auth?: boolean
}

const REFRESH_EARLY_MS = 60_000
/** The longest one 429 is waited out; past it, the caller hears about it. */
const MAX_WAIT_MS = 60_000

/**
 * Refreshes under way, by refresh token. Etsy hands out a new refresh token
 * each time, so calls that notice an expired token together (syncShop makes
 * three at once) must share one refresh.
 */
const refreshing = new Map<string, Promise<Tokens>>()

export function parseTokens(raw: string | null): Tokens | null {
  if (!raw) return null
  try {
    const t = JSON.parse(raw)
    return t && typeof t.access_token === 'string' && typeof t.refresh_token === 'string' ? t : null
  } catch {
    return null
  }
}

export function parseApiKey(raw: string | null): ApiKey | null {
  if (!raw) return null
  try {
    const k = JSON.parse(raw)
    return k && k.keystring && k.shared_secret ? k : null
  } catch {
    return null
  }
}

/** Etsy's own words from an error body, or the body itself. */
async function etsyWords(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  try {
    const j = JSON.parse(text)
    const msg = j?.error_description ?? j?.error ?? j?.message
    if (msg) return typeof msg === 'string' ? msg : JSON.stringify(msg)
  } catch {
    /* not JSON */
  }
  return text.trim() || res.statusText || 'no message'
}

/** Turn a token response into what is stored. */
export function tokensFrom(body: { access_token: string; refresh_token: string; expires_in: number }, now: number): Tokens {
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expires_at: now + Number(body.expires_in || 3600) * 1000,
    refresh_expires_at: now + 90 * 24 * 3600 * 1000,
  }
}

export function createEtsyClient(deps: ClientDeps) {
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const maxRetries = deps.maxRetries ?? 4
  let known: (string | null | undefined)[] = []

  const remember = (k: ApiKey | null, t: Tokens | null) => {
    known = [k?.keystring, k?.shared_secret, t?.access_token, t?.refresh_token]
  }
  const clean = (e: unknown): Error => {
    if (e instanceof EtsyError) return new EtsyError(e.status, redact(e.etsyMessage, known))
    if (e instanceof EtsySignInNeeded) return new EtsySignInNeeded(redact(e.message.replace(/^Etsy sign-in needed:? ?/, ''), known) || undefined)
    return new Error(redact(e instanceof Error ? e.message : String(e), known))
  }

  async function apiKey(): Promise<ApiKey> {
    const k = parseApiKey(await deps.secrets.get('api_key'))
    if (!k) throw new EtsySignInNeeded('no Etsy keystring and shared secret are saved. Add them in Guma → Settings → Etsy.')
    return k
  }

  /**
   * A new pair of tokens in place of `t`. The app and Claude's tools are two
   * programs sharing one sign-in, so the other may have refreshed already:
   * what is stored is read again before, and after a refusal.
   */
  async function refresh(k: ApiKey, t: Tokens): Promise<Tokens> {
    const newer = async () => {
      const s = parseTokens(await deps.secrets.get('tokens'))
      return s && s.access_token !== t.access_token && s.expires_at - REFRESH_EARLY_MS > now() ? s : null
    }
    let next = await newer()
    if (!next) {
      let run = refreshing.get(t.refresh_token)
      if (!run) {
        run = swap(k, t).finally(() => refreshing.delete(t.refresh_token))
        refreshing.set(t.refresh_token, run)
      }
      try {
        next = await run
      } catch (e) {
        next = e instanceof EtsySignInNeeded ? await newer() : null
        if (!next) throw e
      }
    }
    remember(k, next)
    return next
  }

  /** Swap the refresh token for a new pair. Etsy refusing means sign in again. */
  async function swap(k: ApiKey, t: Tokens): Promise<Tokens> {
    if (t.refresh_expires_at && t.refresh_expires_at <= now()) throw new EtsySignInNeeded('the refresh token has expired.')
    let res: Response
    try {
      res = await deps.fetch(ETSY_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-api-key': `${k.keystring}:${k.shared_secret}` },
        body: new URLSearchParams({ grant_type: 'refresh_token', client_id: k.keystring, refresh_token: t.refresh_token }).toString(),
      })
    } catch (e) {
      // Not a sign-in problem: the tokens are still good once online.
      throw new Error(`Could not reach Etsy (${e instanceof Error ? e.message : String(e)}). Check the internet connection and try again.`)
    }
    if (res.status === 429 || res.status >= 500) throw new EtsyError(res.status, await etsyWords(res))
    if (!res.ok) throw new EtsySignInNeeded(`refreshing the token failed: Etsy ${res.status}: ${await etsyWords(res)}`)
    const next = tokensFrom(await res.json(), now())
    await deps.secrets.set('tokens', JSON.stringify(next))
    remember(k, next)
    // Showing the new expiry must not fail the call the refresh was for.
    try {
      await deps.onTokens?.(next)
    } catch {
      /* the tokens are saved; only the date on screen is behind */
    }
    return next
  }

  async function tokens(k: ApiKey): Promise<Tokens> {
    const t = parseTokens(await deps.secrets.get('tokens'))
    if (!t) throw new EtsySignInNeeded()
    remember(k, t)
    return t.expires_at - REFRESH_EARLY_MS <= now() ? refresh(k, t) : t
  }

  async function request<T = any>(method: string, path: string, opts: RequestOpts = {}): Promise<T> {
    try {
      const url = new URL(path.startsWith('http') ? path : ETSY_API + path)
      // The key and the token go to Etsy and nowhere else.
      if (url.origin !== new URL(ETSY_API).origin) throw new Error(`Guma only sends Etsy calls to ${new URL(ETSY_API).host}.`)
      const k = await apiKey()
      remember(k, null)
      let t = opts.auth === false ? null : await tokens(k)
      for (const [q, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(q, String(v))

      let refreshed = false
      for (let attempt = 0; ; attempt++) {
        const headers: Record<string, string> = { 'x-api-key': `${k.keystring}:${k.shared_secret}` }
        if (t) headers.authorization = `Bearer ${t.access_token}`
        let body: BodyInit | undefined
        if (opts.form) {
          headers['content-type'] = 'application/x-www-form-urlencoded'
          body = opts.form.toString()
        } else if (opts.json !== undefined) {
          headers['content-type'] = 'application/json'
          body = JSON.stringify(opts.json)
        } else if (opts.multipart) body = opts.multipart

        const res = await deps.fetch(url.toString(), { method, headers, body })
        if (res.status === 429 && attempt < maxRetries) {
          const after = Number(res.headers.get('retry-after'))
          const wait = Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt
          // A used-up daily limit asks for hours. Say so rather than hang.
          if (wait > MAX_WAIT_MS) throw new EtsyError(429, `${await etsyWords(res)} (Etsy asks to wait ${Math.ceil(wait / 60_000)} minutes)`)
          await sleep(wait)
          continue
        }
        // A token Etsy no longer accepts, though the clock said it was fine:
        // refresh once and try again.
        if (res.status === 401 && t && !refreshed) {
          refreshed = true
          t = await refresh(k, t)
          continue
        }
        if (!res.ok) throw new EtsyError(res.status, await etsyWords(res))
        if (res.status === 204) return undefined as T
        const text = await res.text()
        return (text ? JSON.parse(text) : undefined) as T
      }
    } catch (e) {
      throw clean(e)
    }
  }

  return {
    request,
    /** Has a key and a token been saved? Does not call Etsy. */
    async stored(): Promise<{ apiKey: boolean; signedIn: boolean; expiresAt: number | null; refreshExpiresAt: number | null }> {
      const t = parseTokens(await deps.secrets.get('tokens'))
      return {
        apiKey: !!parseApiKey(await deps.secrets.get('api_key')),
        signedIn: !!t,
        expiresAt: t?.expires_at ?? null,
        refreshExpiresAt: t?.refresh_expires_at ?? null,
      }
    },
    redact: (s: string) => redact(s, known),
  }
}

export type EtsyClient = ReturnType<typeof createEtsyClient>

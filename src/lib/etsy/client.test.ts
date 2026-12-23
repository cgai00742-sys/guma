import { describe, expect, it } from 'vitest'
import { createEtsyClient, EtsyError, EtsySignInNeeded, redact, SIGN_IN_NEEDED, type SecretName, type SecretStore, type Tokens } from './client'
import { authorizeUrl, pkce, readCallback } from './oauth'

const KEY = { keystring: 'ks1234567890', shared_secret: 'ss0987654321' }
const NOW = 1_800_000_000_000

function memStore(tokens: Tokens | null): SecretStore & { data: Map<SecretName, string> } {
  const data = new Map<SecretName, string>([['api_key', JSON.stringify(KEY)]])
  if (tokens) data.set('tokens', JSON.stringify(tokens))
  return {
    data,
    async get(n) {
      return data.get(n) ?? null
    },
    async set(n, v) {
      data.set(n, v)
    },
    async remove(n) {
      data.delete(n)
    },
  }
}

type Call = { url: string; init: RequestInit }
function fakeFetch(responses: (Response | ((c: Call) => Response))[]) {
  const calls: Call[] = []
  const f = (async (url: string, init: RequestInit) => {
    const c = { url: String(url), init }
    calls.push(c)
    const r = responses.shift()
    if (!r) throw new Error('unexpected call ' + url)
    return typeof r === 'function' ? r(c) : r
  }) as unknown as typeof fetch
  return { f, calls }
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const fresh: Tokens = { access_token: '777.accessAAAAAAAA', refresh_token: '777.refreshBBBBBBBB', expires_at: NOW + 3_600_000, refresh_expires_at: NOW + 80 * 86_400_000 }

describe('every request', () => {
  it('sends x-api-key as keystring:shared_secret and the bearer token', async () => {
    const { f, calls } = fakeFetch([json(200, { user_id: 777, shop_id: 42 })])
    const c = createEtsyClient({ fetch: f, secrets: memStore(fresh), now: () => NOW })
    expect(await c.request('GET', '/users/me')).toEqual({ user_id: 777, shop_id: 42 })
    const h = calls[0]!.init.headers as Record<string, string>
    expect(calls[0]!.url).toBe('https://api.etsy.com/v3/application/users/me')
    expect(h['x-api-key']).toBe('ks1234567890:ss0987654321')
    expect(h.authorization).toBe('Bearer 777.accessAAAAAAAA')
  })
})

describe('token refresh', () => {
  it('refreshes an access token about to expire, before the call, and stores the new pair', async () => {
    const store = memStore({ ...fresh, expires_at: NOW + 10_000 })
    const seen: Tokens[] = []
    const { f, calls } = fakeFetch([
      json(200, { access_token: '777.newAccessCCCCCC', refresh_token: '777.newRefreshDDDD', expires_in: 3600, token_type: 'Bearer' }),
      json(200, { ok: true }),
    ])
    const c = createEtsyClient({ fetch: f, secrets: store, now: () => NOW, onTokens: (t) => void seen.push(t) })
    await c.request('GET', '/users/me')
    expect(calls[0]!.url).toBe('https://api.etsy.com/v3/public/oauth/token')
    const body = new URLSearchParams(String(calls[0]!.init.body))
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('client_id')).toBe('ks1234567890')
    expect(body.get('refresh_token')).toBe('777.refreshBBBBBBBB')
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer 777.newAccessCCCCCC')
    expect(JSON.parse(store.data.get('tokens')!).access_token).toBe('777.newAccessCCCCCC')
    expect(seen[0]!.expires_at).toBe(NOW + 3_600_000)
  })

  it('refreshes once and retries when Etsy rejects a token the clock thought was fine', async () => {
    const { f, calls } = fakeFetch([
      json(401, { error: 'invalid_token' }),
      json(200, { access_token: '777.newAccessCCCCCC', refresh_token: '777.newRefreshDDDD', expires_in: 3600 }),
      json(200, { ok: 1 }),
    ])
    const c = createEtsyClient({ fetch: f, secrets: memStore(fresh), now: () => NOW })
    expect(await c.request('GET', '/users/me')).toEqual({ ok: 1 })
    expect(calls).toHaveLength(3)
  })

  it('says plainly "Etsy sign-in needed" when the refresh fails, without the token in the message', async () => {
    const { f } = fakeFetch([json(400, { error: 'invalid_grant', error_description: 'refresh 777.refreshBBBBBBBB is revoked' })])
    const c = createEtsyClient({ fetch: f, secrets: memStore({ ...fresh, expires_at: NOW - 1 }), now: () => NOW })
    const e = await c.request('GET', '/users/me').catch((x) => x)
    expect(e).toBeInstanceOf(EtsySignInNeeded)
    expect(e.message.startsWith(SIGN_IN_NEEDED)).toBe(true)
    expect(e.message).not.toContain('refreshBBBBBBBB')
  })

  const pair = (n: string) => json(200, { access_token: `777.access${n}`, refresh_token: `777.refresh${n}`, expires_in: 3600 })

  it('calls made together share one refresh, since the old refresh token stops working', async () => {
    const { f, calls } = fakeFetch([pair('CCCCCC'), json(200, {}), json(200, {}), json(200, {})])
    const c = createEtsyClient({ fetch: f, secrets: memStore({ ...fresh, expires_at: NOW }), now: () => NOW })
    await Promise.all([c.request('GET', '/a'), c.request('GET', '/b'), c.request('GET', '/c')])
    expect(calls.filter((x) => x.url.endsWith('/oauth/token'))).toHaveLength(1)
  })

  it('uses the pair the other program already fetched, before or after being refused', async () => {
    const newer = { ...fresh, access_token: '777.accessDDDDDDDD', refresh_token: '777.refreshDDDDDDDD' }
    const store = memStore(fresh)
    const { f, calls } = fakeFetch([
      () => {
        store.data.set('tokens', JSON.stringify(newer))
        return json(401, { error: 'invalid_token' })
      },
      json(200, { ok: true }),
    ])
    const c = createEtsyClient({ fetch: f, secrets: store, now: () => NOW })
    expect(await c.request('GET', '/users/me')).toEqual({ ok: true })
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer 777.accessDDDDDDDD')

    const late = memStore({ ...fresh, expires_at: NOW })
    const g = fakeFetch([
      () => {
        late.data.set('tokens', JSON.stringify(newer))
        return json(400, { error: 'invalid_grant' })
      },
      json(200, { ok: true }),
    ])
    expect(await createEtsyClient({ fetch: g.f, secrets: late, now: () => NOW }).request('GET', '/users/me')).toEqual({ ok: true })
  })

  it('being offline is not a reason to sign in again', async () => {
    const f = (async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    const c = createEtsyClient({ fetch: f, secrets: memStore({ ...fresh, expires_at: NOW }), now: () => NOW })
    const e = await c.request('GET', '/users/me').catch((x) => x)
    expect(e.message).toMatch(/Could not reach Etsy/)
    expect(e.message).not.toMatch(SIGN_IN_NEEDED)
  })

  it('never sends the key or the token anywhere but Etsy, and does not wait out an hours-long limit', async () => {
    const away = fakeFetch([])
    await expect(createEtsyClient({ fetch: away.f, secrets: memStore(fresh), now: () => NOW }).request('GET', 'https://example.com/x')).rejects.toThrow(/only sends/)
    expect(away.calls).toHaveLength(0)
    const slept: number[] = []
    const day = fakeFetch([json(429, { error: 'daily limit' }, { 'retry-after': '7200' })])
    const c = createEtsyClient({ fetch: day.f, secrets: memStore(fresh), now: () => NOW, sleep: async (ms) => void slept.push(ms) })
    await expect(c.request('GET', '/x')).rejects.toThrow(/daily limit.*120 minutes/)
    expect(slept).toEqual([])
  })

  it('asks for sign-in when there are no tokens or the refresh token has run out', async () => {
    const { f, calls } = fakeFetch([])
    const none = createEtsyClient({ fetch: f, secrets: memStore(null), now: () => NOW })
    await expect(none.request('GET', '/users/me')).rejects.toThrow(SIGN_IN_NEEDED)
    const old = createEtsyClient({ fetch: f, secrets: memStore({ ...fresh, expires_at: NOW - 1, refresh_expires_at: NOW - 1 }), now: () => NOW })
    await expect(old.request('GET', '/users/me')).rejects.toThrow(/refresh token has expired/)
    expect(calls).toHaveLength(0)
  })
})

describe('rate limits', () => {
  it('waits retry-after on a 429 and tries again', async () => {
    const waits: number[] = []
    const { f, calls } = fakeFetch([json(429, { error: 'slow down' }, { 'retry-after': '2' }), json(429, {}), json(200, { ok: 1 })])
    const c = createEtsyClient({ fetch: f, secrets: memStore(fresh), now: () => NOW, sleep: async (ms) => void waits.push(ms) })
    expect(await c.request('GET', '/users/me')).toEqual({ ok: 1 })
    expect(waits).toEqual([2000, 2000])
    expect(calls).toHaveLength(3)
  })
  it('gives up after the retries and passes Etsy\'s words on', async () => {
    const { f } = fakeFetch([json(429, {}), json(429, {}), json(429, { error: 'Rate limit exceeded' })])
    const c = createEtsyClient({ fetch: f, secrets: memStore(fresh), now: () => NOW, sleep: async () => {}, maxRetries: 2 })
    await expect(c.request('GET', '/x')).rejects.toThrow('Etsy 429: Rate limit exceeded')
  })
})

describe('errors and secrets', () => {
  it('surfaces Etsy\'s error message verbatim', async () => {
    const { f } = fakeFetch([json(400, { error: 'Invalid taxonomy_id: 9999999' })])
    const c = createEtsyClient({ fetch: f, secrets: memStore(fresh), now: () => NOW })
    const e = await c.request('POST', '/shops/1/listings').catch((x) => x)
    expect(e).toBeInstanceOf(EtsyError)
    expect(e.message).toBe('Etsy 400: Invalid taxonomy_id: 9999999')
  })
  it('redacts the keystring, shared secret and tokens from anything that leaves the client', async () => {
    const { f } = fakeFetch([json(403, { error: 'key ks1234567890 with secret ss0987654321 and token accessAAAAAAAA refused' })])
    const c = createEtsyClient({ fetch: f, secrets: memStore(fresh), now: () => NOW })
    const e = await c.request('GET', '/x').catch((x) => x)
    expect(e.message).not.toMatch(/ks1234567890|ss0987654321|accessAAAAAAAA/)
    expect(e.message).toContain('[redacted]')
    expect(redact('Bearer 777.accessAAAAAAAA', ['777.accessAAAAAAAA'])).toBe('Bearer [redacted]')
  })
  it('never asks Etsy to delete anything: the scopes leave out listings_d', async () => {
    const { challenge } = await pkce()
    const u = new URL(authorizeUrl({ clientId: 'ks', state: 's1', challenge }))
    expect(u.searchParams.get('scope')).toBe('listings_r listings_w shops_r shops_w')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('response_type')).toBe('code')
  })
})

describe('PKCE', () => {
  it('makes an S256 challenge of the verifier', async () => {
    const { verifier, challenge } = await pkce()
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
    expect(challenge).toBe(Buffer.from(digest).toString('base64url'))
  })
  it('refuses a callback whose state does not match', () => {
    expect(() => readCallback('?code=abc&state=other', 'mine')).toThrow(/did not match/)
    expect(readCallback('code=abc&state=mine', 'mine')).toBe('abc')
    expect(() => readCallback('?error=access_denied', 'mine')).toThrow(/access_denied/)
  })
})

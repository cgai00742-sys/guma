/**
 * Signing in to Etsy: OAuth 2.0 authorization code with PKCE (S256), the
 * only flow Etsy's v3 API offers (developer.etsy.com/documentation/
 * essentials/authentication).
 *
 * The redirect goes to a listener Guma opens on this Mac only while a
 * sign-in is waiting (src-tauri/src/etsy.rs). Etsy matches the redirect URI
 * exactly, so the same string must be registered on the app's page at
 * etsy.com/developers/your-apps.
 *
 * Etsy's docs say a redirect URI must start with https://; its own
 * quickstart uses http://localhost:3003. Which one Etsy enforces for a
 * desktop app was not verifiable from the docs (16 Dec 2026).
 */
import { ETSY_AUTHORIZE_URL, ETSY_SCOPES, ETSY_TOKEN_URL, tokensFrom, type ApiKey, type Tokens } from './client'

export const CALLBACK_PORT = 47615
export const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}/etsy/callback`

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function randomString(bytes = 32): string {
  const a = new Uint8Array(bytes)
  crypto.getRandomValues(a)
  return b64url(a)
}

/** RFC 7636: verifier of 43-128 characters, challenge = BASE64URL(SHA256(verifier)). */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomString(48)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: b64url(new Uint8Array(digest)) }
}

export function authorizeUrl(a: { clientId: string; state: string; challenge: string; redirectUri?: string }): string {
  const u = new URL(ETSY_AUTHORIZE_URL)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', a.clientId)
  u.searchParams.set('redirect_uri', a.redirectUri ?? REDIRECT_URI)
  u.searchParams.set('scope', ETSY_SCOPES.join(' '))
  u.searchParams.set('state', a.state)
  u.searchParams.set('code_challenge', a.challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  return u.toString()
}

/** What came back to the listener: "?code=...&state=..." or an error. */
export function readCallback(query: string, expectedState: string): string {
  const q = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
  if (q.get('error')) throw new Error(`Etsy did not sign in: ${q.get('error_description') ?? q.get('error')}`)
  if (q.get('state') !== expectedState) throw new Error('The sign-in answer did not match the request (state). Try Connect Etsy again.')
  const code = q.get('code')
  if (!code) throw new Error('Etsy sent no authorization code.')
  return code
}

export async function exchangeCode(
  f: typeof fetch,
  key: ApiKey,
  code: string,
  verifier: string,
  now = Date.now(),
  redirectUri = REDIRECT_URI,
): Promise<Tokens> {
  const res = await f(ETSY_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-api-key': `${key.keystring}:${key.shared_secret}` },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: key.keystring,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }).toString(),
  })
  const text = await res.text()
  if (!res.ok) {
    let words = text
    try {
      const j = JSON.parse(text)
      words = j.error_description ?? j.error ?? text
    } catch {
      /* raw */
    }
    throw new Error(`Etsy ${res.status}: ${words}`)
  }
  return tokensFrom(JSON.parse(text), now)
}

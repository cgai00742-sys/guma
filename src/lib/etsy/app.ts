/**
 * Etsy from inside the desktop app: Connect, status, Disconnect, Publish.
 *
 * Secrets go through src-tauri/src/etsy.rs to the Keychain; HTTP goes
 * through Tauri's HTTP plugin (the webview's own fetch is blocked by CORS on
 * api.etsy.com), scoped in capabilities to Etsy's two hosts. The Etsy work
 * itself is the shared code in client.ts and listings.ts, the same the MCP
 * server runs.
 */
import { invoke } from '@tauri-apps/api/core'
import * as data from '../data'
import { createEtsyClient, parseApiKey, redact, type SecretName, type SecretStore, type Tokens } from './client'
import * as listings from './listings'
import { authorizeUrl, exchangeCode, pkce, randomString, readCallback } from './oauth'

export const appSecrets: SecretStore = {
  get: async (name: SecretName) => ((await invoke('etsy_secret_get', { name })) as string | null) ?? null,
  set: async (name: SecretName, value: string) => void (await invoke('etsy_secret_set', { name, value })),
  remove: async (name: SecretName) => void (await invoke('etsy_secret_delete', { name })),
}

async function httpFetch(): Promise<typeof fetch> {
  const { fetch } = await import('@tauri-apps/plugin-http')
  return fetch as unknown as typeof fetch
}

async function saveExpiry(shopId: string, t: Tokens) {
  await data.saveEtsyConnection(shopId, {
    token_expires_at: new Date(t.expires_at).toISOString(),
    refresh_expires_at: new Date(t.refresh_expires_at).toISOString(),
  })
}

export async function appClient(shopId: string) {
  return createEtsyClient({ fetch: await httpFetch(), secrets: appSecrets, onTokens: (t) => saveExpiry(shopId, t) })
}

export async function appDeps(shopId: string): Promise<listings.Deps> {
  return { client: await appClient(shopId), data: data as unknown as listings.Data, shopId }
}

/** Typed in by the person in Settings; straight to the Keychain. */
export async function saveApiKey(keystring: string, sharedSecret: string): Promise<void> {
  const k = keystring.trim()
  const s = sharedSecret.trim()
  if (!k || !s) throw new Error('Both the keystring and the shared secret are needed.')
  await appSecrets.set('api_key', JSON.stringify({ keystring: k, shared_secret: s }))
}

export async function hasApiKey(): Promise<boolean> {
  return !!parseApiKey(await appSecrets.get('api_key'))
}

/**
 * The whole sign-in: open Etsy in the browser, hear the redirect, swap the
 * code for tokens, then read the shop and its profiles.
 */
export async function connect(shopId: string): Promise<void> {
  const key = parseApiKey(await appSecrets.get('api_key'))
  if (!key) throw new Error('Save the Etsy keystring and shared secret first.')
  const { verifier, challenge } = await pkce()
  const state = randomString(16)
  const waiting = invoke<string>('etsy_wait_callback', { timeoutSecs: 300 })
  await invoke('etsy_open_authorize', { url: authorizeUrl({ clientId: key.keystring, state, challenge }) })
  const code = readCallback(await waiting, state)
  let tokens: Tokens
  try {
    tokens = await exchangeCode(await httpFetch(), key, code, verifier)
  } catch (e) {
    throw new Error(redact(e instanceof Error ? e.message : String(e), [key.keystring, key.shared_secret]))
  }
  await appSecrets.set('tokens', JSON.stringify(tokens))
  await saveExpiry(shopId, tokens)
  await data.saveEtsyConnection(shopId, { connected_at: new Date().toISOString() })
  await listings.syncShop(await appDeps(shopId))
}

/** Read the shop's profiles again. */
export async function resync(shopId: string) {
  return listings.syncShop(await appDeps(shopId))
}

/**
 * Forget the sign-in on this Mac: tokens out of the Keychain, the cached
 * shop out of the database. The keystring stays unless `everything`.
 * Revoking Guma's access on Etsy itself is done on etsy.com (README).
 */
export async function disconnect(shopId: string, everything = false): Promise<void> {
  await appSecrets.remove('tokens')
  if (everything) await appSecrets.remove('api_key')
  await data.clearEtsyConnection(shopId)
}

export async function status(shopId: string) {
  const client = await appClient(shopId)
  const stored = await client.stored()
  const conn = await data.loadEtsyConnection(shopId)
  return { ...stored, conn }
}

/** The Publish button. Nothing else in Guma calls this. */
export async function publishFromApp(shopId: string, productId: string) {
  return listings.publish(await appDeps(shopId), productId)
}

export async function readBack(shopId: string, productId: string) {
  return listings.getListing(await appDeps(shopId), productId)
}

/**
 * The Etsy secrets in the macOS Keychain, from Node (the MCP server).
 *
 * Both sides -- this file and the app's src-tauri/src/etsy.rs -- go through
 * Apple's own /usr/bin/security. That matters: a Keychain item trusts the
 * program that created it, so if both sides use the same program neither
 * one triggers a "wants to use your confidential information" prompt, and a
 * rebuilt app (tauri dev rebuilds on every Rust change) is not a stranger.
 *
 * Secrets are written through `security -i`, with the command on stdin,
 * never as an argument, so they never show in a process list. Values are
 * base64 so no quoting can break them.
 */
import { spawn } from 'node:child_process'
import type { SecretName, SecretStore } from './client'

export const KEYCHAIN_SERVICE = 'house.guma.app.etsy'
const SECURITY = '/usr/bin/security'

function run(args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(SECURITY, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (b) => (out += b))
    p.stderr.on('data', (b) => (err += b))
    p.on('error', reject)
    p.on('close', (code) => resolve({ code: code ?? 1, out, err }))
    p.stdin.end(stdin ?? '')
  })
}

export function keychainStore(service = KEYCHAIN_SERVICE): SecretStore {
  if (process.platform !== 'darwin') {
    return {
      async get() {
        return null
      },
      async set() {
        throw new Error('Etsy secrets are kept in the macOS Keychain; this computer is not a Mac.')
      },
      async remove() {},
    }
  }
  return {
    async get(name: SecretName) {
      const r = await run(['find-generic-password', '-s', service, '-a', name, '-w'])
      if (r.code !== 0) return null // not found
      const b64 = r.out.trim()
      try {
        return Buffer.from(b64, 'base64').toString('utf8')
      } catch {
        return null
      }
    },
    async set(name: SecretName, value: string) {
      const b64 = Buffer.from(value, 'utf8').toString('base64')
      const r = await run(['-i'], `add-generic-password -U -s "${service}" -a "${name}" -w "${b64}"\n`)
      // `security -i` exits 0 even when a command inside it failed; the
      // error is on stderr.
      if (r.code !== 0 || /error|could not/i.test(r.err)) throw new Error(`Could not save the Etsy ${name} to the Keychain.`)
    },
    async remove(name: SecretName) {
      await run(['delete-generic-password', '-s', service, '-a', name])
    },
  }
}

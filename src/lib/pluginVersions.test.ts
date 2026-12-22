/**
 * The JS half of a Tauri plugin must speak the same protocol as its Rust
 * half. @tauri-apps/plugin-http 2.10 sends requests in a shape the Rust
 * crate 2.7 cannot read, which broke Connect Etsy silently (17 Dec 2026).
 * Keep each plugin's JS and Rust versions on the same minor.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const lock = readFileSync(new URL('../../src-tauri/Cargo.lock', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

function crateVersion(name: string): string | undefined {
  return new RegExp(`name = "${name}"\\nversion = "([^"]+)"`).exec(lock)?.[1]
}
function npmVersion(name: string): string | undefined {
  const raw = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name]
  try {
    return JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version
  } catch {
    return raw?.replace(/^[~^]/, '')
  }
}
const minor = (v?: string) => v?.split('.').slice(0, 2).join('.')

const plugins = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => n.startsWith('@tauri-apps/plugin-'))

describe('Tauri plugin versions', () => {
  // `tauri build` refuses to run when these differ (`tauri dev` does not check).
  it('@tauri-apps/api and the tauri crate are on the same minor', () => {
    expect(minor(npmVersion('@tauri-apps/api'))).toBe(minor(crateVersion('tauri')))
  })
  it.each(plugins)('%s: JS and Rust halves are on the same minor', (name) => {
    const crate = `tauri-${name.slice('@tauri-apps/'.length)}`
    expect(minor(npmVersion(name))).toBe(minor(crateVersion(crate)))
  })
})

/**
 * Settings → Etsy: the keystring and shared secret (straight to the
 * Keychain, never the database), Connect Etsy, the status line, and the
 * words every listing must carry (CG, 17 Dec 2026).
 */
import { useEffect, useState } from 'react'
import type { ShopContext } from '../lib/data.types'
import { loadListingTexts, saveListingTexts } from '../lib/data'
import { DEFAULT_TEXTS, mergeTexts, type ListingTexts } from '../lib/listing'
import { REDIRECT_URI } from '../lib/etsy/oauth'

type Status = Awaited<ReturnType<typeof import('../lib/etsy/app').status>>

const when = (ms: number | string | null | undefined) => {
  if (!ms) return '—'
  const d = new Date(ms)
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

const TEXT_FIELDS: { key: keyof ListingTexts; label: string; hint: string }[] = [
  { key: 'credits_all', label: 'Data credits (every listing)', hint: 'NOAA / USGS / University of Hawaiʻi (HMRG).' },
  { key: 'pacioos_ack', label: 'PacIOOS acknowledgement (every listing)', hint: 'Use PacIOOS’s own required wording, including its current grant number. Listings are refused until this is filled in.' },
  { key: 'copernicus_attribution', label: 'Copernicus attribution', hint: 'For products marked “made from Copernicus data”. Use Copernicus’s required wording.' },
  { key: 'copernicus_notice', label: 'Copernicus no-liability notice', hint: 'Same products.' },
  { key: 'ai_disclosure', label: 'AI disclosure (every listing)', hint: '' },
  { key: 'magnet_warning', label: 'Magnet safety warning', hint: 'For products marked “has magnets”.' },
  { key: 'not_navigation', label: 'Not for navigation (every listing)', hint: '' },
]

const LIMIT_FIELDS: { key: keyof ListingTexts; label: string }[] = [
  { key: 'photo_min_long_px', label: 'Photo: long side at least (px)' },
  { key: 'photo_max_count', label: 'Photos per listing, at most' },
  { key: 'video_min_seconds', label: 'Video: at least (s)' },
  { key: 'video_max_seconds', label: 'Video: at most (s)' },
  { key: 'video_max_mb', label: 'Video: at most (MB)' },
  { key: 'video_max_count', label: 'Videos per listing, at most' },
]

export default function EtsySettings({ ctx }: { ctx: ShopContext }) {
  const shopId = ctx.shop.id
  const [status, setStatus] = useState<Status | null>(null)
  const [keystring, setKeystring] = useState('')
  const [secret, setSecret] = useState('')
  const [texts, setTexts] = useState<ListingTexts | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const refresh = async () => {
    const etsy = await import('../lib/etsy/app')
    setStatus(await etsy.status(shopId))
  }

  useEffect(() => {
    void refresh().catch((e) => setError(String(e instanceof Error ? e.message : e)))
    void loadListingTexts(shopId)
      .then((r) => setTexts(mergeTexts(r as never)))
      .catch((e) => setError(String(e instanceof Error ? e.message : e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId])

  const run = async (label: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(label)
    setError(null)
    setNote(null)
    try {
      await fn()
      setNote(done)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const conn = status?.conn ?? null
  const connected = !!(status?.apiKey && status?.signedIn && conn?.etsy_shop_id)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {error && (
        <div className="alert">
          <span>{error}</span>
        </div>
      )}
      {note && <div className="hint" role="status">{note}</div>}

      <div className="pane" style={{ margin: 0 }}>
        <h3>Etsy connection</h3>
        <div role="status" style={{ fontSize: 13, marginBottom: 10 }}>
          {status === null
            ? 'Checking…'
            : connected
              ? <>Connected as <b>{conn!.etsy_shop_name ?? `shop ${conn!.etsy_shop_id}`}</b> · token expires {when(status.expiresAt)} (renews itself) · sign-in lasts until {when(status.refreshExpiresAt)}</>
              : !status.apiKey
                ? 'Not connected. Save your Etsy app’s keystring and shared secret first.'
                : 'Etsy sign-in needed.'}
        </div>

        <div className="grid2">
          <div className="fld">
            <label className="lbl" htmlFor="etsy-key">Keystring</label>
            <input id="etsy-key" type="password" autoComplete="off" value={keystring} onChange={(e) => setKeystring(e.target.value)} placeholder={status?.apiKey ? 'saved in the Keychain' : ''} />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="etsy-secret">Shared secret</label>
            <input id="etsy-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={status?.apiKey ? 'saved in the Keychain' : ''} />
          </div>
        </div>
        <div className="hint" style={{ marginTop: 6 }}>
          From etsy.com/developers/your-apps. Saved in this Mac’s Keychain, never in Guma’s database or a file. Register this
          redirect URI on the Etsy app exactly: <code>{REDIRECT_URI}</code>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn sm"
            disabled={!!busy || !keystring.trim() || !secret.trim()}
            onClick={() =>
              void run('key', async () => {
                const etsy = await import('../lib/etsy/app')
                await etsy.saveApiKey(keystring, secret)
                setKeystring('')
                setSecret('')
              }, 'Saved in the Keychain.')
            }
          >
            Save key
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={!!busy || !status?.apiKey}
            onClick={() =>
              void run('connect', async () => (await import('../lib/etsy/app')).connect(shopId), 'Etsy is connected.')
            }
          >
            {busy === 'connect' ? 'Waiting for Etsy in your browser…' : connected ? 'Connect again' : 'Connect Etsy'}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={!!busy || !connected}
            onClick={() => void run('sync', async () => (await import('../lib/etsy/app')).resync(shopId), 'Profiles read from Etsy again.')}
          >
            Refresh profiles
          </button>
          <button
            type="button"
            className="btn sm ghost"
            disabled={!!busy || !status?.signedIn}
            onClick={() =>
              void run('off', async () => (await import('../lib/etsy/app')).disconnect(shopId), 'Signed out of Etsy on this Mac. To revoke Guma’s access entirely, remove it on etsy.com too (see README).')
            }
          >
            Disconnect
          </button>
        </div>

        {connected && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 12, marginTop: 14, fontSize: 12 }}>
            {(
              [
                ['Shipping profiles', conn!.shipping_profiles],
                ['Processing profiles', conn!.readiness_states],
                ['Return policies', conn!.return_policies],
              ] as const
            ).map(([label, list]) => (
              <div key={label}>
                <div className="lbl">{label}</div>
                {list.length === 0 ? (
                  <div className="hint">None on Etsy yet.</div>
                ) : (
                  list.map((p) => (
                    <div key={p.id}>
                      {p.title} <span style={{ color: 'var(--txt-3)', fontFamily: 'var(--mono)', fontSize: 10 }}>#{p.id}{p.detail ? ` · ${p.detail}` : ''}</span>
                    </div>
                  ))
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {texts && (
        <div className="pane" style={{ margin: 0 }}>
          <h3>Words every listing must carry</h3>
          <div className="hint" style={{ marginBottom: 10 }}>
            Guma refuses to create or update an Etsy listing unless its description contains each of these that applies, word for word.
          </div>
          {TEXT_FIELDS.map((f) => (
            <div className="fld" key={f.key} style={{ marginBottom: 10 }}>
              <label className="lbl" htmlFor={`lt-${f.key}`}>{f.label}</label>
              <textarea
                id={`lt-${f.key}`}
                rows={2}
                value={String(texts[f.key] ?? '')}
                onChange={(e) => setTexts({ ...texts, [f.key]: e.target.value })}
              />
              {f.hint && <div className="hint">{f.hint}</div>}
            </div>
          ))}
          <h3 style={{ marginTop: 14 }}>Media limits</h3>
          <div className="hint" style={{ marginBottom: 8 }}>
            From Etsy’s seller help, not its API docs; change them if Etsy does. Guma checks files against these and never changes a file.
          </div>
          <div className="grid2">
            {LIMIT_FIELDS.map((f) => (
              <div className="fld" key={f.key}>
                <label className="lbl" htmlFor={`lt-${f.key}`}>{f.label}</label>
                <input
                  id={`lt-${f.key}`}
                  type="number"
                  min="0"
                  value={String(texts[f.key])}
                  onChange={(e) => setTexts({ ...texts, [f.key]: e.target.value === '' ? DEFAULT_TEXTS[f.key] : Number(e.target.value) })}
                />
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn primary sm"
              disabled={!!busy}
              onClick={() =>
                void run('texts', async () => {
                  const { etsy_channel_id: _c, default_shipping_cost: _s, ...rest } = texts
                  await saveListingTexts(shopId, rest)
                }, 'Listing texts saved.')
              }
            >
              Save listing texts
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

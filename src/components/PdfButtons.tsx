/**
 * Save as PDF, and Print… beside it, for a printable document's toolbar.
 * Hidden from the page itself by the document's .no-print rule.
 */
import { useEffect, useState } from 'react'
import { printDoc, savePdf, savesDirectly } from '../lib/printDoc'

const BTN = {
  height: 30,
  padding: '0 12px',
  fontSize: 12,
  borderRadius: 6,
  cursor: 'pointer',
  fontFamily: 'system-ui,-apple-system,sans-serif',
} as const

/** @param name the file name and PDF title, without .pdf: "32 Inch Anson Model – Closeout" */
export default function PdfButtons({ name }: { name: string }) {
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const direct = savesDirectly()
  // The page title is what the PDF carries as its Title, and what a
  // browser offers as the file name: the project's name, not "Guma" (CG,
  // 10 Dec). Put back on the way out.
  useEffect(() => {
    const was = document.title
    document.title = name
    return () => {
      document.title = was
    }
  }, [name])
  return (
    <>
      {direct && (
        <button
          type="button"
          onClick={() => void printDoc((m) => setSaid({ text: m, ok: false }))}
          style={{ ...BTN, border: '1px solid #D6DEE6', color: '#16222E', background: '#fff' }}
        >
          Print…
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          setSaid(null)
          await savePdf(name, (text, ok) => setSaid({ text, ok }))
          setBusy(false)
        }}
        style={{ ...BTN, fontWeight: 600, border: '1px solid #16222E', color: '#fff', background: '#16222E', opacity: busy ? 0.6 : 1 }}
        title={direct ? 'Saves the PDF into your Downloads folder and opens it.' : 'Opens the print dialog; choose Save as PDF there.'}
      >
        {busy ? 'Saving…' : 'Save as PDF'}
      </button>
      {said && (
        <div
          role="status"
          style={{
            position: 'absolute',
            top: 38,
            right: 0,
            maxWidth: 340,
            padding: '6px 10px',
            fontSize: 12,
            lineHeight: 1.4,
            borderRadius: 6,
            background: said.ok ? '#E8F6EF' : '#FDECEC',
            color: said.ok ? '#0F5132' : '#8A1C1C',
            border: `1px solid ${said.ok ? '#A8DCC2' : '#F1B5B5'}`,
          }}
        >
          {said.text}
        </div>
      )}
    </>
  )
}

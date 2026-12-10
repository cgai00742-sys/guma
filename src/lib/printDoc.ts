/**
 * Save the page on screen as a PDF, or print it.
 *
 * In the desktop app, Save as PDF writes the file straight into Downloads
 * and opens it (src-tauri/src/save_pdf.rs): the Mac print dialog opened on
 * the shop's Epson, and saving meant finding the PDF menu at its foot (CG,
 * 10 Dec). In a browser there is no such thing, so it is the print dialog,
 * where every browser offers Save as PDF.
 *
 * window.print() in the desktop app is Tauri's and needs the
 * core:webview:allow-print permission (src-tauri/capabilities): without
 * it the call was refused without a word and the button looked dead.
 */
type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

function tauriInvoke(): Invoke | null {
  const t = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__
  return t?.invoke ?? null
}

/** True where Save as PDF writes a file rather than opening the print dialog. */
export function savesDirectly(): boolean {
  return tauriInvoke() !== null
}

const why = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : '')

/** The print dialog, for paper -- or for Save as PDF in a browser. */
export async function printDoc(onError: (message: string) => void = (m) => window.alert(m)): Promise<void> {
  try {
    // Tauri's window.print returns a promise; a browser's returns nothing.
    await (window.print() as unknown as Promise<void> | undefined)
  } catch (e) {
    const w = why(e)
    onError(`Could not open the print dialog${w ? `: ${w}` : '.'}`)
  }
}

/**
 * Save as PDF. Says where the file went, or why it did not.
 * @param name the file's name without .pdf, e.g. "GUMA-2026-0012 Quote v5"
 */
export async function savePdf(name: string, say: (message: string, ok: boolean) => void): Promise<void> {
  const invoke = tauriInvoke()
  if (!invoke) return printDoc((m) => say(m, false))
  try {
    const path = String(await invoke('save_pdf', { name }))
    const file = path.split('/').pop() ?? path
    say(`Saved to Downloads as “${file}” — opening it now.`, true)
  } catch (e) {
    const w = why(e)
    say(`Could not save the PDF${w ? `: ${w}` : '.'} Use Print… and choose Save as PDF there.`, false)
  }
}

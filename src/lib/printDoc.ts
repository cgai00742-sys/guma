/**
 * Open the system print dialog for the page on screen, where "Save as PDF"
 * lives.
 *
 * In the desktop app window.print() is Tauri's: it asks the native side to
 * print the webview, and the window needs the core:webview:allow-print
 * permission for that. Without it the call was refused without a word, and
 * Save as PDF did nothing at all (CG, 9 Dec). The permission is granted in
 * src-tauri/capabilities/default.json; this also says so when printing
 * fails, rather than leaving a button that looks dead.
 */
export async function printDoc(onError: (message: string) => void = (m) => window.alert(m)): Promise<void> {
  try {
    // Tauri's window.print returns a promise; a browser's returns nothing.
    await (window.print() as unknown as Promise<void> | undefined)
  } catch (e) {
    const why = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
    onError(`Could not open the print dialog${why ? `: ${why}` : '.'}`)
  }
}

//! Save the page on screen straight to a PDF file, no print dialog.
//!
//! CG, 10 Dec: "Save as PDF" opened the Mac print dialog set to the Epson,
//! so saving meant finding the PDF menu at the bottom of it. This runs the
//! same print WebKit does for that dialog -- so the pages, header and footer
//! come out exactly as the preview showed them -- but with the job set to
//! "save to file" and no panel, into ~/Downloads, then opens the file.
//!
//! The print runs modal for the window, as wry's own print does: WebKit
//! renders the pages asynchronously, and the blocking runOperation gives
//! blank pages. So the command returns the path at once, and a thread waits
//! for the file to be written before opening it.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// "GUMA-2026-0012 Quote" -> a name Finder accepts: no slashes or colons.
fn clean_name(name: &str) -> String {
  let s: String = name
    .chars()
    .map(|c| if matches!(c, '/' | '\\' | ':' | '\0') || c.is_control() { '-' } else { c })
    .collect();
  let s = s.trim().trim_matches('.').to_string();
  if s.is_empty() { "Guma document".into() } else { s.chars().take(120).collect() }
}

/// ~/Downloads/<name>.pdf, or "<name> (2).pdf" and on if it exists: a
/// reprint never overwrites the copy already sent to a client.
fn free_path(dir: &Path, name: &str) -> PathBuf {
  let first = dir.join(format!("{name}.pdf"));
  if !first.exists() {
    return first;
  }
  (2..).map(|n| dir.join(format!("{name} ({n}).pdf"))).find(|p| !p.exists()).unwrap()
}

#[tauri::command]
pub async fn save_pdf(webview: tauri::Webview, name: String) -> Result<String, String> {
  let home = std::env::var("HOME").map_err(|_| "No home folder to save into.".to_string())?;
  let mut dir = PathBuf::from(home).join("Downloads");
  if !dir.is_dir() {
    dir = dir.parent().unwrap().to_path_buf();
  }
  let path = free_path(&dir, &clean_name(&name));
  start(&webview, &path)?;

  // Open it once WebKit has finished writing: present, and the same size
  // twice in a row. Thirty seconds is far longer than a quote takes.
  let p = path.clone();
  std::thread::spawn(move || {
    let t0 = Instant::now();
    let mut last = 0u64;
    while t0.elapsed() < Duration::from_secs(30) {
      std::thread::sleep(Duration::from_millis(250));
      let len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
      if len > 0 && len == last {
        let _ = std::process::Command::new("open").arg(&p).status();
        return;
      }
      last = len;
    }
  });
  Ok(path.to_string_lossy().into_owned())
}

#[cfg(target_os = "macos")]
fn start(webview: &tauri::Webview, path: &Path) -> Result<(), String> {
  use objc2::rc::Retained;
  use objc2::runtime::AnyObject;
  use objc2::{msg_send, sel};
  use objc2_app_kit::{NSPrintInfo, NSPrintJobSavingURL, NSPrintSaveJob};
  use objc2_foundation::{NSObjectProtocol, NSString, NSURL};
  use objc2_web_kit::WKWebView;

  let path = path.to_string_lossy().into_owned();
  let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
  webview
    .with_webview(move |pv| {
      let r = unsafe {
        let wk: &WKWebView = &*(pv.inner() as *const WKWebView);
        if !wk.respondsToSelector(sel!(printOperationWithPrintInfo:)) {
          Err("This Mac is too old to save a PDF directly (macOS 11 or later).".to_string())
        } else if let Some(window) = wk.window() {
          // A copy, so the print dialog keeps its own settings.
          let info: Retained<NSPrintInfo> = msg_send![&*NSPrintInfo::sharedPrintInfo(), copy];
          // The same margins the print dialog uses (wry's defaults): the
          // document lays out its own.
          info.setTopMargin(0.0);
          info.setRightMargin(0.0);
          info.setBottomMargin(0.0);
          info.setLeftMargin(0.0);
          info.setJobDisposition(NSPrintSaveJob);
          let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
          let dict: Retained<AnyObject> = msg_send![&*info, dictionary];
          let _: () = msg_send![&*dict, setObject: &*url, forKey: NSPrintJobSavingURL];
          let op = wk.printOperationWithPrintInfo(&info);
          op.setShowsPrintPanel(false);
          op.setShowsProgressPanel(false);
          op.setCanSpawnSeparateThread(true);
          op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(&window, None, None, std::ptr::null_mut());
          Ok(())
        } else {
          Err("The window is not ready to print.".to_string())
        }
      };
      let _ = tx.send(r);
    })
    .map_err(|e| e.to_string())?;
  rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "The window did not answer.".to_string())?
}

#[cfg(not(target_os = "macos"))]
fn start(_webview: &tauri::Webview, _path: &Path) -> Result<(), String> {
  Err("Saving straight to PDF is only built for the Mac so far; use Print and choose a PDF printer.".into())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_a_file_finder_accepts_and_never_overwrites() {
    assert_eq!(clean_name("GUMA-2026-0012 Quote v5"), "GUMA-2026-0012 Quote v5");
    assert_eq!(clean_name("A/B: closeout"), "A-B- closeout");
    assert_eq!(clean_name("  "), "Guma document");
    let dir = std::env::temp_dir().join(format!("guma-pdf-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(free_path(&dir, "Q"), dir.join("Q.pdf"));
    std::fs::write(dir.join("Q.pdf"), b"x").unwrap();
    assert_eq!(free_path(&dir, "Q"), dir.join("Q (2).pdf"));
    std::fs::remove_dir_all(&dir).unwrap();
  }
}

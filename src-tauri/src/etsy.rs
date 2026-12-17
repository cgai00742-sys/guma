//! Etsy sign-in, on this Mac (CG, 17 Dec 2026).
//!
//! Three small things the webview cannot do itself:
//!
//! * keep the Etsy keystring, shared secret and tokens in the macOS Keychain.
//!   Through Apple's own /usr/bin/security, the same program the MCP server
//!   uses (src/lib/etsy/keychain.node.ts), so the item trusts one program
//!   and neither side triggers a Keychain prompt -- not even after
//!   `tauri dev` rebuilds this app. Secrets go in on stdin (`security -i`),
//!   never as an argument a process list would show, base64-encoded so no
//!   quoting can break them.
//! * listen on localhost for Etsy's redirect, only while a sign-in waits:
//!   one request, or five minutes, then the port is closed again.
//! * open Etsy's sign-in page in the person's browser.
//!
//! Nothing here logs a secret or puts one in an error.

use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SERVICE: &str = "house.guma.app.etsy";
const SECURITY: &str = "/usr/bin/security";
/// Must match src/lib/etsy/oauth.ts CALLBACK_PORT and the redirect URI
/// registered on the Etsy app.
const PORT: u16 = 47615;

fn secret_name(name: &str) -> Result<&'static str, String> {
  match name {
    "api_key" => Ok("api_key"),
    "tokens" => Ok("tokens"),
    _ => Err("Unknown Etsy secret.".into()),
  }
}

fn b64(bytes: &[u8]) -> String {
  const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let mut out = String::new();
  for c in bytes.chunks(3) {
    let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
    out.push(T[(n >> 18) as usize & 63] as char);
    out.push(T[(n >> 12) as usize & 63] as char);
    out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
    out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
  }
  out
}

fn unb64(s: &str) -> Option<Vec<u8>> {
  let val = |c: u8| -> Option<u32> {
    Some(match c {
      b'A'..=b'Z' => c - b'A',
      b'a'..=b'z' => c - b'a' + 26,
      b'0'..=b'9' => c - b'0' + 52,
      b'+' => 62,
      b'/' => 63,
      _ => return None,
    } as u32)
  };
  let s: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
  if s.len() % 4 != 0 {
    return None;
  }
  let mut out = Vec::new();
  for q in s.chunks(4) {
    let pad = q.iter().rev().take_while(|&&c| c == b'=').count();
    let mut n = 0u32;
    for (i, &c) in q.iter().enumerate() {
      n |= if c == b'=' { 0 } else { val(c)? } << (18 - 6 * i);
    }
    out.push((n >> 16) as u8);
    if pad < 2 {
      out.push((n >> 8) as u8);
    }
    if pad < 1 {
      out.push(n as u8);
    }
  }
  Some(out)
}

#[tauri::command]
pub fn etsy_secret_get(name: String) -> Result<Option<String>, String> {
  let name = secret_name(&name)?;
  let out = Command::new(SECURITY)
    .args(["find-generic-password", "-s", SERVICE, "-a", name, "-w"])
    .stderr(Stdio::null())
    .output()
    .map_err(|_| "Could not reach the Keychain.".to_string())?;
  if !out.status.success() {
    return Ok(None);
  }
  let text = String::from_utf8_lossy(&out.stdout);
  Ok(unb64(text.trim()).and_then(|b| String::from_utf8(b).ok()))
}

#[tauri::command]
pub fn etsy_secret_set(name: String, value: String) -> Result<(), String> {
  let name = secret_name(&name)?;
  let mut child = Command::new(SECURITY)
    .arg("-i")
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|_| "Could not reach the Keychain.".to_string())?;
  let line = format!("add-generic-password -U -s \"{SERVICE}\" -a \"{name}\" -w \"{}\"\n", b64(value.as_bytes()));
  child
    .stdin
    .take()
    .ok_or("Could not reach the Keychain.")?
    .write_all(line.as_bytes())
    .map_err(|_| "Could not write to the Keychain.".to_string())?;
  let out = child.wait_with_output().map_err(|_| "Could not write to the Keychain.".to_string())?;
  let err = String::from_utf8_lossy(&out.stderr).to_lowercase();
  if !out.status.success() || err.contains("error") || err.contains("could not") {
    return Err(format!("Could not save the Etsy {name} to the Keychain."));
  }
  Ok(())
}

#[tauri::command]
pub fn etsy_secret_delete(name: String) -> Result<(), String> {
  let name = secret_name(&name)?;
  let _ = Command::new(SECURITY)
    .args(["delete-generic-password", "-s", SERVICE, "-a", name])
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .status();
  Ok(())
}

/// Open Etsy's sign-in page. Only that page: this is not a general opener.
#[tauri::command]
pub fn etsy_open_authorize(url: String) -> Result<(), String> {
  if !url.starts_with("https://www.etsy.com/oauth/connect?") {
    return Err("Only Etsy's sign-in page can be opened here.".into());
  }
  Command::new("/usr/bin/open").arg(&url).status().map_err(|_| "Could not open the browser.".to_string())?;
  Ok(())
}

fn answer(mut s: &TcpStream, ok: bool) {
  let body = if ok {
    "<!doctype html><meta charset=utf-8><title>Guma</title><body style=\"font:16px -apple-system;padding:3em\"><h2>Etsy answered.</h2><p>Go back to Guma: it finishes the sign-in and says there whether Etsy is connected.</p>"
  } else {
    "<!doctype html><meta charset=utf-8><title>Guma</title><body style=\"font:16px -apple-system;padding:3em\"><h2>Not connected.</h2><p>Go back to Guma and try Connect Etsy again.</p>"
  };
  let _ = write!(
    s,
    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
    body.len(),
    body
  );
  let _ = s.flush();
}

/// Wait for Etsy's redirect to http://localhost:PORT/etsy/callback and hand
/// back its query string ("code=...&state=..."). The state is checked in
/// src/lib/etsy/oauth.ts. Listens on both 127.0.0.1 and ::1, because a
/// browser may resolve "localhost" to either.
#[tauri::command]
pub async fn etsy_wait_callback(timeout_secs: Option<u64>) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let mut listeners = Vec::new();
    for addr in [SocketAddr::from(([127, 0, 0, 1], PORT)), SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], PORT))] {
      if let Ok(l) = TcpListener::bind(addr) {
        let _ = l.set_nonblocking(true);
        listeners.push(l);
      }
    }
    if listeners.is_empty() {
      return Err(format!("Port {PORT} is in use, so Guma cannot hear Etsy's answer. Close whatever uses it and try again."));
    }
    let deadline = Instant::now() + Duration::from_secs(timeout_secs.unwrap_or(300).min(900));
    while Instant::now() < deadline {
      for l in &listeners {
        if let Ok((stream, _)) = l.accept() {
          let _ = stream.set_nonblocking(false);
          let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
          let mut line = String::new();
          let _ = BufReader::new(&stream).read_line(&mut line);
          // "GET /etsy/callback?code=...&state=... HTTP/1.1"
          let target = line.split_whitespace().nth(1).unwrap_or("");
          if let Some(q) = target.strip_prefix("/etsy/callback?") {
            answer(&stream, q.contains("code="));
            return Ok(q.to_string());
          }
          // A favicon or anything else: not the answer, keep waiting.
          let _ = write!(&stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
      }
      std::thread::sleep(Duration::from_millis(100));
    }
    Err("No answer from Etsy within five minutes. Try Connect Etsy again.".into())
  })
  .await
  .map_err(|_| "The sign-in listener stopped.".to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn base64_round_trips() {
    for s in ["", "a", "ab", "abc", "{\"access_token\":\"123.x\"}"] {
      assert_eq!(unb64(&b64(s.as_bytes())).unwrap(), s.as_bytes());
    }
    assert_eq!(b64(b"hello"), "aGVsbG8=");
  }
  #[test]
  fn only_known_secrets() {
    assert!(secret_name("tokens").is_ok());
    assert!(secret_name("../x").is_err());
  }
}

// System-printer transport for the MyLab laboratory app.
//
// Talks to the locally-installed POS Print Helper (see the
// pos-print-helper repo folder, installed to %LOCALAPPDATA%\POSPrintHelper)
// over http://127.0.0.1:47811. The helper enumerates printers via the
// Windows spooler and forwards raw ESC/POS bytes to them in RAW mode. This
// sidesteps the WebUSB "cannot claim interface" problem on Windows without
// needing Zadig.
//
// The helper is shared between MyLab and the grocery-pos app — same port,
// same endpoints (/status, /printers, /print/, /print-pdf/) — installed
// once per terminal.
//
// Shape mirrors webusbPrinter.js / blePrinter.js so printerRouter.js can
// pick whichever backend the operator's `printerConnection` setting says
// to use — same functions, same names, same async/sync semantics.

const HELPER_BASE   = 'http://127.0.0.1:47811'
const STORAGE_KEY   = 'pos_spooler_printer'
const STATUS_TIMEOUT_MS = 800    // liveness probe: fast fail if not running

// Cached liveness result. `detected` is null on first call and set to
// true/false after a probe — printerRouter's `isSupported()` is called
// synchronously (Vue templates, computeds, etc.) so we can't await here.
// Callers that need a fresh answer should call `probeHelper()` explicitly.
let liveness = { detected: null, checkedAt: 0 }
const LIVENESS_TTL_MS = 4000

// `probeHelper()` — one round-trip to /status. Returns { ok, version, name }
// on success or null on any failure (helper not running, timeout, non-JSON).
// Silent — never throws.
export async function probeHelper() {
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), STATUS_TIMEOUT_MS)
    const res = await fetch(`${HELPER_BASE}/status`, { signal: ctrl.signal, cache: 'no-store' })
    clearTimeout(t)
    if (!res.ok) throw new Error('bad status')
    const body = await res.json()
    liveness = { detected: true, checkedAt: Date.now(), meta: body }
    return body
  } catch (_) {
    liveness = { detected: false, checkedAt: Date.now(), meta: null }
    return null
  }
}

// Synchronous "supported" answer for callers that can't await. Uses the
// last cached probe; stale entries are treated as "unknown" (returns true
// so the UI doesn't hide the option — the real probe fires shortly after
// via the Settings view's onMounted).
export function isSupported() {
  const age = Date.now() - liveness.checkedAt
  if (liveness.detected === null || age > LIVENESS_TTL_MS) return true
  return liveness.detected === true
}

// --- Selected printer persistence ---
// Unlike WebUSB, the helper enumerates printers by Windows name string —
// no vendor/product IDs. We store the raw printer name as the key.
function saveHint(name) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ name })) } catch (_) {}
}
function loadHint() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') }
  catch (_) { return null }
}
export function clearPairing() {
  try { localStorage.removeItem(STORAGE_KEY) } catch (_) {}
}

// Human-readable label. Same string as the key for the spooler — Windows
// printer names already ARE the human-friendly identifier.
export function currentPrinterLabel() {
  return loadHint()?.name || ''
}
export function activePrinterKey() {
  return loadHint()?.name || ''
}

// --- Printer list (from the helper) ---
export async function listPairedPrinters() {
  try {
    const res = await fetch(`${HELPER_BASE}/printers`, { cache: 'no-store' })
    if (!res.ok) return []
    const body = await res.json()
    const printers = Array.isArray(body?.printers) ? body.printers : []
    // Filter Microsoft's virtual printers by default so the picker stays
    // focused on real hardware — operators asking for the receipt printer
    // shouldn't have to scroll past "Microsoft Print to PDF" every time.
    // A future enhancement could expose a "show virtual printers" toggle.
    return printers
      .filter(p => !/microsoft print to pdf|microsoft xps document writer|onenote/i.test(p.name || ''))
      .map(p => ({
        key: p.name,
        label: p.name,
        status: p.status,
        port: p.port
      }))
  } catch (_) {
    return []
  }
}

// Select the active printer by Windows name.
export async function setActivePrinter(name) {
  const trimmed = String(name || '').trim()
  if (!trimmed) return null
  saveHint(trimmed)
  return { key: trimmed, label: trimmed }
}

// `ensurePrinter({ requestPair })` — parity with the WebUSB/BLE transports
// which need pairing steps. The helper has no pairing concept (Windows
// already sees the printer), so this only:
//   - probes the helper is running, and
//   - throws a friendly error if it isn't (so the caller can flash the
//     install-the-helper message).
// requestPair is ignored — we already have every printer Windows knows.
export async function ensurePrinter(/* opts = {} */) {
  const live = await probeHelper()
  if (!live) {
    throw new Error(
      'POS Print Helper not running. Install it from Terminal Settings → Print Helper, then restart the browser.'
    )
  }
  const hint = loadHint()
  if (!hint?.name) {
    throw new Error('No printer selected. Pick one in Terminal Settings → Printer.')
  }
  return { key: hint.name, label: hint.name }
}

// Send bytes to the currently-selected printer via the helper.
// `bytes` is a Uint8Array — same shape buildReceiptBytes returns. Wrapped
// in a Blob for the fetch body so it's sent as raw binary regardless of
// the browser's default Content-Type handling.
export async function sendBytes(bytes) {
  return postToHelper('/print/', bytes, 'application/octet-stream')
}

// PDF variant — same helper, same selected printer name, different
// endpoint. The helper hands the PDF to the OS-registered PDF handler via
// `Start-Process -Verb PrintTo` for silent printing to the selected
// printer. Used by the router when printerType starts with 'regular_'.
export async function sendPdfBytes(bytes) {
  return postToHelper('/print-pdf/', bytes, 'application/pdf')
}

async function postToHelper(pathPrefix, bytes, mime) {
  const hint = loadHint()
  if (!hint?.name) throw new Error('No printer selected.')
  const url = `${HELPER_BASE}${pathPrefix}${encodeURIComponent(hint.name)}`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': mime },
    body: new Blob([bytes], { type: mime })
  })
  if (!res.ok) {
    let msg
    try {
      const body = await res.json()
      msg = body?.error || `Helper returned ${res.status}`
    } catch (_) { msg = `Helper returned ${res.status}` }
    throw new Error(msg)
  }
  return res.json().catch(() => ({}))
}

// Network-printer transport for the MyLab laboratory app.
//
// Browsers can't open raw TCP sockets, so Ethernet / Wi-Fi POS printers
// (TCP 9100 / JetDirect / RAW) are reached by POSTing the bytes to the
// POS Print Helper's /print-network/?host=X&port=Y endpoint. The helper
// opens the socket and relays. Same localhost helper used by spooler
// mode — just a different endpoint, so the install story is already
// familiar to operators who've set up spooler printing.
//
// Shape mirrors webusbPrinter.js / blePrinter.js / spoolerPrinter.js so
// printerRouter.js can pick whichever backend the operator's
// `printerConnection` setting says to use.
//
// Unlike WebUSB/BLE/Spooler, there is no "paired printer" concept here —
// the printer is addressed by (host, port) pulled from the terminal
// record (printer_ip / printer_port). The caller threads those through
// via the `extras` argument on sendBytes / ensurePrinter.

const HELPER_BASE = 'http://127.0.0.1:47811'
const STATUS_TIMEOUT_MS = 800

let liveness = { detected: null, checkedAt: 0 }
const LIVENESS_TTL_MS = 4000

// Probe the helper (shared binary used by spooler mode). Returns the
// /status JSON body on success, null on failure. Silent — never throws.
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

export function isSupported() {
  const age = Date.now() - liveness.checkedAt
  // Match spoolerPrinter's optimistic default on stale cache: don't hide
  // the option in the picker before the first probe completes.
  if (liveness.detected === null || age > LIVENESS_TTL_MS) return true
  return liveness.detected === true
}

// Network mode doesn't persist a paired printer — the (host, port) lives
// on the terminal record and is passed in per-call. These stubs are here
// for printerRouter signature parity.
export function clearPairing() { /* no-op */ }
export function activePrinterKey() { return '' }
export async function listPairedPrinters() { return [] }
export async function setActivePrinter() { return null }

export function currentPrinterLabel(extras = {}) {
  const host = extras?.printerIp
  const port = extras?.printerPort || 9100
  return host ? `${host}:${port}` : ''
}

// Probe the helper so the caller gets a human error if it's missing.
// The actual (host, port) is validated at sendBytes time — no socket
// opens here.
export async function ensurePrinter(_opts = {}, extras = {}) {
  const live = await probeHelper()
  if (!live) {
    throw new Error(
      'POS Print Helper not running. Install it from Terminal Settings → Print Helper, then restart the browser.'
    )
  }
  const host = extras?.printerIp
  if (!host) {
    throw new Error('Network mode needs a printer IP. Set it in Terminal Settings → Printer.')
  }
  return { key: currentPrinterLabel(extras), label: currentPrinterLabel(extras) }
}

// Hand the raw ESC/POS bytes to the helper's TCP relay. `extras` carries
// the terminal's printer_ip / printer_port.
export async function sendBytes(bytes, extras = {}) {
  const host = extras?.printerIp
  const port = Number(extras?.printerPort) || 9100
  if (!host) throw new Error('Network mode needs a printer IP. Set it in Terminal Settings.')
  const url = `${HELPER_BASE}/print-network/?host=${encodeURIComponent(host)}&port=${port}`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Blob([bytes], { type: 'application/octet-stream' }),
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

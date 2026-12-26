// Web Serial transport for ESC/POS thermal printers wired over RS-232
// (physical COM port) or USB-serial bridges (FTDI / CH340 / Prolific) that
// the OS exposes as a COM device.
//
// Chrome / Edge only — navigator.serial is behind a secure-context + user
// gesture permission model identical to WebUSB. The user grants a port
// once via requestPort(); the browser remembers it on subsequent loads
// via navigator.serial.getPorts().
//
// Shape mirrors webusbPrinter.js so printerRouter.js can pick this
// backend by connection === 'serial' without any dispatcher change.

const STORAGE_KEY = 'pos_serial_printer'
const DEFAULT_BAUD = 9600  // standard POS printer baud; wide-match default

let openPort = null
// Shape: { usbVendorId, usbProductId, label? } — enough to re-match on reload.
function saveHint(info) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(info || {})) } catch (_) {}
}
function loadHint() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') }
  catch (_) { return null }
}

export function isSupported() {
  return typeof navigator !== 'undefined' && !!navigator.serial
}

// Human label for a serial port. Browsers only expose vid/pid for
// USB-serial bridges; raw hardware COM ports return an empty info object
// so we fall back to a generic label.
export function portLabel(port) {
  if (!port) return ''
  const info = typeof port.getInfo === 'function' ? port.getInfo() : {}
  const vid = info?.usbVendorId
  const pid = info?.usbProductId
  if (vid != null && pid != null) {
    const vh = Number(vid).toString(16).padStart(4, '0')
    const ph = Number(pid).toString(16).padStart(4, '0')
    return `Serial ${vh}:${ph}`
  }
  return 'Serial port'
}

export function portKey(port) {
  if (!port) return ''
  const info = typeof port.getInfo === 'function' ? port.getInfo() : {}
  const vid = info?.usbVendorId
  const pid = info?.usbProductId
  if (vid == null || pid == null) return 'serial:native'
  const vh = Number(vid).toString(16).padStart(4, '0')
  const ph = Number(pid).toString(16).padStart(4, '0')
  return `${vh}:${ph}`
}

export async function listPairedPrinters() {
  if (!isSupported()) return []
  const ports = await navigator.serial.getPorts()
  return ports.map((p) => ({ key: portKey(p), label: portLabel(p) }))
}

export async function setActivePrinter(key) {
  if (!key) { clearPairing(); return null }
  if (!isSupported()) return null
  const ports = await navigator.serial.getPorts()
  const match = ports.find((p) => portKey(p) === key)
  if (!match) throw new Error('That serial port is no longer paired with this browser.')
  const info = typeof match.getInfo === 'function' ? match.getInfo() : {}
  saveHint({ usbVendorId: info?.usbVendorId ?? null, usbProductId: info?.usbProductId ?? null })
  if (openPort && openPort !== match) {
    try { await openPort.close() } catch (_) {}
  }
  openPort = match
  return { key, label: portLabel(match) }
}

export function activePrinterKey() {
  const hint = loadHint()
  if (!hint || hint.usbVendorId == null || hint.usbProductId == null) return ''
  const vh = Number(hint.usbVendorId).toString(16).padStart(4, '0')
  const ph = Number(hint.usbProductId).toString(16).padStart(4, '0')
  return `${vh}:${ph}`
}

export function currentPrinterLabel() {
  return openPort ? portLabel(openPort) : ''
}

export function clearPairing() {
  try { localStorage.removeItem(STORAGE_KEY) } catch (_) {}
  if (openPort) {
    try { openPort.close() } catch (_) {}
  }
  openPort = null
}

// Return a currently-paired matching port without prompting, or null.
async function findSilentPort() {
  if (!isSupported()) return null
  const ports = await navigator.serial.getPorts()
  if (!ports.length) return null
  const hint = loadHint()
  if (hint?.usbVendorId != null && hint?.usbProductId != null) {
    const match = ports.find((p) => {
      const i = typeof p.getInfo === 'function' ? p.getInfo() : {}
      return i?.usbVendorId === hint.usbVendorId && i?.usbProductId === hint.usbProductId
    })
    if (match) return match
  }
  return ports[0] || null
}

/**
 * Ensure a serial port is paired. The actual open() happens per-print in
 * sendBytes so we don't hold the COM port hostage between prints — some
 * Windows COM-port sharing setups complain if you leave it open.
 *
 * @param {object} [opts]
 * @param {boolean}[opts.requestPair]
 */
export async function ensurePrinter({ requestPair = false } = {}) {
  if (!isSupported()) {
    throw new Error('This browser does not support Web Serial — try Chrome or Edge.')
  }
  if (!requestPair) {
    const p = await findSilentPort()
    if (p) { openPort = p; return { key: portKey(p), label: portLabel(p) } }
    throw new Error('No paired serial printer — click Connect printer to pair one.')
  }
  // Browser picker (must run from a user gesture).
  const p = await navigator.serial.requestPort()
  const info = typeof p.getInfo === 'function' ? p.getInfo() : {}
  saveHint({ usbVendorId: info?.usbVendorId ?? null, usbProductId: info?.usbProductId ?? null })
  openPort = p
  return { key: portKey(p), label: portLabel(p) }
}

// Open → write → close for each print. Baud rate is fixed at 9600 (the
// universal POS printer default) — if we ever need to configure it, add
// a printerCfg field and plumb it through `extras`.
export async function sendBytes(bytes /* , extras = {} */) {
  if (!isSupported()) throw new Error('Web Serial not supported in this browser.')
  if (!openPort) {
    const p = await findSilentPort()
    if (!p) throw new Error('No paired serial printer — pair one in Terminal Settings.')
    openPort = p
  }
  // Open per-send and close when done — safer across concurrent tabs.
  let opened = false
  try {
    await openPort.open({ baudRate: DEFAULT_BAUD })
    opened = true
  } catch (e) {
    // "Failed to open serial port" on Windows typically means another
    // process (or another browser tab) already has it.
    throw new Error(
      `Cannot open serial port: ${e?.message || e}. ` +
      `Close any other app that may have it open, then retry.`
    )
  }
  try {
    const writer = openPort.writable.getWriter()
    try {
      await writer.write(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    } finally {
      try { writer.releaseLock() } catch (_) {}
    }
    // Give the printer a beat to drain before we yank the port out.
    await new Promise((r) => setTimeout(r, 30))
  } finally {
    if (opened) {
      try { await openPort.close() } catch (_) {}
    }
  }
  return { ok: true, bytes: bytes?.length ?? 0 }
}

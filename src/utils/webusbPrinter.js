// WebUSB helper for ESC/POS thermal printers.
//
// Chrome/Edge only. The user must grant permission once per browser profile
// via a browser picker — the browser then remembers the pairing (surfaced
// through navigator.usb.getDevices() on later loads).
//
// After sale completion we call ensurePrinter() which will:
//   1. Return the already-open device, if any.
//   2. Try to find a previously-paired matching device silently.
//   3. Only prompt the browser picker if requestPair === true.

const STORAGE_KEY = 'pos_webusb_printer'
const PRINTER_CLASS = 7            // USB "printer" class code

let openDevice = null
let openEndpoint = null            // number of the bulk-OUT endpoint

export function isWebUSBSupported() {
  return typeof navigator !== 'undefined' && !!navigator.usb
}

function saveHint(dev) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      vendorId: dev.vendorId,
      productId: dev.productId,
      productName: dev.productName || '',
      manufacturerName: dev.manufacturerName || ''
    }))
  } catch (_) { /* private mode */ }
}

function loadHint() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') }
  catch (_) { return null }
}

export function clearPairing() {
  try { localStorage.removeItem(STORAGE_KEY) } catch (_) {}
  if (openDevice) {
    try { openDevice.close() } catch (_) {}
  }
  openDevice = null
  openEndpoint = null
}

// Human-readable label for a USB device — used by the "Default printer" list.
export function deviceLabel(dev) {
  if (!dev) return ''
  if (dev.productName) return dev.productName
  if (dev.manufacturerName) return dev.manufacturerName
  const vid = (dev.vendorId ?? 0).toString(16).padStart(4, '0')
  const pid = (dev.productId ?? 0).toString(16).padStart(4, '0')
  return `USB ${vid}:${pid}`
}

// Stable key for a paired device that survives page reloads. Uses vid/pid,
// since WebUSB doesn't expose serial numbers for most printers.
export function deviceKey(dev) {
  if (!dev) return ''
  const vid = (dev.vendorId ?? 0).toString(16).padStart(4, '0')
  const pid = (dev.productId ?? 0).toString(16).padStart(4, '0')
  return `${vid}:${pid}`
}

// Devices the browser has already paired with — the closest thing we can offer
// to "installed PC printers". Excludes non-printer USB gadgets when possible.
export async function listPairedPrinters() {
  if (!isWebUSBSupported()) return []
  const devices = await navigator.usb.getDevices()
  const printers = devices.filter(isPrinterDevice)
  // If we can't identify any as printer-class, still show everything paired —
  // some cheap thermal printers report as vendor-specific.
  const list = printers.length ? printers : devices
  return list.map(dev => ({
    key: deviceKey(dev),
    label: deviceLabel(dev),
    vendorId: dev.vendorId,
    productId: dev.productId
  }))
}

// Point future prints at the paired device matching `key` (vid:pid). Also
// closes any device currently open so the next sendBytes reopens the new one.
export async function setActivePrinter(key) {
  if (!key) { clearPairing(); return null }
  if (!isWebUSBSupported()) return null
  const [vidHex, pidHex] = key.split(':')
  const vid = parseInt(vidHex, 16), pid = parseInt(pidHex, 16)
  const devices = await navigator.usb.getDevices()
  const match = devices.find(d => d.vendorId === vid && d.productId === pid)
  if (!match) throw new Error('That printer is no longer paired with this browser.')
  // Persist hint; close any currently-open device so the next print re-opens.
  saveHint(match)
  if (openDevice && (openDevice.vendorId !== vid || openDevice.productId !== pid)) {
    try { openDevice.close() } catch (_) {}
    openDevice = null
    openEndpoint = null
  }
  return { key: deviceKey(match), label: deviceLabel(match) }
}

// Which paired device is currently the "default" (last saved via saveHint).
export function activePrinterKey() {
  const hint = loadHint()
  if (!hint) return ''
  const vid = (hint.vendorId ?? 0).toString(16).padStart(4, '0')
  const pid = (hint.productId ?? 0).toString(16).padStart(4, '0')
  return `${vid}:${pid}`
}

// Return a currently-paired matching device without prompting, or null.
async function findSilentDevice() {
  if (!isWebUSBSupported()) return null
  const devices = await navigator.usb.getDevices()
  if (!devices.length) return null
  const hint = loadHint()
  if (hint) {
    const match = devices.find(d =>
      d.vendorId === hint.vendorId && d.productId === hint.productId
    )
    if (match) return match
  }
  // Fall back to the first device that looks like a printer.
  return devices.find(isPrinterDevice) || devices[0] || null
}

function isPrinterDevice(dev) {
  if (dev.deviceClass === PRINTER_CLASS) return true
  for (const cfg of dev.configurations || []) {
    for (const iface of cfg.interfaces || []) {
      for (const alt of iface.alternates || []) {
        if (alt.interfaceClass === PRINTER_CLASS) return true
      }
    }
  }
  return false
}

// Locate the (interface#, alternate#, endpoint#) tuple for the bulk-OUT
// endpoint. Falls back to iface 0 alt 0 if the printer doesn't declare
// interface class 7.
function findBulkOut(dev) {
  const cfg = dev.configuration || dev.configurations?.[0]
  if (!cfg) throw new Error('Printer has no USB configuration')
  const candidates = []
  for (const iface of cfg.interfaces) {
    for (const alt of iface.alternates) {
      const isPrinter = alt.interfaceClass === PRINTER_CLASS
      for (const ep of alt.endpoints) {
        if (ep.direction === 'out' && ep.type === 'bulk') {
          candidates.push({
            interfaceNumber: iface.interfaceNumber,
            alternateSetting: alt.alternateSetting,
            endpointNumber: ep.endpointNumber,
            isPrinter
          })
        }
      }
    }
  }
  if (!candidates.length) throw new Error('No bulk-OUT endpoint found on printer')
  // Prefer endpoints on interfaces declared as printer class.
  candidates.sort((a, b) => Number(b.isPrinter) - Number(a.isPrinter))
  return candidates[0]
}

async function openAndClaim(dev) {
  if (!dev.opened) await dev.open()
  if (!dev.configuration) await dev.selectConfiguration(1)
  const ep = findBulkOut(dev)
  try {
    await dev.claimInterface(ep.interfaceNumber)
  } catch (e) {
    // On Linux/macOS a kernel driver may hold the interface. On Windows this
    // typically means WinUSB isn't bound and the user needs Zadig.
    throw new Error(
      `Cannot claim printer interface: ${e?.message || e}. ` +
      `On Windows, install the WinUSB driver (Zadig) for this printer.`
    )
  }
  if (ep.alternateSetting !== 0) {
    try {
      await dev.selectAlternateInterface(ep.interfaceNumber, ep.alternateSetting)
    } catch (_) { /* many printers don't require this */ }
  }
  openDevice = dev
  openEndpoint = ep.endpointNumber
  saveHint(dev)
  return { device: dev, endpoint: ep.endpointNumber }
}

/**
 * Ensure a printer is opened and claimed, prompting the user if necessary.
 *
 * @param {object} [opts]
 * @param {boolean}[opts.requestPair] — if true, always show the browser picker.
 */
export async function ensurePrinter({ requestPair = false } = {}) {
  if (!isWebUSBSupported()) {
    throw new Error('This browser does not support WebUSB — try Chrome or Edge.')
  }
  if (openDevice && openDevice.opened && openEndpoint != null) {
    return { device: openDevice, endpoint: openEndpoint }
  }

  if (!requestPair) {
    const dev = await findSilentDevice()
    if (dev) return openAndClaim(dev)
    throw new Error('No paired printer — click Connect printer to pair one.')
  }

  // Browser picker (must run from a user gesture).
  const dev = await navigator.usb.requestDevice({
    filters: [
      { classCode: PRINTER_CLASS },
      // Common Epson TM-* series often expose vendor-specific class.
      { vendorId: 0x04b8 },  // Epson
      { vendorId: 0x0519 },  // Star Micronics
      { vendorId: 0x0483 },  // STMicro (used by many white-label printers)
      { vendorId: 0x0416 },  // Winbond (Bixolon)
      { vendorId: 0x0dd4 },  // Custom Engineering
      { vendorId: 0x154f },  // SNBC
      { vendorId: 0x1504 },  // Bixolon
      { vendorId: 0x1cbe },  // Zjiang
      { vendorId: 0x1fc9 },  // NXP / generic ARM
      { vendorId: 0x0fe6 }   // ICS Advent / generic USB-serial
    ]
  })
  return openAndClaim(dev)
}

/**
 * Send raw bytes to the currently open printer. Ensures pairing silently
 * before writing.
 *
 * WebUSB transfers larger than ~64KB can stall on some devices — chunk to
 * be safe.
 */
export async function sendBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('sendBytes expects a Uint8Array')
  }
  const { device, endpoint } = await ensurePrinter({ requestPair: false })
  const CHUNK = 4096
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK))
    const res = await device.transferOut(endpoint, slice)
    if (res.status !== 'ok') {
      throw new Error(`Printer transfer failed: ${res.status}`)
    }
  }
}

/**
 * Human-readable label for the currently-paired printer, for UI status.
 */
export function currentPrinterLabel() {
  const hint = loadHint()
  if (!hint) return ''
  return hint.productName || hint.manufacturerName || `USB ${hint.vendorId?.toString(16)}:${hint.productId?.toString(16)}`
}

// Web Bluetooth ESC/POS thermal printer helper.
//
// Chromium only (Chrome / Edge on Android, Windows, Mac, Linux). NOT
// supported on iOS/iPadOS at all — every browser there is forced to WebKit,
// which does not expose Web Bluetooth.
//
// IMPORTANT: Only BLE (Bluetooth 4.0+ Low Energy) printers work. Classic
// Bluetooth (SPP / RFCOMM) — which is what most cheap "Bluetooth thermal
// printers" actually use — cannot be reached from any browser. When picking
// hardware, look for models advertised as "BLE" or "Bluetooth 4.0 LE".

const STORAGE_KEY = 'pos_ble_printer'

// Well-known GATT service UUIDs seen on thermal printer BLE modules. None
// of these are standardized — every manufacturer picks their own — so we
// probe the list until one exposes a writable characteristic.
const KNOWN_SERVICES = [
  0x18f0,                                          // Star Micronics SM-L200 + many white-label thermal printers
  0xff00,                                          // Xprinter / Munbyn BLE line
  0xffe0,                                          // HM-10 modules (common on cheap Chinese printers)
  0xfee7,                                          // Some Bixolon BLE
  '49535343-fe7d-4ae5-8fa9-9fafd205e455'           // Microchip RN487x ("CoolBLE")
]

let device = null
let characteristic = null

export function isSupported() {
  return typeof navigator !== 'undefined' && !!navigator.bluetooth
}

function saveHint(dev) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      id: dev.id,
      name: dev.name || ''
    }))
  } catch (_) { /* private mode */ }
}

function loadHint() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') }
  catch (_) { return null }
}

export function currentPrinterLabel() {
  const h = loadHint()
  return h?.name || ''
}

export function activePrinterKey() {
  return loadHint()?.id || ''
}

export function clearPairing() {
  try { localStorage.removeItem(STORAGE_KEY) } catch (_) {}
  if (device?.gatt?.connected) {
    try { device.gatt.disconnect() } catch (_) {}
  }
  device = null
  characteristic = null
}

async function findWritableCharacteristic(server, preferredUuid) {
  const uuids = preferredUuid ? [preferredUuid, ...KNOWN_SERVICES] : KNOWN_SERVICES
  for (const svc of uuids) {
    try {
      const service = await server.getPrimaryService(svc)
      const chars = await service.getCharacteristics()
      const writable = chars.find(c =>
        c.properties.write || c.properties.writeWithoutResponse
      )
      if (writable) return writable
    } catch (_) { /* service not present; try next */ }
  }
  return null
}

async function connectDevice(dev, preferredUuid) {
  const server = await dev.gatt.connect()
  const ch = await findWritableCharacteristic(server, preferredUuid)
  if (!ch) {
    try { dev.gatt.disconnect() } catch (_) {}
    throw new Error(
      'Paired, but no writable characteristic was found on this device. ' +
      'Confirm it is an ESC/POS-compatible BLE printer (not classic Bluetooth/SPP).'
    )
  }
  device = dev
  characteristic = ch
  saveHint(dev)
  return { device, characteristic }
}

// Web Bluetooth's getDevices() returns devices the user previously granted
// access to for this origin. Chromium 85+. Used for silent reconnect.
async function findSilentDevice() {
  if (typeof navigator.bluetooth.getDevices !== 'function') return null
  const hint = loadHint()
  const known = await navigator.bluetooth.getDevices()
  if (!known.length) return null
  if (hint) {
    const match = known.find(d => d.id === hint.id)
    if (match) return match
  }
  return known[0] || null
}

/**
 * Ensure a BLE printer is connected and ready. Options:
 *   @param {boolean} [requestPair] — always show the browser picker
 *   @param {string}  [serviceUuid] — printer-specific GATT service to probe first
 */
export async function ensurePrinter({ requestPair = false, serviceUuid = '' } = {}) {
  if (!isSupported()) {
    throw new Error('Web Bluetooth is not supported in this browser. Use Chrome or Edge on Android, Windows, Mac, or Linux (iOS is not supported).')
  }
  if (characteristic && device?.gatt?.connected) {
    return { device, characteristic }
  }
  if (!requestPair) {
    const dev = await findSilentDevice()
    if (dev) return connectDevice(dev, serviceUuid)
    throw new Error('No paired Bluetooth printer — click Connect printer to pair one.')
  }
  // Browser picker (must run from a user gesture).
  const opts = serviceUuid
    ? { filters: [{ services: [serviceUuid] }], optionalServices: KNOWN_SERVICES }
    : { acceptAllDevices: true, optionalServices: KNOWN_SERVICES }
  const dev = await navigator.bluetooth.requestDevice(opts)
  return connectDevice(dev, serviceUuid)
}

/**
 * Send raw ESC/POS bytes over the BLE write characteristic.
 *
 * BLE MTU defaults to 20 bytes; capable stacks negotiate up to 512. Chunk
 * to 180 for broad compatibility. Prefers writeWithoutResponse when the
 * characteristic supports it (much faster, and thermal printers rarely
 * NAK — the buffer is what matters).
 */
export async function sendBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('sendBytes expects a Uint8Array')
  }
  const { characteristic: ch } = await ensurePrinter({ requestPair: false })
  const CHUNK = 180
  const noResponse = ch.properties.writeWithoutResponse
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK))
    if (noResponse) {
      await ch.writeValueWithoutResponse(slice)
    } else {
      await ch.writeValueWithResponse(slice)
    }
  }
}

/**
 * Devices the browser has already granted access to for this origin. Used by
 * the settings view to populate the "Default printer" dropdown for BLE mode.
 */
export async function listPairedPrinters() {
  if (!isSupported() || typeof navigator.bluetooth.getDevices !== 'function') return []
  const known = await navigator.bluetooth.getDevices()
  return known.map(d => ({
    key: d.id,
    label: d.name || 'Unnamed Bluetooth device'
  }))
}

/**
 * Point future prints at the paired device matching `key` (device.id).
 * Disconnects any device currently open so the next sendBytes reconnects.
 */
export async function setActivePrinter(key) {
  if (!key) { clearPairing(); return null }
  if (!isSupported()) return null
  const known = await (navigator.bluetooth.getDevices?.() || Promise.resolve([]))
  const match = known.find(d => d.id === key)
  if (!match) throw new Error('That Bluetooth device is no longer paired with this browser.')
  saveHint(match)
  if (device && device.id !== match.id) {
    try { device.gatt?.disconnect() } catch (_) {}
    device = null
    characteristic = null
  }
  return { key: match.id, label: match.name || 'Unnamed Bluetooth device' }
}

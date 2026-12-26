// Dispatches printing calls to the correct backend (WebUSB, Web Bluetooth,
// or spooler helper) based on the connection the caller passes in.
//
// Every function accepts an optional `connection` argument so callers can
// override whatever default they'd otherwise use (e.g. a not-yet-saved
// draft value in Terminal Settings). When omitted, we fall back to WebUSB
// to match the grocery-pos default — the lab app exposes no printer
// Pinia store here; callers are expected to source the value from their
// own settings (TerminalSettingsView) and pass it through.
//
// This module also exports high-level helpers `printReceipt` /
// `printReading` that auto-detect the right document format from the
// printer type — thermal_* prints raw ESC/POS via the paired transport,
// regular_* renders a PDF and routes it through the print helper's
// silent-print PDF endpoint. Callers that use these two functions don't
// need to know about buildReceiptBytes vs buildReceiptPdf at all.

import * as usb from './webusbPrinter'
import * as ble from './blePrinter'
import * as spooler from './spoolerPrinter'
import * as networkBackend from './networkPrinter'
import * as serialBackend from './serialPrinter'
import {
  buildReceiptBytes, buildOpenDrawerBytes, buildReadingBytes,
  buildXZReadingBytes,
  renderLogoBytes, dotsForPaper
} from './escpos'

// Regular (non-thermal) printer types trigger the PDF branch. Inlined
// here so this check doesn't pull the jsPDF chunk into the base bundle —
// the actual PDF renderer is dynamically imported only when we need it.
export function isRegularPrinterType(printerType) {
  return String(printerType || '').startsWith('regular_')
}

// Map any connection value to a concrete backend. 'spooler' and 'network'
// both talk to the localhost helper (POS Print Helper); 'serial' uses
// Web Serial (navigator.serial, no helper). WebUSB stays the final
// fallback — unknown values should never happen in practice (the terminal
// DTO enum guards it), but a known transport beats an undefined call.
function pickBackend(connection) {
  const conn = connection ?? 'usb'
  if (conn === 'bluetooth') return ble
  if (conn === 'spooler') return spooler
  if (conn === 'network') return networkBackend
  if (conn === 'serial') return serialBackend
  return usb
}

export function isSupported(connection) {
  const be = pickBackend(connection)
  if (be === ble) return ble.isSupported()
  if (be === spooler) return spooler.isSupported()
  if (be === networkBackend) return networkBackend.isSupported()
  if (be === serialBackend) return serialBackend.isSupported()
  return usb.isWebUSBSupported()
}

// Re-export the spooler's async liveness probe so Terminal Settings can call
// it directly to render a live "helper detected" pill. Network mode uses
// the same helper, so the spooler probe doubles as the network probe.
export { probeHelper as probeSpoolerHelper } from './spoolerPrinter'

export function currentPrinterLabel(connection, extras) {
  const be = pickBackend(connection)
  // Network's label is derived from extras (host:port on the terminal
  // record) rather than from paired-device state; every other backend
  // ignores the argument.
  return be.currentPrinterLabel ? be.currentPrinterLabel(extras) : ''
}

export function activePrinterKey(connection) {
  const be = pickBackend(connection)
  return be.activePrinterKey ? be.activePrinterKey() : ''
}

export function clearPairing(connection) {
  return pickBackend(connection).clearPairing()
}

// `extras` carries transport-specific values the caller sourced from the
// terminal record: { printerIp, printerPort } today. Backends that don't
// need it ignore the argument.
export function ensurePrinter(opts = {}, connection, extras) {
  return pickBackend(connection).ensurePrinter(opts, extras)
}

export function sendBytes(bytes, connection, extras) {
  return pickBackend(connection).sendBytes(bytes, extras)
}

export async function listPairedPrinters(connection) {
  const be = pickBackend(connection)
  return be.listPairedPrinters ? be.listPairedPrinters() : []
}

export async function setActivePrinter(key, connection) {
  const be = pickBackend(connection)
  return be.setActivePrinter ? be.setActivePrinter(key) : null
}

// ─── High-level dispatchers ─────────────────────────────────────────────
// These are the preferred entry points for view code. They take an explicit
// printerCfg, pick ESC/POS vs PDF, and route to the right transport so
// callers don't have to duplicate that decision tree.

// Fetch a pre-fetched-logo argument in the format the chosen renderer expects.
// escpos wants a 1-bit raster Uint8Array; jsPDF wants a data: URL. Fetched
// here so callers only pass the tenant object and don't need to know the
// downstream format.
async function loadLogoForRenderer(tenant, printerCfg, assetUrl) {
  if (!tenant?.showLogoOnReceipt || !tenant?.logo) return null
  if (isRegularPrinterType(printerCfg?.printerType)) {
    const { loadLogoDataUrl } = await import('./receiptPdf')
    return { pdfLogo: await loadLogoDataUrl(assetUrl(tenant.logo)) }
  }
  return { escposLogo: await renderLogoBytes(assetUrl(tenant.logo), dotsForPaper(printerCfg?.printerType)) }
}

/**
 * Print a completed sale receipt. Handles both thermal (ESC/POS) and
 * regular (PDF) printers based on printerCfg.printerType.
 *
 * @param {object} receipt   — receipt payload (grocery sale shape or lab PaymentsView shape)
 * @param {object} tenant    — tenantStore.current
 * @param {object} printerCfg — { printerType, printerConnection, receiptCopies, openCashDrawer }
 * @param {object} [opts]
 * @param {number}  [opts.copies]      — override printerCfg.receiptCopies
 * @param {boolean} [opts.openDrawer]  — send drawer pulse (thermal only; ignored on regular)
 * @param {Function}[opts.assetUrl]    — pass api/client's assetUrl so we can fetch the logo
 * @param {string}  [opts.connection]  — force a specific connection (Terminal Settings draft override)
 */
export async function printReceipt(receipt, tenant, printerCfg, opts = {}) {
  const connection = opts.connection ?? printerCfg?.printerConnection
  const assetUrl = opts.assetUrl || ((u) => u)

  if (isRegularPrinterType(printerCfg?.printerType)) {
    // PDF path — always routes to the spooler transport regardless of the
    // saved connection value (regular printers only reach us via Windows).
    await spooler.ensurePrinter({ requestPair: false })
    const { buildReceiptPdf } = await import('./receiptPdf')
    const logoBits = await loadLogoForRenderer(tenant, printerCfg, assetUrl)
    const pdf = buildReceiptPdf(receipt, tenant, printerCfg, {
      copies: opts.copies,
      logoDataUrl: logoBits?.pdfLogo || null
    })
    return spooler.sendPdfBytes(pdf)
  }

  // ESC/POS path.
  const extras = extrasFromCfg(printerCfg)
  await ensurePrinter({ requestPair: false }, connection, extras)
  const logoBits = await loadLogoForRenderer(tenant, printerCfg, assetUrl)
  const bytes = buildReceiptBytes(receipt, tenant, printerCfg, {
    copies: opts.copies,
    openDrawer: !!opts.openDrawer,
    logoBytes: logoBits?.escposLogo || null
  })
  return sendBytes(bytes, connection, extras)
}

/**
 * Print an X- or Z-Reading. Same dispatch rule as printReceipt. Kept for
 * parity with the grocery-pos stack — lab-app's reports view may wire this
 * up later.
 */
export async function printReading(payload, tenant, printerCfg, opts = {}) {
  const connection = opts.connection ?? printerCfg?.printerConnection

  if (isRegularPrinterType(printerCfg?.printerType)) {
    await spooler.ensurePrinter({ requestPair: false })
    const { buildReadingPdf } = await import('./receiptPdf')
    const pdf = buildReadingPdf(payload, tenant, printerCfg, { copies: opts.copies })
    return spooler.sendPdfBytes(pdf)
  }

  const extras = extrasFromCfg(printerCfg)
  await ensurePrinter({ requestPair: false }, connection, extras)
  const bytes = buildReadingBytes(payload, tenant, printerCfg, { copies: opts.copies })
  return sendBytes(bytes, connection, extras)
}

/**
 * Print an X-Reading or Z-Reading for the current shift. Same dispatch rule
 * as printReceipt: regular_* printer types go through the spooler as PDF,
 * everything else prints raw ESC/POS via the configured transport.
 *
 * @param {object} payload    — shift summary payload from the reports endpoint
 * @param {object} tenant     — tenantStore.current
 * @param {object} printerCfg — { printerType, printerConnection, receiptCopies }
 * @param {object} opts
 * @param {'x-reading'|'z-reading'} opts.reportType
 * @param {number|null} [opts.openingCash]
 * @param {number}      [opts.closingCash]  — Z-reading only
 * @param {Date|string} [opts.reportedAt]
 * @param {number}      [opts.copies]
 * @param {string}      [opts.connection]   — override saved connection
 */
export async function printXZReading(payload, tenant, printerCfg, opts = {}) {
  const connection = opts.connection ?? printerCfg?.printerConnection
  const copies = Math.max(1, Number(opts.copies || printerCfg?.receiptCopies || 1))

  if (isRegularPrinterType(printerCfg?.printerType)) {
    await spooler.ensurePrinter({ requestPair: false })
    const { buildXZReadingPdf } = await import('./receiptPdf')
    const pdf = buildXZReadingPdf(payload, tenant, {
      reportType: opts.reportType,
      openingCash: opts.openingCash,
      closingCash: opts.closingCash,
      reportedAt: opts.reportedAt,
      printer: printerCfg,
      // PDF carries all copies internally as repeated pages — one call.
      copies
    })
    return spooler.sendPdfBytes(pdf)
  }

  const extras = extrasFromCfg(printerCfg)
  await ensurePrinter({ requestPair: false }, connection, extras)
  const bytes = buildXZReadingBytes(payload, tenant, {
    reportType: opts.reportType,
    openingCash: opts.openingCash,
    closingCash: opts.closingCash,
    reportedAt: opts.reportedAt,
    printer: printerCfg,
    copies
  })
  return sendBytes(bytes, connection, extras)
}

/**
 * Kick the cash drawer. Regular printers have no drawer wiring, so this
 * is a no-op on regular_* types — callers can still call it unconditionally.
 */
export async function openCashDrawer(printerCfg, opts = {}) {
  if (isRegularPrinterType(printerCfg?.printerType)) return null
  const connection = opts.connection ?? printerCfg?.printerConnection
  const extras = extrasFromCfg(printerCfg)
  await ensurePrinter({ requestPair: false }, connection, extras)
  return sendBytes(buildOpenDrawerBytes(), connection, extras)
}

// Pull the transport-specific pass-through values off a printerCfg so we
// don't repeat the mapping in every dispatcher. Everyone ignores keys
// their backend doesn't care about.
function extrasFromCfg(printerCfg) {
  return {
    printerIp: printerCfg?.printerIp ?? null,
    printerPort: printerCfg?.printerPort ?? null,
  }
}

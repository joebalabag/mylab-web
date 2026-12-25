// PDF receipt renderer for regular (non-thermal) printers.
//
// Produces a PDF Uint8Array from the same receipt / reading data model
// escpos.js consumes, so the caller only decides "which format do I want"
// — the source of truth for the receipt is the shared payload shape.
//
// Uses jsPDF's built-in Helvetica so no font embedding is required. Layout
// is intentionally receipt-flavoured (header block, item table, totals,
// footer) rather than a formal invoice — the operator is still printing
// a proof-of-sale, just on A4/Letter stock.
//
// Ported 1:1 from the grocery-pos receiptPdf.js with lab-shape field
// tolerance: the receipt payload may arrive in either the grocery sale
// shape or the lab PaymentsView shape. See the `??` fallbacks inline.

import { jsPDF } from 'jspdf'

// Paper sizes in millimetres. jsPDF's built-in 'a4' / 'letter' formats use
// these dimensions; we spell them out here because we also compute margins
// against them.
const PAPER_SIZES = {
  regular_a4:     { format: 'a4',     widthMm: 210,  heightMm: 297 },
  regular_letter: { format: 'letter', widthMm: 215.9, heightMm: 279.4 }
}

// Point sizes tuned to fit a busy receipt (~15 line items) on one page.
// Everything scales relative to BODY_PT so tweaking one number reflows the
// whole layout.
const BODY_PT   = 10
const SMALL_PT  = 9
const HEADER_PT = 14
const TOTAL_PT  = 12

const MARGIN_MM = 18   // comfortable A4 margin; leaves ~174mm printable

function paperFor(printerType) {
  return PAPER_SIZES[printerType] || PAPER_SIZES.regular_a4
}

function formatMoney(n) {
  const v = Number(n || 0)
  return 'P' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatDateTime(v) {
  const d = v instanceof Date ? v : new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  return d.toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit',
    hour12: true
  })
}

function formatDateOnly(v) {
  const d = v instanceof Date ? v : new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

function splitTerminalRef(fullRef) {
  const m = String(fullRef || '').match(/^(\d+)-(.+)$/)
  return m ? { terminal: m[1], ref: m[2] } : { terminal: '', ref: String(fullRef || '') }
}

// Thin cursor object that tracks the current y-position and offers helpers
// for laying out text top-down. Keeps the render functions readable — no
// manual y+=lineHeight bookkeeping at every call site.
function makeCursor(doc, paper) {
  const printableWidth = paper.widthMm - MARGIN_MM * 2
  const state = { y: MARGIN_MM, x: MARGIN_MM, width: printableWidth }

  function line(text, opts = {}) {
    const size = opts.size || BODY_PT
    const bold = !!opts.bold
    const align = opts.align || 'left'
    doc.setFont('helvetica', bold ? 'bold' : 'normal')
    doc.setFontSize(size)
    const lineHeight = size * 0.42   // point-size → mm approximation (matches jsPDF default leading)
    const x = align === 'center' ? state.x + state.width / 2
            : align === 'right'  ? state.x + state.width
            : state.x
    doc.text(String(text ?? ''), x, state.y + lineHeight * 0.75, { align })
    state.y += lineHeight + (opts.gap ?? 0)
  }

  function leftRight(left, right, opts = {}) {
    const size = opts.size || BODY_PT
    const bold = !!opts.bold
    doc.setFont('helvetica', bold ? 'bold' : 'normal')
    doc.setFontSize(size)
    const lineHeight = size * 0.42
    doc.text(String(left ?? ''), state.x, state.y + lineHeight * 0.75, { align: 'left' })
    doc.text(String(right ?? ''), state.x + state.width, state.y + lineHeight * 0.75, { align: 'right' })
    state.y += lineHeight + (opts.gap ?? 0)
  }

  function divider(opts = {}) {
    const gap = opts.gap ?? 1
    doc.setDrawColor(180)
    doc.setLineWidth(0.15)
    doc.line(state.x, state.y + gap / 2, state.x + state.width, state.y + gap / 2)
    state.y += gap + 1
  }

  function spacer(mmAmount = 2) { state.y += mmAmount }

  function wrap(text, opts = {}) {
    const size = opts.size || BODY_PT
    const bold = !!opts.bold
    doc.setFont('helvetica', bold ? 'bold' : 'normal')
    doc.setFontSize(size)
    const lines = doc.splitTextToSize(String(text ?? ''), state.width)
    for (const l of lines) line(l, { size, bold })
  }

  return { state, line, leftRight, divider, spacer, wrap }
}

/**
 * Render a receipt payload to a PDF Uint8Array.
 *
 * Accepts either the grocery sale shape or the lab PaymentsView shape —
 * see the `??` fallbacks below for the mapping.
 *
 * @param {object} receipt  — sale/payment payload
 * @param {object} tenant   — tenantStore.current
 * @param {object} printer  — printer settings; only printerType / receiptCopies are read
 * @param {object} [opts]
 * @param {number}  [opts.copies]      — override printer.receiptCopies
 * @param {string}  [opts.logoDataUrl] — pre-fetched logo as a data: URL (see loadLogoDataUrl)
 * @returns {Uint8Array} — PDF file bytes, one page per copy
 */
export function buildReceiptPdf(receipt, tenant, printer, opts = {}) {
  const paper = paperFor(printer?.printerType)
  const copies = Math.max(1, Number(opts.copies || printer?.receiptCopies || 1))

  const doc = new jsPDF({ unit: 'mm', format: paper.format, orientation: 'portrait' })

  for (let copy = 0; copy < copies; copy++) {
    if (copy > 0) doc.addPage(paper.format, 'portrait')
    renderReceiptPage(doc, paper, receipt, tenant, opts)
  }

  return new Uint8Array(doc.output('arraybuffer'))
}

function renderReceiptPage(doc, paper, receipt, tenant, opts) {
  const c = makeCursor(doc, paper)

  // Cross-shape field resolution. Lab payloads use `payment_number`/
  // `payment_date`/`created_by`; grocery uses `ref`/`at`/`cashier`.
  const refValue = receipt?.ref ?? receipt?.payment_number
  const atValue  = receipt?.at  ?? receipt?.payment_date
  const cashier  = receipt?.cashier ?? receipt?.created_by ?? ''
  const subtotal = receipt?.subtotal
  const discount = receipt?.discount ?? receipt?.discount_amount
  const total    = receipt?.total
  const paid     = receipt?.paid    ?? receipt?.amount_tendered
  const change   = receipt?.change  ?? receipt?.change_amount
  const payLabel = String(receipt?.payment ?? receipt?.payment_method ?? 'CASH').toUpperCase()

  // Logo — centered, max 30mm tall so it doesn't dominate the page. Skipped
  // silently if the caller didn't pre-fetch it (async logo loading stays
  // out of the PDF builder for parity with escpos.js).
  if (opts?.logoDataUrl && tenant?.showLogoOnReceipt) {
    try {
      const maxH = 25
      const maxW = 60
      const props = doc.getImageProperties(opts.logoDataUrl)
      const ratio = props.width / props.height
      let w = maxW, h = maxW / ratio
      if (h > maxH) { h = maxH; w = maxH * ratio }
      const x = c.state.x + (c.state.width - w) / 2
      doc.addImage(opts.logoDataUrl, 'PNG', x, c.state.y, w, h)
      c.state.y += h + 2
    } catch (_) { /* bad image URL — skip silently */ }
  }

  // Header block: either the store's structured info or their custom text.
  if (tenant?.useCustomReceiptHeader) {
    if (tenant?.customReceiptHeader) {
      for (const ln of String(tenant.customReceiptHeader).split(/\r?\n/)) {
        c.line(ln, { align: 'center', size: BODY_PT })
      }
    }
  } else {
    c.line(tenant?.name || '', { align: 'center', bold: true, size: HEADER_PT })
    if (tenant?.legalName) c.line(tenant.legalName, { align: 'center', size: SMALL_PT })
    const addressLines = [
      tenant?.address1,
      tenant?.address2,
      [tenant?.city, tenant?.province].filter(Boolean).join(', '),
      [tenant?.postalCode, tenant?.country].filter(Boolean).join(' ')
    ].filter(Boolean)
    for (const ln of addressLines) c.line(ln, { align: 'center', size: SMALL_PT })
    if (tenant?.phone) c.line(`Tel: ${tenant.phone}`, { align: 'center', size: SMALL_PT })
    if (tenant?.email) c.line(tenant.email, { align: 'center', size: SMALL_PT })
    if (tenant?.showTinOnReceipt && tenant?.tin) {
      c.line(`TIN: ${tenant.tin} - ${tenant.vatRegistered ? 'VAT-Reg' : 'Non-VAT'}`,
             { align: 'center', size: SMALL_PT })
    }
    if (tenant?.receiptHeader) {
      c.spacer(1)
      c.line(tenant.receiptHeader, { align: 'center', bold: true, size: BODY_PT })
    }
  }

  c.spacer(2)
  c.divider()

  // Meta lines
  const refParts = splitTerminalRef(refValue)
  const termDisplay = refParts.terminal || tenant?.terminalId || ''
  c.line(formatDateTime(atValue), { size: SMALL_PT })
  c.line(`Cashier: ${cashier}`, { size: SMALL_PT })
  c.line(`Ref: ${refParts.ref}   Terminal: ${termDisplay}`, { size: SMALL_PT })

  if (receipt?.tableNo || receipt?.customerName || receipt?.guests) {
    c.divider()
    if (receipt.tableNo)      c.leftRight('Table',    String(receipt.tableNo), { size: SMALL_PT })
    if (receipt.customerName) c.leftRight('Customer', receipt.customerName,    { size: SMALL_PT })
    if (receipt.guests)       c.leftRight('Guests',   String(receipt.guests),  { size: SMALL_PT })
    if (receipt.orderNote)    c.wrap(`Note: ${receipt.orderNote}`, { size: SMALL_PT })
  }

  c.divider()

  // Item table. Two-column layout: description on the left (wraps), price
  // on the right (right-aligned). Uses raw doc.text so we can wrap the
  // name while keeping the price fixed on the first line.
  //
  // Lab items carry `line_selling_price` as the final line total; grocery
  // items carry `subtotal`. Either works.
  const priceColWidth = 30
  const nameColWidth = c.state.width - priceColWidth
  doc.setFontSize(BODY_PT)
  for (const it of (receipt?.items || [])) {
    doc.setFont('helvetica', 'normal')
    // Grocery items use `qty`, lab payment items use `quantity`. Default
    // to 1 when neither is present — single-unit is the lab convention.
    const rawQty = Number(it.qty ?? it.quantity)
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1
    const unit = Number(it.price ?? it.unit_price) || 0
    const lineTotal = Number(it.subtotal ?? it.line_selling_price) || 0
    const label = `${qty} x ${it.name || it.code || `Item #${it.productId}`}`
    const lines = doc.splitTextToSize(label, nameColWidth - 2)
    const lineHeight = BODY_PT * 0.42
    doc.text(lines[0], c.state.x, c.state.y + lineHeight * 0.75)
    doc.text(formatMoney(lineTotal), c.state.x + c.state.width, c.state.y + lineHeight * 0.75, { align: 'right' })
    c.state.y += lineHeight
    for (let i = 1; i < lines.length; i++) {
      doc.text(lines[i], c.state.x, c.state.y + lineHeight * 0.75)
      c.state.y += lineHeight
    }
    if (qty > 1 && unit > 0) {
      doc.setFontSize(SMALL_PT)
      const smallH = SMALL_PT * 0.42
      doc.text(`@ ${formatMoney(unit)}`, c.state.x, c.state.y + smallH * 0.75)
      c.state.y += smallH
      doc.setFontSize(BODY_PT)
    }
  }

  c.divider()

  // Totals
  c.leftRight('Subtotal', formatMoney(subtotal))
  if (Number(discount || 0) > 0) {
    c.leftRight('Discount', '- ' + formatMoney(discount))
  }
  c.leftRight('TOTAL', formatMoney(total), { bold: true, size: TOTAL_PT })

  c.spacer(1)

  c.leftRight(payLabel, formatMoney(paid))
  if (payLabel === 'EWALLET') {
    if (receipt?.ewalletProvider) c.leftRight('Provider', receipt.ewalletProvider, { size: SMALL_PT })
    if (receipt?.ewalletRef)      c.leftRight('Ref #',    receipt.ewalletRef,     { size: SMALL_PT })
  }
  if (payLabel === 'CASH') {
    c.leftRight('Change', formatMoney(change))
  }

  // Footer
  if (tenant?.useCustomReceiptFooter) {
    if (tenant?.customReceiptFooter) {
      c.spacer(3)
      c.divider()
      for (const ln of String(tenant.customReceiptFooter).split(/\r?\n/)) {
        c.line(ln, { align: 'center', size: SMALL_PT })
      }
    }
  } else {
    if (tenant?.receiptFooter) {
      c.spacer(3)
      c.divider()
      for (const ln of String(tenant.receiptFooter).split(/\r?\n/)) {
        c.line(ln, { align: 'center', size: SMALL_PT })
      }
    }
  }
}

/**
 * Render an X- or Z-Reading to PDF bytes. Mirrors buildReadingBytes in
 * escpos.js so a store on a regular printer sees the same reading layout.
 */
export function buildReadingPdf(payload, tenant, printer, opts = {}) {
  const paper = paperFor(printer?.printerType)
  const copies = Math.max(1, Number(opts.copies || 1))
  const doc = new jsPDF({ unit: 'mm', format: paper.format, orientation: 'portrait' })

  for (let copy = 0; copy < copies; copy++) {
    if (copy > 0) doc.addPage(paper.format, 'portrait')
    renderReadingPage(doc, paper, payload, tenant)
  }
  return new Uint8Array(doc.output('arraybuffer'))
}

function renderReadingPage(doc, paper, payload, tenant) {
  const c = makeCursor(doc, paper)
  // 'eod' uses the X-reading body but with its own header + date label so
  // night-shift close-outs are easy to spot and show both calendar dates.
  const isEod = payload?.kind === 'eod'
  const kind = payload?.kind === 'z' ? 'Z' : 'X'
  const headerTitle = isEod ? 'END OF DAY' : `${kind}-READING`
  const headerSub   = isEod
    ? 'SHIFT TOTALS'
    : (kind === 'Z' ? 'END OF DAY CLOSE-OUT' : 'MID-DAY SNAPSHOT')

  c.line(headerTitle, { align: 'center', bold: true, size: HEADER_PT })
  c.line(headerSub,   { align: 'center', size: SMALL_PT })
  c.spacer(2)

  if (tenant?.name) c.line(tenant.name, { align: 'center', bold: true, size: BODY_PT })
  if (tenant?.legalName) c.line(tenant.legalName, { align: 'center', size: SMALL_PT })
  const addressLines = [
    tenant?.address1,
    tenant?.address2,
    [tenant?.city, tenant?.province].filter(Boolean).join(', '),
    [tenant?.postalCode, tenant?.country].filter(Boolean).join(' ')
  ].filter(Boolean)
  for (const ln of addressLines) c.line(ln, { align: 'center', size: SMALL_PT })
  if (tenant?.tin) c.line(`TIN: ${tenant.tin}`, { align: 'center', size: SMALL_PT })

  c.spacer(2)
  c.divider()

  c.leftRight('Business date',
              formatDateOnly(payload?.businessDate),
              { size: SMALL_PT })
  if (isEod && payload?.shiftWindowLabel) {
    c.leftRight('Shift window', payload.shiftWindowLabel, { size: SMALL_PT })
  }
  c.leftRight('Printed at',     formatDateTime(payload?.printedAt),      { size: SMALL_PT })
  c.leftRight('Cashier',        payload?.cashier || '—',                 { size: SMALL_PT })
  c.leftRight('Terminal',       String(payload?.terminalNumber ?? '—'),  { size: SMALL_PT })
  c.leftRight('Reading #',      payload?.readingNumber || ' ',           { size: SMALL_PT })
  c.leftRight('Beginning OR',   payload?.beginningRef || '—',            { size: SMALL_PT })
  c.leftRight('Ending OR',      payload?.endingRef || '—',               { size: SMALL_PT })

  c.divider()
  c.line('SALES', { bold: true })
  c.leftRight('Gross sales',    formatMoney(payload?.grossSales))
  c.leftRight('Less: Discount', '- ' + formatMoney(payload?.discountTotal))
  c.leftRight('Less: Voids',    '- ' + formatMoney(payload?.voidAmount))
  c.leftRight('NET SALES',      formatMoney(payload?.netSales), { bold: true, size: TOTAL_PT })

  c.divider()
  c.line('PAYMENTS', { bold: true })
  const p = payload?.payments || {}
  const pc = payload?.paymentCounts || {}
  c.leftRight(`Cash (${pc.CASH || 0})`,        formatMoney(p.CASH))
  c.leftRight(`Card (${pc.CARD || 0})`,        formatMoney(p.CARD))
  c.leftRight(`E-Wallet (${pc.EWALLET || 0})`, formatMoney(p.EWALLET))
  if ((pc.OTHER || 0) > 0) {
    c.leftRight(`Other (${pc.OTHER})`, formatMoney(p.OTHER))
  }

  c.divider()
  c.line('TRANSACTIONS', { bold: true })
  c.leftRight('Completed',   String(payload?.txCompleted ?? 0))
  c.leftRight('Voided',      String(payload?.txVoided ?? 0))
  c.leftRight('Items sold',  String(payload?.itemsSold ?? 0))
  c.leftRight('Avg ticket',  formatMoney(payload?.avgTicket))

  c.divider()
  c.line('CASHIER OPENING', { bold: true })
  c.leftRight('Opening float', formatMoney(payload?.openingFloat))
  if (payload?.shiftStartAt)      c.leftRight('Shift start', formatDateTime(payload.shiftStartAt))
  if (payload?.shiftEndAt)        c.leftRight('Shift end',   formatDateTime(payload.shiftEndAt))
  if (payload?.lastTransactionAt) c.leftRight('Last tx',     formatDateTime(payload.lastTransactionAt))
  if (payload?.shiftLabel)        c.leftRight('Shift label', payload.shiftLabel)

  c.divider()
  c.line('CASH ACCOUNTABILITY', { bold: true })
  c.leftRight('Opening float',       formatMoney(payload?.openingFloat))
  c.leftRight('+ Cash sales',        formatMoney(payload?.cashSales))
  c.leftRight('- Disbursements',     formatMoney(payload?.cashDisbursements))
  c.leftRight('Expected in drawer',  formatMoney(payload?.expectedCash), { bold: true })

  c.divider()
  c.line('EXPENSES', { bold: true })
  c.leftRight(`Total (${payload?.expenseCount || 0})`, formatMoney(payload?.expenseTotal))

  c.divider()
  c.line('NET SUMMARY', { bold: true })
  c.leftRight('Expected in drawer', formatMoney(payload?.expectedCash))
  c.leftRight('- Total expenses',   '- ' + formatMoney(payload?.expenseTotal))
  c.leftRight('NET',                formatMoney(payload?.netSummary), { bold: true, size: TOTAL_PT })

  c.spacer(4)
  c.line(isEod ? '— End of Day Report —' : `— End of ${kind}-Reading —`,
         { align: 'center', size: SMALL_PT })
}

// Time-only "09:12 AM" — matches the ESC/POS builder.
function formatTimeOnly(v) {
  const d = v instanceof Date ? v : new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
}

// Local method-label resolver — mirrors escpos.js. Imported lazily to avoid
// a module-load cycle with api/payments.
import { PAYMENT_METHOD_LABELS } from '../api/payments'
function methodLabel(code) {
  if (PAYMENT_METHOD_LABELS && PAYMENT_METHOD_LABELS[code]) return PAYMENT_METHOD_LABELS[code]
  return String(code || '')
    .split(/[_\s-]+/)
    .map(w => w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '')
    .join(' ')
}

/**
 * Render an X- or Z-Reading to PDF bytes. Mirrors buildXZReadingBytes in
 * escpos.js so an operator on a regular printer sees the same layout.
 *
 * @param {object} payload   — shift summary payload
 * @param {object} tenant    — tenantStore.current
 * @param {object} [opts]
 * @param {'x-reading'|'z-reading'} [opts.reportType]
 * @param {number|null} [opts.openingCash]
 * @param {number}      [opts.closingCash]
 * @param {Date|string} [opts.reportedAt]
 * @param {object}      [opts.printer] — pass printerCfg for paper resolution
 * @param {number}      [opts.copies]
 */
export function buildXZReadingPdf(payload, tenant, opts = {}) {
  const paper = paperFor(opts?.printer?.printerType)
  const copies = Math.max(1, Number(opts.copies || 1))
  const doc = new jsPDF({ unit: 'mm', format: paper.format, orientation: 'portrait' })

  for (let copy = 0; copy < copies; copy++) {
    if (copy > 0) doc.addPage(paper.format, 'portrait')
    renderXZReadingPage(doc, paper, payload, tenant, opts)
  }
  return new Uint8Array(doc.output('arraybuffer'))
}

function renderXZReadingPage(doc, paper, payload, tenant, opts) {
  const c = makeCursor(doc, paper)
  const isZ = opts?.reportType === 'z-reading'
  const bannerText = isZ ? '***  Z-READING  ***' : '***  X-READING  ***'

  const terminal = payload?.terminal || null
  const cashier  = payload?.cashier  || null
  const byMethod = Array.isArray(payload?.by_method) ? payload.by_method : []

  const hasOpening = opts?.openingCash != null
  const openingCash = hasOpening ? Number(opts.openingCash) : 0
  const hasClosing = isZ && opts?.closingCash != null
  const closingCash = hasClosing ? Number(opts.closingCash) : 0

  const cashTotal    = Number(payload?.cash_total || 0)
  const expectedCash = openingCash + cashTotal
  const overShort    = hasClosing ? (closingCash - expectedCash) : 0

  // Tenant header
  if (tenant?.useCustomReceiptHeader) {
    if (tenant?.customReceiptHeader) {
      for (const ln of String(tenant.customReceiptHeader).split(/\r?\n/)) {
        c.line(ln, { align: 'center', size: BODY_PT })
      }
    }
  } else {
    c.line(tenant?.name || '', { align: 'center', bold: true, size: HEADER_PT })
    if (tenant?.legalName) c.line(tenant.legalName, { align: 'center', size: SMALL_PT })
    const addressLines = [
      tenant?.address1,
      tenant?.address2,
      [tenant?.city, tenant?.province].filter(Boolean).join(', '),
      [tenant?.postalCode, tenant?.country].filter(Boolean).join(' ')
    ].filter(Boolean)
    for (const ln of addressLines) c.line(ln, { align: 'center', size: SMALL_PT })
    if (tenant?.phone) c.line(`Tel: ${tenant.phone}`, { align: 'center', size: SMALL_PT })
    if (tenant?.showTinOnReceipt && tenant?.tin) {
      c.line(`TIN: ${tenant.tin} - ${tenant.vatRegistered ? 'VAT-Reg' : 'Non-VAT'}`,
             { align: 'center', size: SMALL_PT })
    }
  }

  c.spacer(2)
  c.line(bannerText, { align: 'center', bold: true, size: HEADER_PT })
  c.divider()

  const termLabel = terminal
    ? `#${terminal.terminal_number ?? '—'}${terminal.printer_name ? ` (${terminal.printer_name})` : ''}`
    : '—'
  c.leftRight('Terminal:',  termLabel,                                { size: SMALL_PT })
  c.leftRight('Cashier:',   cashier?.name || '—',                     { size: SMALL_PT })
  c.leftRight('Date:',      formatDateOnly(payload?.business_date),   { size: SMALL_PT })
  c.leftRight('First txn:', formatTimeOnly(payload?.first_payment_at) || '—', { size: SMALL_PT })
  c.leftRight('Last txn:',  formatTimeOnly(payload?.last_payment_at)  || '—', { size: SMALL_PT })
  c.leftRight('Printed:',   formatTimeOnly(opts?.reportedAt),         { size: SMALL_PT })

  c.divider()

  if (hasOpening) {
    c.leftRight('Opening cash:', formatMoney(openingCash))
    c.divider()
  }

  c.line('PAYMENT METHOD BREAKDOWN', { bold: true })
  if (byMethod.length === 0) {
    c.line('  (no transactions)', { size: SMALL_PT })
  } else {
    for (const row of byMethod) {
      const label = methodLabel(row.payment_method)
      const count = Number(row.count || 0)
      const amount = Number(row.amount || 0)
      c.leftRight(`  ${label}  x ${count}`, formatMoney(amount))
    }
  }

  c.divider()

  c.leftRight('Subtotal:',   formatMoney(payload?.subtotal_total))
  c.leftRight('Discounts:',  formatMoney(payload?.discount_total))
  c.leftRight('Gross total:', formatMoney(payload?.gross_total), { bold: true, size: TOTAL_PT })

  c.divider()

  c.leftRight('Cash collected:',     formatMoney(payload?.cash_total))
  c.leftRight('Non-cash collected:', formatMoney(payload?.non_cash_total))
  if (hasOpening) {
    c.leftRight('Expected in drawer:', formatMoney(expectedCash))
  }
  c.leftRight(`Voids:  x ${Number(payload?.void_count || 0)}`,
              formatMoney(payload?.void_total))

  if (hasClosing) {
    c.divider()
    c.leftRight('Closing cash:', formatMoney(closingCash))
    const sign = overShort < 0 ? '- ' : ''
    c.leftRight('Over / short:', sign + formatMoney(Math.abs(overShort)))
  }

  c.divider()

  if (isZ) {
    c.spacer(10)
    c.line('_______________________',    { align: 'center', size: SMALL_PT })
    c.line('Cashier signature',          { align: 'center', size: SMALL_PT })
    c.spacer(6)
    c.line('_______________________',    { align: 'center', size: SMALL_PT })
    c.line('Manager signature',          { align: 'center', size: SMALL_PT })
  }
}

/**
 * Fetch a tenant logo URL and return it as a data: URL suitable for
 * doc.addImage. Mirrors escpos.renderLogoBytes' contract: returns null on
 * any failure so the caller doesn't need to try/catch.
 */
export async function loadLogoDataUrl(url) {
  if (!url) return null
  try {
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) return null
    const blob = await res.blob()
    return await new Promise((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(fr.result)
      fr.onerror = () => reject(fr.error)
      fr.readAsDataURL(blob)
    })
  } catch (_) {
    return null
  }
}

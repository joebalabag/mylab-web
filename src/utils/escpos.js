// ESC/POS receipt byte builder.
//
// Produces a Uint8Array of raw printer commands for a 58mm (32 char) or
// 80mm (42 char) thermal printer. The output is what you'd stream over
// WebUSB / a bulk-OUT endpoint on a standard ESC/POS printer.
//
// Ported 1:1 from the grocery-pos escpos.js with lab-shape field tolerance:
// the receipt payload may arrive in either the grocery sale shape (`ref`,
// `at`, `cashier`, `items[].subtotal`, …) or the lab PaymentsView shape
// (`payment_number`, `payment_date`, `created_by`, `items[].line_selling_price`,
// `discount_amount`, `amount_tendered`, `change_amount`, `payment_method`).
// Each cross-shape read is annotated inline so a reader can trace which
// field flavour it accepts.

const ESC = 0x1B
const GS  = 0x1D
const LF  = 0x0A

// Non-ASCII replacements. Most cheap thermal printers ship on CP437 which
// doesn't include ₱ or common accented characters — transliterate rather
// than gamble on the shop's code page.
const ASCII_MAP = {
  '₱': 'P', '€': 'E', '£': 'L', '¥': 'Y',
  '×': 'x', '·': '.', '–': '-', '—': '-',
  '“': '"', '”': '"', '‘': "'", '’': "'",
  '…': '...', '•': '*'
}

function toAscii(s) {
  return String(s ?? '')
    .replace(/[₱€£¥×·–—“”‘’…•]/g, ch => ASCII_MAP[ch] || '?')
    // Anything remaining outside printable ASCII: drop.
    .replace(/[^\x20-\x7E\n]/g, '?')
}

class Builder {
  constructor(width) {
    this.width = width
    this.chunks = []
  }
  push(...bytes) {
    for (const b of bytes) {
      if (b instanceof Uint8Array) this.chunks.push(b)
      else if (typeof b === 'string') this.chunks.push(new TextEncoder().encode(toAscii(b)))
      else this.chunks.push(new Uint8Array([b]))
    }
    return this
  }
  init()      { return this.push(ESC, 0x40) }
  align(n)    { return this.push(ESC, 0x61, n) }              // 0=L, 1=C, 2=R
  bold(on)    { return this.push(ESC, 0x45, on ? 1 : 0) }
  underline(n){ return this.push(ESC, 0x2D, n) }              // 0/1/2
  size(w, h)  {                                                // GS ! n — 1..8
    const n = ((Math.max(1, Math.min(8, w)) - 1) << 4) | (Math.max(1, Math.min(8, h)) - 1)
    return this.push(GS, 0x21, n)
  }
  reset()     { return this.size(1, 1).bold(false).underline(0).align(0) }
  feed(n = 1) { return this.push(ESC, 0x64, n) }
  cut()       { return this.push(GS, 0x56, 0x42, 0x03) }      // full cut, feed 3 dots
  drawer()    { return this.push(ESC, 0x70, 0, 25, 250) }     // pulse pin 2
  text(s)     { return this.push(String(s)) }
  newline(n = 1) {
    for (let i = 0; i < n; i++) this.push(LF)
    return this
  }
  // Print a header/footer line ("--------")
  divider(ch = '-') { return this.text(ch.repeat(this.width)).newline() }
  // Left/right justified line: label on the left, value on the right.
  leftRight(left, right) {
    const l = toAscii(left)
    const r = toAscii(right)
    const gap = this.width - l.length - r.length
    if (gap >= 1) return this.text(l + ' '.repeat(gap) + r).newline()
    // Fallback: wrap.
    return this.text(l).newline().align(2).text(r).newline().align(0)
  }
  // Centered line (word-wrapping if needed).
  centered(s) {
    const line = toAscii(s)
    if (line.length <= this.width) {
      const pad = Math.floor((this.width - line.length) / 2)
      return this.text(' '.repeat(pad) + line).newline()
    }
    return this.align(1).text(line).newline().align(0)
  }
  // Wrap plain text left-aligned respecting current width.
  wrap(s) {
    for (const line of wrapText(toAscii(s), this.width)) this.text(line).newline()
    return this
  }
  // Item line: "2 x Product name             130.00"
  // Wraps the product name so the price stays on the last line.
  item(qty, name, price, unit) {
    const qtyStr = `${qty} x `
    const priceStr = formatMoney(price)
    const budget = this.width - qtyStr.length - priceStr.length - 1
    const nameLines = wrapText(toAscii(name), Math.max(8, budget))
    if (nameLines.length === 0) nameLines.push('')
    // First line carries qty prefix.
    const firstBody = qtyStr + nameLines[0]
    this.leftRight(firstBody, priceStr)
    // Continuation lines indented to align under the name.
    const indent = ' '.repeat(qtyStr.length)
    for (let i = 1; i < nameLines.length; i++) {
      this.text(indent + nameLines[i]).newline()
    }
    if (unit != null && unit > 0 && qty > 1) {
      this.text(indent + `@ ${formatMoney(unit)}`).newline()
    }
    return this
  }
  build() {
    let total = 0
    for (const c of this.chunks) total += c.length
    const out = new Uint8Array(total)
    let off = 0
    for (const c of this.chunks) { out.set(c, off); off += c.length }
    return out
  }
}

function wrapText(s, width) {
  const out = []
  const paras = String(s).split(/\r?\n/)
  for (const para of paras) {
    if (para.length === 0) { out.push(''); continue }
    const words = para.split(/\s+/)
    let line = ''
    for (const w of words) {
      if (w.length > width) {
        // Break very long tokens.
        if (line) { out.push(line); line = '' }
        for (let i = 0; i < w.length; i += width) out.push(w.slice(i, i + width))
        continue
      }
      const next = line ? line + ' ' + w : w
      if (next.length > width) { out.push(line); line = w }
      else line = next
    }
    if (line) out.push(line)
  }
  return out
}

function formatMoney(n) {
  const v = Number(n || 0)
  // Peso sign is auto-transliterated to "P" by toAscii() during output; this
  // keeps the printed amount aligned with the on-screen receipt which uses
  // money() → "₱<n>".
  return '₱' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatDateTimeAscii(v) {
  const d = v instanceof Date ? v : new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  // "Jul 5, 2026, 1:02:22 PM" — matches on-screen receipt format.
  return d.toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit',
    hour12: true
  })
}

// Split a stamped ref like "1-TX000026" into { terminal: '1', ref: 'TX000026' }.
// If the ref has no numeric prefix, returns { terminal: '', ref: fullRef }.
function splitTerminalRef(fullRef) {
  const m = String(fullRef || '').match(/^(\d+)-(.+)$/)
  return m ? { terminal: m[1], ref: m[2] } : { terminal: '', ref: String(fullRef || '') }
}

// Build the Payee line from either lab payment shape (first_name / middle_name
// / last_name / suffix on the receipt) or a flat `patient_name` / `customerName`.
// Returns an empty string when nothing is set so the caller can decide whether
// to render the row.
function receiptPayeeName(receipt) {
  if (!receipt) return ''
  if (receipt.patient_name) return String(receipt.patient_name)
  if (receipt.customerName) return String(receipt.customerName)
  const parts = [
    receipt.first_name  ?? receipt.patient_first_name,
    receipt.middle_name ?? receipt.patient_middle_name,
    receipt.last_name   ?? receipt.patient_last_name,
  ].filter(Boolean)
  const suffix = receipt.suffix ?? receipt.patient_suffix
  const joined = parts.join(' ')
  return suffix ? `${joined} ${suffix}` : joined
}

// Item line without a qty prefix — matches the Sample Receipt Preview in
// Terminal Settings. Wraps the label when it would collide with the price.
function itemLine(b, label, priceStr) {
  const ascii = toAscii(label)
  const budget = b.width - priceStr.length - 1
  const nameLines = wrapText(ascii, Math.max(8, budget))
  if (nameLines.length === 0) nameLines.push('')
  b.leftRight(nameLines[0], priceStr)
  for (let i = 1; i < nameLines.length; i++) {
    b.text(nameLines[i]).newline()
  }
}

// paperWidth: 'thermal-80' (or '80') → 42 cols; anything else (incl. empty) → 32.
// 32-col output fits on 80mm paper (just extra right margin), but 42-col output
// overflows on 58mm paper — so 32 is the safe default.
export function widthForPaper(setting) {
  const s = String(setting || '').toLowerCase()
  if (s.includes('80')) return 42
  return 32
}

// Dot width of the print head for raster images. Standard 203 dpi thermal
// heads: 58mm ≈ 384 dots, 80mm ≈ 576 dots. A4 falls back to 384 (raster
// logos on A4 aren't a real use case — most A4 receipt printers can't
// print raster commands anyway and just ignore them).
export function dotsForPaper(setting) {
  const s = String(setting || '').toLowerCase()
  if (s.includes('80')) return 576
  return 384
}

// Load an image URL into an <img> element, resolving when it's fully
// decoded. `crossOrigin='anonymous'` so a same-origin logo (served from
// /public/tenants/logo/xxx) can be drawn to a canvas and read back via
// getImageData without tainting.
function loadImage(url) {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('Image API not available (not in a browser)'))
      return
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to load logo image'))
    img.src = url
  })
}

/**
 * Load a logo URL and convert it to ESC/POS raster (GS v 0) bytes at the
 * given dot width. Returns a Uint8Array ready to feed to Builder.push(),
 * or null if the URL is empty or the image failed to load.
 *
 * Aspect ratio is preserved; the output width is rounded down to the
 * nearest multiple of 8 (raster commands are byte-aligned per row). RGBA
 * pixels are composited over white so transparent PNGs land as clean
 * white space rather than random noise, then thresholded at gray < 128 to
 * black. Anything fancier (Floyd-Steinberg, per-tenant threshold, etc.)
 * is deliberately out of scope — most shop logos are already high-
 * contrast art.
 */
export async function renderLogoBytes(url, maxDots) {
  if (!url) return null
  let img
  try {
    img = await loadImage(url)
  } catch (_) {
    return null
  }
  if (!img.width || !img.height) return null

  const scale = Math.min(1, maxDots / img.width)
  // Round width DOWN to a multiple of 8 so each row packs cleanly into
  // whole bytes (GS v 0 expects bit-packed rows).
  const targetW = Math.max(8, Math.floor((img.width * scale) / 8) * 8)
  const targetH = Math.max(1, Math.round((img.height / img.width) * targetW))

  const canvas = document.createElement('canvas')
  canvas.width = targetW
  canvas.height = targetH
  const ctx = canvas.getContext('2d')
  // Solid white background so transparent regions print as white space.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, targetW, targetH)
  ctx.drawImage(img, 0, 0, targetW, targetH)

  let px
  try {
    px = ctx.getImageData(0, 0, targetW, targetH).data
  } catch (_) {
    // CORS taint fallback — happens if the image was cross-origin without
    // the right ACAO header. Nothing we can do; skip the logo silently.
    return null
  }

  const bytesPerRow = targetW / 8
  const rasterLen = bytesPerRow * targetH
  // 8-byte GS v 0 header + raster data.
  const out = new Uint8Array(8 + rasterLen)
  out[0] = GS
  out[1] = 0x76           // 'v'
  out[2] = 0x30           // '0'
  out[3] = 0x00           // m = normal (no scale)
  out[4] = bytesPerRow & 0xFF
  out[5] = (bytesPerRow >> 8) & 0xFF
  out[6] = targetH & 0xFF
  out[7] = (targetH >> 8) & 0xFF

  const raster = out.subarray(8)
  for (let y = 0; y < targetH; y++) {
    for (let x = 0; x < targetW; x++) {
      const i = (y * targetW + x) * 4
      const r = px[i], g = px[i + 1], b = px[i + 2], a = px[i + 3] / 255
      // Composite RGBA over white before luminance conversion — otherwise
      // semi-transparent art becomes a solid dark blob.
      const gray = ((r * 0.299 + g * 0.587 + b * 0.114) * a) + (255 * (1 - a))
      if (gray < 128) {
        raster[y * bytesPerRow + (x >>> 3)] |= (0x80 >>> (x & 7))
      }
    }
  }
  return out
}

/**
 * Render a receipt object to ESC/POS bytes.
 *
 * Accepts either the grocery sale shape or the lab PaymentsView shape —
 * the two use different field names for the same concepts. See the inline
 * `??` fallbacks for the mapping.
 *
 * @param {object} receipt   — sale/payment payload
 * @param {object} tenant    — tenantStore.current (branding, address, TIN, etc.)
 * @param {object} printer   — printer settings (paper size, copies)
 * @param {object} [opts]
 * @param {number} [opts.copies]     — override printer.receiptCopies
 * @param {boolean}[opts.openDrawer] — send drawer pulse before cut
 */
export function buildReceiptBytes(receipt, tenant, printer, opts = {}) {
  const width = widthForPaper(printer?.printerType)
  const copies = Math.max(1, Number(opts.copies || printer?.receiptCopies || 1))
  const openDrawer = !!opts.openDrawer

  // Pre-resolve cross-shape fields once so the renderer below stays tidy.
  // Lab payloads use `payment_number`/`payment_date`/`created_by`; grocery
  // uses `ref`/`at`/`cashier`.
  const refValue = receipt?.ref ?? receipt?.payment_number
  const atValue  = receipt?.at  ?? receipt?.payment_date
  const cashier  = receipt?.cashier ?? receipt?.created_by ?? ''
  const subtotal = receipt?.subtotal
  const discount = receipt?.discount ?? receipt?.discount_amount
  const total    = receipt?.total
  const paid     = receipt?.paid    ?? receipt?.amount_tendered
  const change   = receipt?.change  ?? receipt?.change_amount
  // Payment label: grocery uses an uppercase token in `payment`; lab uses
  // `payment_method` (sometimes lowercased).
  const payLabel = String(receipt?.payment ?? receipt?.payment_method ?? 'CASH').toUpperCase()

  const buildOne = () => {
    const b = new Builder(width)
    b.init()

    // Logo. Pre-rasterized bytes are passed via opts.logoBytes so the
    // async image fetch happens at the caller (buildReceiptBytes stays
    // synchronous). Centered above whatever header follows. The logo
    // is orthogonal to custom-header mode — a shop can keep its logo AND
    // use a fully-custom text header below it.
    if (opts?.logoBytes && tenant?.showLogoOnReceipt) {
      b.align(1).push(opts.logoBytes).newline().align(0)
    }

    // Header — matches the Terminal Settings sample preview. Operators
    // author the full block under Company Settings → Cashier Receipt
    // Header; we render it line-for-line centered, bold on the first
    // line. Falls back to the company name + a one-line address when
    // the field is empty so a brand-new tenant still prints something
    // sensible. The grocery full-block path (legal name, phone, email,
    // TIN) is intentionally dropped — moved to Company Settings copy.
    const headerLines = String(tenant?.receiptHeader || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((s) => s.trim())
    while (headerLines.length && headerLines[0] === '') headerLines.shift()
    while (headerLines.length && headerLines[headerLines.length - 1] === '') headerLines.pop()
    if (headerLines.length) {
      headerLines.forEach((line, i) => {
        if (i === 0) b.bold(true).centered(line).bold(false)
        else b.centered(line)
      })
    } else {
      const fallbackAddress = [tenant?.address1, tenant?.city, tenant?.province]
        .filter(Boolean)
        .join(', ')
      b.bold(true).centered(tenant?.name || '').bold(false)
      if (fallbackAddress) b.centered(fallbackAddress)
    }

    b.divider()

    // Meta — mirrors the Terminal Settings thermal sample preview:
    //   Slip   <payment_number>
    //   Date   <formatted date>
    //   Payee: <full patient name>
    // Ref/Term lines from the grocery layout are dropped; terminal
    // identity moves to the footer instead so the top of the receipt
    // reads like the preview.
    b.leftRight('Slip', String(refValue ?? ''))
    b.leftRight('Date', formatDateTimeAscii(atValue))
    b.wrap(`Payee: ${receiptPayeeName(receipt)}`)

    // Items — each line renders as "<code> <name> ................ <price>".
    // Quantity prefix is omitted because lab payment lines are single-unit
    // by convention (one requisition item per row). "Particulars" banner
    // mirrors the sample preview's section header.
    b.divider()
    b.centered('Particulars')
    b.divider()
    for (const it of (receipt?.items || [])) {
      const lineTotal = Number(it.subtotal ?? it.line_selling_price) || 0
      const code = String(it.code ?? '').trim()
      const name = String(it.name ?? `Item #${it.productId ?? ''}`).trim()
      const label = code ? `${code} ${name}`.trim() : name
      itemLine(b, label, formatMoney(lineTotal))
    }

    // Totals block.
    b.divider()
    if (Number(discount || 0) > 0) {
      b.leftRight('Discount', formatMoney(discount))
    }
    b.leftRight('Sub Total', formatMoney(subtotal))

    // Total Due — single-line bold at double-height (size 1, 2). Same
    // emphasis the receipt had before the two-line experiment; label and
    // value fit comfortably at 1x width.
    b.bold(true).size(1, 2).leftRightBig('Total Due', formatMoney(total))
    b.reset()

    // Payment capture rows — "Cash" for cash tenders, falls back to the
    // uppercase method label for other types (EWALLET, BANK, AR, etc.).
    const captureLabel = payLabel === 'CASH' ? 'Cash' : payLabel
    b.leftRight(captureLabel, formatMoney(paid))
    if (payLabel === 'EWALLET') {
      if (receipt?.ewalletProvider) b.leftRight('Provider', receipt.ewalletProvider)
      if (receipt?.ewalletRef)      b.leftRight('Ref #',    receipt.ewalletRef)
    }
    if (payLabel === 'CASH') {
      b.leftRight('Change', formatMoney(change))
    }

    // Footer — cashier + terminal rows, then a centered "Thank you".
    // Terminal number comes from the stamped ref prefix when present
    // (see stampTerminalRef on the grocery side), else tenant.terminalId.
    const refParts = splitTerminalRef(refValue)
    const termDisplay = refParts.terminal || tenant?.terminalId || ''
    b.divider()
    b.leftRight('Cashier', String(cashier || '').trim())
    if (termDisplay) b.leftRight('Terminal', `#${termDisplay}`)
    b.newline()
    b.centered('--- Thank you ---')

    // Footer. Custom mode replaces both the auto footer text AND the
    // trailing UUID line — a fully-custom receipt shouldn't carry the
    // internal tenant ID trail.
    if (tenant?.useCustomReceiptFooter) {
      if (tenant?.customReceiptFooter) {
        b.newline().divider()
        for (const line of String(tenant.customReceiptFooter).split(/\r?\n/)) {
          b.centered(line)
        }
      }
    } else {
      if (tenant?.receiptFooter) {
        b.newline().divider()
        for (const line of String(tenant.receiptFooter).split(/\r?\n/)) {
          b.centered(line)
        }
      }
    }

    b.newline(3)
    if (openDrawer) b.drawer()
    b.cut()
    return b.build()
  }

  // Concatenate N copies into one payload.
  const single = buildOne()
  if (copies === 1) return single
  const out = new Uint8Array(single.length * copies)
  for (let i = 0; i < copies; i++) out.set(single, i * single.length)
  return out
}

// Cash drawer kick — a bare ESC/POS pulse with no receipt, for the manual
// "Open cash drawer" button in Terminal Settings.
export function buildOpenDrawerBytes() {
  return new Builder(32).init().drawer().build()
}

// TOTAL line printed at double-height. Since Builder.leftRight uses this.width
// (character cells) and double-height doesn't change the column count, we can
// reuse it — but the label+value must still fit. Alias here so the intent is
// clear at the callsite.
Builder.prototype.leftRightBig = Builder.prototype.leftRight

/**
 * Render an X- or Z-Reading to ESC/POS bytes.
 *
 * Payload shape mirrors the reports view's computed values — see the
 * grocery-pos source for the full field list. The lab app may not use
 * this entry point today; it ships for parity with the grocery stack.
 */
export function buildReadingBytes(payload, tenant, printer, opts = {}) {
  const width = widthForPaper(printer?.printerType)
  const copies = Math.max(1, Number(opts.copies || 1))
  // 'eod' prints the same body as X-reading (per spec) but with its own
  // header label so a night-shift close-out is easy to spot in a stack of
  // receipts. X/Z keep their original single-letter headers.
  const isEod = payload?.kind === 'eod'
  const kind = payload?.kind === 'z' ? 'Z' : 'X'
  const headerTitle = isEod ? 'END OF DAY' : `${kind}-READING`
  const headerSub = isEod
    ? 'SHIFT TOTALS'
    : (kind === 'Z' ? 'END OF DAY CLOSE-OUT' : 'MID-DAY SNAPSHOT')

  const buildOne = () => {
    const b = new Builder(width)
    b.init()

    // Header
    b.align(1).bold(true).size(1, 2).text(headerTitle).newline()
    b.reset()
    b.centered(headerSub)
    b.newline()

    if (tenant?.name) b.bold(true).centered(tenant.name).bold(false)
    if (tenant?.legalName) b.centered(tenant.legalName)
    const addressLines = [
      tenant?.address1,
      tenant?.address2,
      [tenant?.city, tenant?.province].filter(Boolean).join(', '),
      [tenant?.postalCode, tenant?.country].filter(Boolean).join(' ')
    ].filter(Boolean)
    for (const line of addressLines) b.centered(line)
    if (tenant?.tin) b.centered(`TIN: ${tenant.tin}`)

    b.divider()

    // Meta
    // EoD's businessDate is the shift's own business_date (the shift start
    // date, kept even when the shift crosses midnight); X/Z pass the raw
    // selected date. shiftWindowLabel adds a datetime span line below so
    // the printed receipt still shows the night-shift crossover.
    b.leftRight('Business date', formatDateOnly(payload?.businessDate))
    if (isEod && payload?.shiftWindowLabel) {
      b.leftRight('Shift window', toAscii(payload.shiftWindowLabel))
    }
    b.leftRight('Printed at',     formatDateTimeAscii(payload?.printedAt))
    b.leftRight('Cashier',        toAscii(payload?.cashier || '—'))
    b.leftRight('Terminal',       String(payload?.terminalNumber ?? '—'))
    b.leftRight('Reading #',      toAscii(payload?.readingNumber || ' '))
    b.leftRight('Beginning OR',   toAscii(payload?.beginningRef || '—'))
    b.leftRight('Ending OR',      toAscii(payload?.endingRef || '—'))

    b.divider()

    // Sales
    b.bold(true).text('SALES').newline().bold(false)
    b.leftRight('Gross sales',    formatMoney(payload?.grossSales))
    b.leftRight('Less: Discount', '- ' + formatMoney(payload?.discountTotal))
    b.leftRight('Less: Voids',    '- ' + formatMoney(payload?.voidAmount))
    b.bold(true).size(1, 2).leftRightBig('NET SALES', formatMoney(payload?.netSales)).reset()

    b.divider()

    // Payments
    b.bold(true).text('PAYMENTS').newline().bold(false)
    const p = payload?.payments || {}
    const pc = payload?.paymentCounts || {}
    b.leftRight(`Cash (${pc.CASH || 0})`,       formatMoney(p.CASH))
    b.leftRight(`Card (${pc.CARD || 0})`,       formatMoney(p.CARD))
    b.leftRight(`E-Wallet (${pc.EWALLET || 0})`, formatMoney(p.EWALLET))
    if ((pc.OTHER || 0) > 0) {
      b.leftRight(`Other (${pc.OTHER})`,          formatMoney(p.OTHER))
    }

    b.divider()

    // Transactions
    b.bold(true).text('TRANSACTIONS').newline().bold(false)
    b.leftRight('Completed',   String(payload?.txCompleted ?? 0))
    b.leftRight('Voided',      String(payload?.txVoided ?? 0))
    b.leftRight('Items sold',  String(payload?.itemsSold ?? 0))
    b.leftRight('Avg ticket',  formatMoney(payload?.avgTicket))

    b.divider()

    // Cashier opening (float + shift schedule from the cash-on-hand row).
    b.bold(true).text('CASHIER OPENING').newline().bold(false)
    b.leftRight('Opening float',      formatMoney(payload?.openingFloat))
    if (payload?.shiftStartAt)      b.leftRight('Shift start', formatDateTimeAscii(payload.shiftStartAt))
    if (payload?.shiftEndAt)        b.leftRight('Shift end',   formatDateTimeAscii(payload.shiftEndAt))
    if (payload?.lastTransactionAt) b.leftRight('Last tx',     formatDateTimeAscii(payload.lastTransactionAt))
    if (payload?.shiftLabel)        b.leftRight('Shift label', toAscii(payload.shiftLabel))

    b.divider()

    // Cash accountability
    b.bold(true).text('CASH ACCOUNTABILITY').newline().bold(false)
    b.leftRight('Opening float',      formatMoney(payload?.openingFloat))
    b.leftRight('+ Cash sales',       formatMoney(payload?.cashSales))
    b.leftRight('- Disbursements',    formatMoney(payload?.cashDisbursements))
    b.bold(true).leftRight('Expected in drawer', formatMoney(payload?.expectedCash)).bold(false)

    b.divider()

    // Expenses
    b.bold(true).text('EXPENSES').newline().bold(false)
    b.leftRight(`Total (${payload?.expenseCount || 0})`, formatMoney(payload?.expenseTotal))

    b.divider()

    // Net Summary — the final "cash on hand" line after subtracting expenses.
    b.bold(true).text('NET SUMMARY').newline().bold(false)
    b.leftRight('Expected in drawer', formatMoney(payload?.expectedCash))
    b.leftRight('- Total expenses',   '- ' + formatMoney(payload?.expenseTotal))
    b.bold(true).size(1, 2).leftRightBig('NET', formatMoney(payload?.netSummary)).reset()

    b.divider()

    b.centered(isEod ? '— End of Day Report —' : `— End of ${kind}-Reading —`)
    b.newline(3)
    b.cut()
    return b.build()
  }

  const single = buildOne()
  if (copies === 1) return single
  const out = new Uint8Array(single.length * copies)
  for (let i = 0; i < copies; i++) out.set(single, i * single.length)
  return out
}

// "Jul 11, 2026" — the reading receipt separates date from time.
function formatDateOnly(v) {
  const d = v instanceof Date ? v : new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

// Time-only "09:12 AM" — the X/Z-reading first/last txn lines show only the
// clock portion since the business date is already printed on its own row.
function formatTimeOnly(v) {
  const d = v instanceof Date ? v : new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
}

// Method code → human label. Prefers the shared PAYMENT_METHOD_LABELS map
// (imported lazily at module load) and falls back to a local title-case so
// an unknown code still prints something readable.
import { PAYMENT_METHOD_LABELS } from '../api/payments'
function methodLabel(code) {
  if (PAYMENT_METHOD_LABELS && PAYMENT_METHOD_LABELS[code]) return PAYMENT_METHOD_LABELS[code]
  return String(code || '')
    .split(/[_\s-]+/)
    .map(w => w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '')
    .join(' ')
}

/**
 * Render an X-Reading or Z-Reading to ESC/POS bytes.
 *
 * Content differs from buildReadingBytes only in payload shape — this one
 * matches the new terminal-shift summary endpoint. opts.reportType chooses
 * the banner ('X-READING' vs 'Z-READING'); opts.openingCash / closingCash
 * are drawn from the local cash-on-hand store and only rendered when
 * provided.
 *
 * @param {object} payload   — shift summary payload (see printerRouter JSDoc)
 * @param {object} tenant    — tenantStore.current
 * @param {object} [opts]
 * @param {'x-reading'|'z-reading'} [opts.reportType]
 * @param {number|null} [opts.openingCash]
 * @param {number}      [opts.closingCash]
 * @param {Date|string} [opts.reportedAt]
 * @param {object}      [opts.printer] — pass printerCfg for width resolution
 * @param {number}      [opts.copies]
 */
export function buildXZReadingBytes(payload, tenant, opts = {}) {
  const width = widthForPaper(opts?.printer?.printerType)
  const copies = Math.max(1, Number(opts.copies || 1))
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

  const buildOne = () => {
    const b = new Builder(width)
    b.init()

    // Tenant header — mirrors the standard receipt's auto header block so a
    // reading sits next to a sale in the same spike without visual drift.
    if (tenant?.useCustomReceiptHeader) {
      if (tenant?.customReceiptHeader) {
        for (const line of String(tenant.customReceiptHeader).split(/\r?\n/)) {
          b.centered(line)
        }
      }
    } else {
      b.align(1).bold(true).size(1, 2).text(tenant?.name || '').newline()
      b.reset()
      if (tenant?.legalName) b.centered(tenant.legalName)
      const addressLines = [
        tenant?.address1,
        tenant?.address2,
        [tenant?.city, tenant?.province].filter(Boolean).join(', '),
        [tenant?.postalCode, tenant?.country].filter(Boolean).join(' ')
      ].filter(Boolean)
      for (const line of addressLines) b.centered(line)
      if (tenant?.phone) b.centered(`Tel: ${tenant.phone}`)
      if (tenant?.showTinOnReceipt && tenant?.tin) {
        b.centered(`TIN: ${tenant.tin} - ${tenant.vatRegistered ? 'VAT-Reg' : 'Non-VAT'}`)
      }
    }

    b.newline()
    b.bold(true).centered(bannerText).bold(false)
    b.divider()

    // Meta
    const termLabel = terminal
      ? `#${terminal.terminal_number ?? '—'}${terminal.printer_name ? ` (${terminal.printer_name})` : ''}`
      : '—'
    b.leftRight('Terminal:', termLabel)
    b.leftRight('Cashier:',  toAscii(cashier?.name || '—'))
    b.leftRight('Date:',     formatDateOnly(payload?.business_date))
    b.leftRight('First txn:', formatTimeOnly(payload?.first_payment_at) || '—')
    b.leftRight('Last txn:',  formatTimeOnly(payload?.last_payment_at)  || '—')
    b.leftRight('Printed:',   formatTimeOnly(opts?.reportedAt))

    b.divider()

    if (hasOpening) {
      b.leftRight('Opening cash:', formatMoney(openingCash))
      b.divider()
    }

    // Payment method breakdown
    b.bold(true).text('PAYMENT METHOD BREAKDOWN').newline().bold(false)
    if (byMethod.length === 0) {
      b.text('  (no transactions)').newline()
    } else {
      for (const row of byMethod) {
        const label = methodLabel(row.payment_method)
        const count = Number(row.count || 0)
        const amount = Number(row.amount || 0)
        // "  <label>  x NN" on the left; amount right-aligned.
        const countStr = `x ${String(count).padStart(2, ' ')}`
        b.leftRight(`  ${label}  ${countStr}`, formatMoney(amount))
      }
    }

    b.divider()

    // Totals
    b.leftRight('Subtotal:',    formatMoney(payload?.subtotal_total))
    b.leftRight('Discounts:',   formatMoney(payload?.discount_total))
    b.bold(true).leftRight('Gross total:', formatMoney(payload?.gross_total)).bold(false)

    b.divider()

    b.leftRight('Cash collected:',     formatMoney(payload?.cash_total))
    b.leftRight('Non-cash collected:', formatMoney(payload?.non_cash_total))
    if (hasOpening) {
      b.leftRight('Expected in drawer:', formatMoney(expectedCash))
    }
    b.leftRight(`Voids:  x ${String(Number(payload?.void_count || 0)).padStart(2, ' ')}`,
                formatMoney(payload?.void_total))

    if (hasClosing) {
      b.divider()
      b.leftRight('Closing cash:',  formatMoney(closingCash))
      // Signed over/short: leading '-' already handled by formatMoney for
      // negatives would be nicer, but formatMoney always emits a leading P.
      // Compose the sign ourselves so "Over / short" reads cleanly.
      const sign = overShort < 0 ? '- ' : ''
      b.leftRight('Over / short:', sign + formatMoney(Math.abs(overShort)))
    }

    b.divider()

    // Z-reading signature block — printed receipts for close-out are
    // typically filed with manager + cashier initials.
    if (isZ) {
      b.newline(2)
      b.centered('_______________________')
      b.centered('Cashier signature')
      b.newline()
      b.centered('_______________________')
      b.centered('Manager signature')
    }

    b.newline(3)
    b.cut()
    return b.build()
  }

  const single = buildOne()
  if (copies === 1) return single
  const out = new Uint8Array(single.length * copies)
  for (let i = 0; i < copies; i++) out.set(single, i * single.length)
  return out
}

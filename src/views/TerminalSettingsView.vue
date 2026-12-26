<script setup>
import { computed, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useTenantTerminalsStore } from '../stores/tenantTerminals'
import { useActiveTerminalStore } from '../stores/activeTerminal'
import { useAuthStore } from '../stores/auth'
import { useTenantStore } from '../stores/tenant'
import { assetUrl } from '../api/client'
import SampleReceiptPreview from '../components/SampleReceiptPreview.vue'
import {
  ensurePrinter,
  isSupported as isPrinterSupported,
  currentPrinterLabel,
  clearPairing,
  listPairedPrinters,
  setActivePrinter,
  activePrinterKey,
  probeSpoolerHelper,
  printReceipt,
  openCashDrawer,
  isRegularPrinterType
} from '../utils/printerRouter'

const terminals = useTenantTerminalsStore()
const activeTerminal = useActiveTerminalStore()
const auth = useAuthStore()
const tenant = useTenantStore()

const canEdit = computed(() => {
  if (auth.user?.type === 'admin') return true
  const r = (auth.role || '').toLowerCase()
  return r === 'admin' || r === 'manager'
})

const selectedUuid = ref('')
const loadingRecord = ref(false)
const loadError = ref('')

const emptyDraft = () => ({
  printer_name: '',
  printer_type: 'thermal_58mm',
  printer_connection: 'usb',
  printer_ip: '',
  printer_port: 9100,
  receipt_copies: 1,
  auto_print_receipt: false,
  open_cash_drawer: false
})
const draft = reactive(emptyDraft())
const original = ref(emptyDraft())

const dirty = computed(() => JSON.stringify(draft) !== JSON.stringify(original.value))

const isRegular = computed(() => isRegularPrinterType(draft.printer_type))

async function refreshTerminals() {
  try {
    await terminals.fetch({
      tenant_uuid: auth.tenantUuid || '',
      status: ['active']
    })
  } catch (e) {
    loadError.value = e?.message || 'Failed to load terminals'
  }
}

async function loadSelected() {
  loadError.value = ''
  if (!selectedUuid.value) {
    Object.assign(draft, emptyDraft())
    original.value = emptyDraft()
    return
  }
  loadingRecord.value = true
  try {
    const rec = await terminals.view(selectedUuid.value)
    hydrateDraft(rec)
  } catch (e) {
    loadError.value = e?.message || 'Failed to load terminal'
  } finally {
    loadingRecord.value = false
  }
}

function hydrateDraft(rec) {
  const base = emptyDraft()
  const patch = {
    printer_name: rec?.printer_name ?? base.printer_name,
    printer_type: rec?.printer_type ?? base.printer_type,
    printer_connection: rec?.printer_connection ?? base.printer_connection,
    printer_ip: rec?.printer_ip ?? base.printer_ip,
    printer_port: rec?.printer_port ?? base.printer_port,
    receipt_copies: rec?.receipt_copies ?? base.receipt_copies,
    auto_print_receipt: !!rec?.auto_print_receipt,
    open_cash_drawer: !!rec?.open_cash_drawer
  }
  Object.assign(draft, patch)
  original.value = { ...patch }
}

watch(selectedUuid, loadSelected)

const selectedTerminal = computed(
  () => terminals.items.find((t) => t.uuid === selectedUuid.value) || null
)

const saving = ref(false)
async function save() {
  if (!canEdit.value || !selectedUuid.value) return
  saving.value = true
  loadError.value = ''
  try {
    const payload = {
      printer_name: draft.printer_name || null,
      printer_type: draft.printer_type || undefined,
      // Spec: regular_* paper types coerce to spooler at save time so
      // the backend always reflects the transport that will actually run.
      printer_connection: isRegular.value ? 'spooler' : draft.printer_connection || undefined,
      printer_ip: draft.printer_connection === 'network' ? draft.printer_ip || null : null,
      printer_port:
        draft.printer_connection === 'network' ? Number(draft.printer_port) || null : null,
      receipt_copies: Number(draft.receipt_copies) || 1,
      auto_print_receipt: !!draft.auto_print_receipt,
      open_cash_drawer: !!draft.open_cash_drawer
    }
    const updated = await terminals.update(selectedUuid.value, payload)
    if (updated) {
      hydrateDraft(updated)
      activeTerminal.hydrateRecord(updated)
    }
    flash(`Saved Terminal #${selectedTerminal.value?.terminal_number}`)
  } catch (e) {
    flash(e?.message || 'Failed to save settings', 'rose')
  } finally {
    saving.value = false
  }
}

function discard() {
  Object.assign(draft, original.value)
}

const toast = ref({ show: false, tone: 'emerald', msg: '' })
let toastTimer = null
function flash(msg, tone = 'emerald') {
  toast.value = { show: true, tone, msg }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value.show = false), 2400)
}

// ─── Pair + test print (per-browser, uses printerRouter) ────────────────
// Regular (non-thermal) printers can only be reached through the Windows
// spooler helper — WebUSB / BLE speak ESC/POS which an inkjet or laser
// won't understand. When the operator picks a regular_* paper size we
// coerce the transport-facing connection value to 'spooler', so the
// dropdowns below (printer list, pairing status) target the helper.
const effectiveConnection = computed(() =>
  isRegularPrinterType(draft.printer_type) ? 'spooler' : draft.printer_connection
)

const printerApiOK = computed(() => isPrinterSupported(effectiveConnection.value))
const pairedPrinter = ref('')
const pairedDevices = ref([])
const testPrintStatus = ref('')
const testPrinting = ref(false)
const openingDrawer = ref(false)

const backendLabel = computed(() => {
  if (effectiveConnection.value === 'bluetooth') return 'Bluetooth'
  if (effectiveConnection.value === 'spooler') return 'System Printer'
  return 'USB'
})

// The spooler transport (via the local helper) enumerates every printer
// Windows knows about — no "pairing" step, so the "Add printer…" button
// becomes a refresh instead.
const isSpooler = computed(() => effectiveConnection.value === 'spooler')

// Live POS Print Helper detection. The card renders a badge based on
// this; refreshed on mount, on effectiveConnection -> 'spooler', and
// when the operator clicks "Re-check".
const helperStatus = ref({ checking: true, ok: false, name: '', version: '' })
async function checkHelperStatus() {
  helperStatus.value.checking = true
  const live = await probeSpoolerHelper()
  helperStatus.value = live
    ? { checking: false, ok: true, name: live.name || 'POS Print Helper', version: live.version || '' }
    : { checking: false, ok: false, name: '', version: '' }
}
const helperDownloadUrl = computed(() => assetUrl('/public/downloads/POSPrintHelper-Setup.exe'))

async function refreshPairedDevices() {
  try {
    pairedDevices.value = await listPairedPrinters(effectiveConnection.value)
  } catch (_) {
    pairedDevices.value = []
  }
}

function refreshPairedLabel() {
  pairedPrinter.value = currentPrinterLabel(effectiveConnection.value) || ''
}

watch(effectiveConnection, async (v) => {
  await refreshPairedDevices()
  refreshPairedLabel()
  testPrintStatus.value = ''
  if (v === 'spooler') checkHelperStatus()
})

// USB emits connect/disconnect events; keep the dropdown fresh when a device
// plugs in/out. Web Bluetooth doesn't fire equivalents.
function onUsbConnect() { refreshPairedDevices() }
function onUsbDisconnect() { refreshPairedDevices() }

onMounted(async () => {
  activeTerminal.bind(auth.tenantUuid || tenant.current?.uuid || '')
  await refreshTerminals()
  if (!selectedUuid.value) {
    const activeUuid = activeTerminal.uuid
    if (activeUuid && terminals.items.some((t) => t.uuid === activeUuid)) {
      selectedUuid.value = activeUuid
    } else if (terminals.items.length === 1) {
      selectedUuid.value = terminals.items[0].uuid
    }
  }
  await refreshPairedDevices()
  refreshPairedLabel()
  // Fire the helper probe in parallel so the Print Helper card's badge
  // reflects reality by the time the operator scrolls to it.
  checkHelperStatus()
  if (typeof navigator !== 'undefined' && navigator.usb) {
    navigator.usb.addEventListener('connect', onUsbConnect)
    navigator.usb.addEventListener('disconnect', onUsbDisconnect)
  }
})

onBeforeUnmount(() => {
  if (typeof navigator !== 'undefined' && navigator.usb) {
    navigator.usb.removeEventListener('connect', onUsbConnect)
    navigator.usb.removeEventListener('disconnect', onUsbDisconnect)
  }
})

async function pairPrinter() {
  if (!printerApiOK.value) {
    testPrintStatus.value = `${backendLabel.value} printer API not supported in this browser`
    return
  }
  // Spooler doesn't have a pairing step — clicking the button just
  // re-fetches the printer list from the helper. Useful when the user
  // plugs in a new printer while the settings page is already open.
  if (isSpooler.value) {
    await refreshPairedDevices()
    testPrintStatus.value = pairedDevices.value.length
      ? `Found ${pairedDevices.value.length} printer(s) via helper`
      : 'No printers reported by the helper — is it running?'
    return
  }
  // Network mode has no pairing — the printer is addressed by (IP, port)
  // from the terminal record. Guide the operator to the two input fields
  // instead of showing a pointless "nothing to pair" error.
  if (effectiveConnection.value === 'network') {
    testPrintStatus.value = 'Network mode has no pairing — set the printer IP + port below, save, then Test Print.'
    return
  }
  try {
    await ensurePrinter({ requestPair: true }, effectiveConnection.value)
    refreshPairedLabel()
    // Auto-fill the backend printer_name label with the device model when empty.
    if (!draft.printer_name && pairedPrinter.value) {
      draft.printer_name = pairedPrinter.value
    }
    testPrintStatus.value = `Paired: ${pairedPrinter.value}`
    await refreshPairedDevices()
  } catch (e) {
    testPrintStatus.value = e?.message || 'Pairing cancelled'
  }
}

async function onSelectPairedDevice(key) {
  if (!key) {
    clearPairing(effectiveConnection.value)
    pairedPrinter.value = ''
    testPrintStatus.value = ''
    return
  }
  try {
    const chosen = await setActivePrinter(key, effectiveConnection.value)
    if (chosen) {
      pairedPrinter.value = chosen.label
      if (!draft.printer_name) draft.printer_name = chosen.label
      testPrintStatus.value = `Default set to: ${chosen.label}`
    }
  } catch (e) {
    testPrintStatus.value = e?.message || 'Failed to switch printer'
  }
}

function unpairPrinter() {
  clearPairing(effectiveConnection.value)
  pairedPrinter.value = ''
  testPrintStatus.value = 'Printer unpaired for this browser'
  refreshPairedDevices()
}

async function testPrint() {
  if (!printerApiOK.value) {
    testPrintStatus.value = `${backendLabel.value} printer API not supported in this browser. Use Chrome or Edge (Android, Windows, Mac, or Linux — not iOS).`
    return
  }
  testPrinting.value = true
  testPrintStatus.value = ''
  try {
    // LAB-shaped sample receipt — mirrors SampleReceiptPreview's static
    // payment so the test print matches what the operator sees on-screen.
    const subtotal = 520
    const discount_amount = 20
    const total = subtotal - discount_amount
    const amount_tendered = 1000
    const change_amount = amount_tendered - total
    const sample = {
      payment_number: 'PY-TEST-001',
      payment_date: new Date(),
      patient_name: 'Juan Dela Cruz',
      items: [
        { code: 'CBC', name: 'Complete Blood Count', line_selling_price: 250 },
        { code: 'FBS', name: 'Fasting Blood Sugar', line_selling_price: 150 },
        { code: 'URINA', name: 'Urinalysis', line_selling_price: 120 }
      ],
      subtotal,
      discount_amount,
      total,
      amount_tendered,
      change_amount,
      payment_method: 'Cash',
      cashier: auth.user?.name || auth.user?.username || 'sample-user'
    }
    const printerCfg = {
      printerType: draft.printer_type,
      printerConnection: effectiveConnection.value,
      receiptCopies: Number(draft.receipt_copies) || 1,
      printerIp: effectiveConnection.value === 'network' ? (draft.printer_ip || null) : null,
      printerPort: effectiveConnection.value === 'network' ? (Number(draft.printer_port) || null) : null,
    }
    const extras = { printerIp: printerCfg.printerIp, printerPort: printerCfg.printerPort }
    // For unpaired thermal printers, printReceipt's ensurePrinter call
    // won't succeed until we request a pair — try silent first, then
    // interactive. Regular printers via spooler and network mode via the
    // helper have no pairing concept and skip the dance.
    const needsPairing = !isRegular.value
      && effectiveConnection.value !== 'spooler'
      && effectiveConnection.value !== 'network'
    if (needsPairing) {
      try {
        await ensurePrinter({ requestPair: false }, effectiveConnection.value, extras)
      } catch (_) {
        await ensurePrinter({ requestPair: true }, effectiveConnection.value, extras)
        refreshPairedLabel()
      }
    }
    await printReceipt(sample, tenant.current, printerCfg, {
      copies: 1,
      openDrawer: false,
      assetUrl,
      connection: effectiveConnection.value
    })
    testPrintStatus.value = `Printed ✓ ${pairedPrinter.value ? '· ' + pairedPrinter.value : ''}`
  } catch (e) {
    testPrintStatus.value = e?.message || 'Print failed'
  } finally {
    testPrinting.value = false
  }
}

// NOTE: grocery-pos gates openDrawer behind DrawerAuthDialog (manager/admin
// password). The lab-app does not have that component yet — a manager-auth
// gate lands in a later task if needed. For now we fire the drawer pulse
// directly, the same as the POS auto-kick on cash sales.
async function openDrawer() {
  if (!printerApiOK.value) {
    testPrintStatus.value = `${backendLabel.value} printer API not supported in this browser. Use Chrome or Edge (Android, Windows, Mac, or Linux — not iOS).`
    return
  }
  if (isRegular.value) {
    testPrintStatus.value = 'Regular printers do not have a cash drawer output.'
    return
  }
  openingDrawer.value = true
  testPrintStatus.value = ''
  try {
    const extras = {
      printerIp: effectiveConnection.value === 'network' ? (draft.printer_ip || null) : null,
      printerPort: effectiveConnection.value === 'network' ? (Number(draft.printer_port) || null) : null,
    }
    const needsPairing = effectiveConnection.value !== 'spooler'
      && effectiveConnection.value !== 'network'
    if (needsPairing) {
      try {
        await ensurePrinter({ requestPair: false }, effectiveConnection.value, extras)
      } catch (_) {
        await ensurePrinter({ requestPair: true }, effectiveConnection.value, extras)
        refreshPairedLabel()
      }
    }
    await openCashDrawer(
      {
        printerType: draft.printer_type,
        printerConnection: effectiveConnection.value,
        printerIp: extras.printerIp,
        printerPort: extras.printerPort,
      },
      { connection: effectiveConnection.value }
    )
    testPrintStatus.value = `Drawer opened ✓ ${pairedPrinter.value ? '· ' + pairedPrinter.value : ''}`
  } catch (e) {
    testPrintStatus.value = e?.message || 'Failed to open drawer'
  } finally {
    openingDrawer.value = false
  }
}

const PRINTER_TYPE_LABELS = {
  thermal_58mm: 'Thermal (58 mm roll)',
  thermal_80mm: 'Thermal (80 mm roll)',
  regular_a4: 'Regular printer (A4)',
  regular_letter: 'Regular printer (Letter)'
}
</script>

<template>
  <div class="space-y-4">
    <div class="card">
      <div class="card-body flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Terminal Settings</div>
          <div class="text-xs text-slate-500">
            Configure the printer and receipt behavior for a specific cashier terminal.
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button class="btn-secondary" :disabled="!dirty || saving" @click="discard">Discard</button>
          <button
            class="btn-primary"
            :disabled="!canEdit || !dirty || saving || !selectedUuid"
            @click="save"
          >
            {{ saving ? 'Saving…' : 'Save changes' }}
          </button>
        </div>
      </div>
      <transition name="fade">
        <div
          v-if="toast.show"
          class="border-t px-4 py-2 text-sm"
          :class="toast.tone === 'emerald'
            ? 'border-emerald-100 bg-emerald-50 text-emerald-800'
            : 'border-rose-100 bg-rose-50 text-rose-800'"
        >
          {{ toast.msg }}
        </div>
      </transition>
      <div
        v-if="!canEdit"
        class="border-t border-amber-100 bg-amber-50 px-4 py-2 text-xs text-amber-800"
      >
        You are signed in as <b>{{ auth.role || auth.user?.type || 'guest' }}</b>. Only an <b>admin</b> or <b>manager</b> can save changes.
      </div>
    </div>

    <div class="grid grid-cols-1 gap-4 xl:grid-cols-3">
    <!-- LEFT: form -->
    <div class="space-y-4 xl:col-span-2">

    <div class="card">
      <div class="card-header">
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Terminal</div>
          <div class="text-xs text-slate-500">Pick a terminal to view or edit its settings.</div>
        </div>
      </div>
      <div class="card-body">
        <label class="label">Terminal</label>
        <select v-model="selectedUuid" :disabled="terminals.loading" class="input">
          <option value="">
            {{ terminals.loading ? 'Loading terminals…' : 'Select a terminal…' }}
          </option>
          <option v-for="t in terminals.items" :key="t.uuid" :value="t.uuid">
            Terminal #{{ t.terminal_number }}
            <template v-if="t.printer_name"> · {{ t.printer_name }}</template>
            <template v-if="t.uuid === activeTerminal.uuid"> · this browser's cashier</template>
          </option>
        </select>
        <p v-if="!terminals.items.length && !terminals.loading" class="mt-2 text-xs text-slate-500">
          No terminals yet. Add one under <b>Company Settings → Terminals</b>.
        </p>
        <div
          v-if="loadError"
          class="mt-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
        >
          {{ loadError }}
        </div>
      </div>
    </div>

    <!-- POS Print Helper card — live detection. Emphasized in a border
         color when spooler is picked but the helper isn't detected,
         since that combination won't actually print. -->
    <div
      v-if="selectedUuid"
      class="card"
      :class="isSpooler && !helperStatus.checking && !helperStatus.ok && '!border-amber-200'"
    >
      <div class="card-header">
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">POS Print Helper</div>
          <div class="text-xs text-slate-500">
            Needed for the <b>System Printer</b> connection (regular printers) and for silent spool print.
          </div>
        </div>
        <span
          class="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider"
          :class="helperStatus.checking
            ? 'bg-slate-100 text-slate-500'
            : helperStatus.ok
              ? 'bg-emerald-100 text-emerald-700'
              : 'bg-slate-200 text-slate-600'"
          :title="helperStatus.ok ? `Running on 127.0.0.1:47811 (${helperStatus.version})` : 'Not detected on this machine'"
        >
          <template v-if="helperStatus.checking">Checking…</template>
          <template v-else-if="helperStatus.ok">Detected ✓</template>
          <template v-else>Not installed</template>
        </span>
      </div>
      <div class="card-body flex flex-wrap items-center gap-3">
        <a
          :href="helperDownloadUrl"
          class="btn-primary !text-xs"
          download
          title="Downloads POSPrintHelper-Setup.exe"
        >
          <svg
            viewBox="0 0 24 24"
            class="mr-1 inline-block h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          Download installer
        </a>
        <button
          type="button"
          class="btn-secondary !text-xs"
          @click="checkHelperStatus"
          :disabled="helperStatus.checking"
        >
          {{ helperStatus.checking ? 'Checking…' : 'Re-check' }}
        </button>
        <span
          v-if="isSpooler && !helperStatus.ok && !helperStatus.checking"
          class="text-[11px] font-semibold text-amber-700"
        >
          Helper not detected — the System Printer connection will fail until it's installed and running.
        </span>
        <span v-else-if="helperStatus.ok" class="text-[11px] text-slate-500">
          Running on <span class="font-mono">127.0.0.1:47811</span>{{ helperStatus.version ? ` · v${helperStatus.version}` : '' }}
        </span>
        <span v-else class="text-[11px] text-slate-500">
          Install once per cashier machine. Auto-starts on Windows login.
        </span>
      </div>
    </div>

    <div v-if="selectedUuid" class="card">
      <div class="card-header">
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Printer &amp; Receipt Output</div>
          <div class="text-xs text-slate-500">
            Settings for <b>Terminal #{{ selectedTerminal?.terminal_number }}</b>.
            Saved server-side; applies to any browser that operates as this terminal.
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="btn-secondary !text-xs"
            :disabled="!printerApiOK || openingDrawer || !pairedPrinter || isRegular"
            @click="openDrawer"
            :title="isRegular
              ? 'Regular printers have no cash drawer output'
              : 'Send a drawer-open pulse through the paired printer'"
          >
            {{ openingDrawer ? 'Opening…' : 'Open cash drawer' }}
          </button>
          <button
            type="button"
            class="btn-secondary !text-xs"
            :disabled="!printerApiOK || testPrinting || !pairedPrinter"
            @click="testPrint"
          >
            {{ testPrinting ? 'Printing…' : 'Test print' }}
          </button>
        </div>
      </div>

      <div
        v-if="loadingRecord"
        class="border-b border-slate-100 bg-slate-50 px-4 py-2 text-xs text-slate-500"
      >
        Loading terminal…
      </div>

      <div
        v-if="!printerApiOK"
        class="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800"
      >
        <b>{{ backendLabel }} printer API not available in this browser.</b> ESC/POS printing needs Chrome or Edge on Android, Windows, Mac, or Linux.
        <span v-if="draft.printer_connection === 'bluetooth'">
          Web Bluetooth also needs a printer that supports <b>BLE</b> — classic Bluetooth / SPP printers cannot be paired from a browser.
        </span>
      </div>
      <div
        v-if="printerApiOK && (pairedPrinter || testPrintStatus)"
        class="border-b border-slate-100 bg-slate-50 px-4 py-2 text-xs text-slate-600"
      >
        <div v-if="pairedPrinter">
          <span class="font-semibold">Paired on this browser:</span>
          <span class="font-mono">{{ pairedPrinter }}</span>
          <button class="ml-2 text-xs text-rose-600 underline" @click="unpairPrinter">Unpair</button>
        </div>
        <div v-if="testPrintStatus" class="mt-1 text-slate-500">{{ testPrintStatus }}</div>
      </div>

      <div class="card-body grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div class="sm:col-span-2">
          <label class="label">Default printer (this browser)</label>
          <div class="flex items-center gap-2">
            <select
              :value="activePrinterKey(effectiveConnection) || ''"
              :disabled="!canEdit || !printerApiOK || pairedDevices.length === 0"
              class="input font-mono"
              @change="onSelectPairedDevice($event.target.value)"
            >
              <option v-if="pairedDevices.length === 0" value="">
                {{ printerApiOK ? `No ${backendLabel} printer paired yet` : `${backendLabel} API unavailable` }}
              </option>
              <template v-else>
                <option value="">— None —</option>
                <option v-for="d in pairedDevices" :key="d.key" :value="d.key">
                  {{ d.label }} ({{ d.key }})
                </option>
              </template>
            </select>
            <button
              type="button"
              class="btn-secondary !text-xs"
              :disabled="!canEdit || !printerApiOK"
              @click="pairPrinter"
            >
              {{ isSpooler ? 'Refresh list' : `Add ${backendLabel} printer…` }}
            </button>
          </div>
          <p class="mt-1 text-xs text-slate-500">
            Pairing is <b>per-browser</b>, not per-terminal — each cashier station pairs the printer once.
            <span v-if="draft.printer_connection === 'bluetooth'">
              <br />Bluetooth printers must support <b>BLE</b>; classic Bluetooth / SPP models cannot be paired from a browser on any OS.
            </span>
          </p>
        </div>

        <div>
          <label class="label">Printer name (label)</label>
          <input
            v-model="draft.printer_name"
            :disabled="!canEdit"
            class="input"
            placeholder="EPSON TM-T20III"
          />
          <p class="mt-1 text-xs text-slate-500">Free-form label — auto-filled on first pairing.</p>
        </div>

        <div>
          <label class="label">Paper size</label>
          <select v-model="draft.printer_type" :disabled="!canEdit" class="input">
            <option v-for="(label, key) in PRINTER_TYPE_LABELS" :key="key" :value="key">
              {{ label }}
            </option>
          </select>
          <p class="mt-1 text-[11px] text-slate-500">
            Thermal uses an ESC/POS 58mm or 80mm roll layout. Regular prints a short-bond PDF.
          </p>
        </div>

        <div>
          <label class="label">Connection</label>
          <select v-model="draft.printer_connection" :disabled="!canEdit || isRegular" class="input">
            <option value="usb">USB / Direct (WebUSB)</option>
            <option value="bluetooth">Bluetooth (BLE)</option>
            <option value="spooler">System Printer (via POS Print Helper)</option>
            <option value="network">Network (IP)</option>
            <option value="serial">Serial</option>
          </select>
          <p v-if="isRegular" class="mt-1 text-[11px] text-slate-500">
            Regular printers always route through the POS Print Helper as a silent PDF print.
          </p>
          <p v-else-if="draft.printer_connection === 'spooler'" class="mt-1 text-[11px] text-slate-500">
            Talks to the local POS Print Helper (<span class="font-mono">127.0.0.1:47811</span>).
            No Zadig needed.
          </p>
        </div>

        <div v-if="draft.printer_connection === 'network'">
          <label class="label">Printer IP</label>
          <input
            v-model="draft.printer_ip"
            :disabled="!canEdit"
            class="input font-mono"
            placeholder="192.168.1.50"
          />
        </div>
        <div v-if="draft.printer_connection === 'network'">
          <label class="label">Port</label>
          <input
            type="number"
            v-model.number="draft.printer_port"
            :disabled="!canEdit"
            class="input font-mono"
            placeholder="9100"
          />
        </div>

        <div>
          <label class="label">Receipt copies</label>
          <select v-model.number="draft.receipt_copies" :disabled="!canEdit" class="input">
            <option :value="1">1 copy</option>
            <option :value="2">2 copies (customer + file)</option>
            <option :value="3">3 copies</option>
          </select>
        </div>

        <div class="flex flex-col justify-end gap-2 sm:col-span-2">
          <label class="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              v-model="draft.auto_print_receipt"
              :disabled="!canEdit"
              class="h-4 w-4"
            />
            <span class="font-medium text-slate-700 dark:text-slate-200">Auto-print receipt after each payment</span>
          </label>
          <label class="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              v-model="draft.open_cash_drawer"
              :disabled="!canEdit"
              class="h-4 w-4"
            />
            <span class="font-medium text-slate-700 dark:text-slate-200">Open cash drawer on cash payment</span>
          </label>
        </div>
      </div>
    </div>

    </div><!-- /LEFT col -->

    <!-- RIGHT: sample receipt preview -->
    <div class="xl:col-span-1">
      <div class="card sticky top-4">
        <div class="card-header">
          <div>
            <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Sample Print</div>
            <div class="text-xs text-slate-500">
              <template v-if="selectedTerminal">
                Preview for <b>Terminal #{{ selectedTerminal.terminal_number }}</b> using the draft above.
              </template>
              <template v-else>
                Pick a terminal to render a sample receipt.
              </template>
            </div>
          </div>
          <span class="badge-info">Sample</span>
        </div>
        <div class="card-body">
          <SampleReceiptPreview
            :printer-type="draft.printer_type"
            :terminal-number="selectedTerminal?.terminal_number"
          />
          <div
            v-if="selectedUuid"
            class="mt-3 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            <div class="mb-1 font-semibold text-slate-700 dark:text-slate-200">Printer behavior on this terminal</div>
            <ul class="space-y-0.5">
              <li>Paper: <b>{{ PRINTER_TYPE_LABELS[draft.printer_type] || draft.printer_type }}</b></li>
              <li>Connection: <b>{{ isRegular ? 'spooler (forced)' : draft.printer_connection }}</b></li>
              <li>Copies per payment: <b>{{ draft.receipt_copies || 1 }}</b></li>
              <li>Auto-print: <b>{{ draft.auto_print_receipt ? 'on' : 'off' }}</b></li>
              <li>Cash drawer kick: <b>{{ draft.open_cash_drawer ? 'on cash payments' : 'off' }}</b></li>
            </ul>
          </div>
          <div
            v-if="dirty"
            class="mt-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
          >
            Preview reflects unsaved draft. Click <b>Save changes</b> to apply.
          </div>
        </div>
      </div>
    </div>

    </div><!-- /grid -->
  </div>
</template>

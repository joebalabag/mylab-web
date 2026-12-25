<script setup>
import { computed } from 'vue'
import { useTenantStore } from '../stores/tenant'
import { useAuthStore } from '../stores/auth'
import { money, formatDateTime } from '../utils/format'

const props = defineProps({
  // Paper size the preview renders for:
  //   'thermal_58mm' | 'thermal_80mm' | 'regular_a4' | 'regular_letter'
  printerType: { type: String, default: 'thermal_58mm' },
  // Optional override — picked terminal's number appears on the receipt
  // footer, so the preview reflects the row currently being edited.
  terminalNumber: { type: [String, Number], default: null }
})

const tenant = useTenantStore()
const auth = useAuthStore()

// Live tenant snapshot used for the header. Receipt header can be
// multi-line text configured under Company Settings — we honor it here
// so the preview matches real print output, not just a generic header.
const headerLines = computed(() => {
  const raw = tenant.current?.receiptHeader
  if (!raw) return []
  return String(raw)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
})

const fallbackHeader = computed(() => ({
  name: tenant.current?.name || 'Your Laboratory',
  address:
    [tenant.current?.address1, tenant.current?.city, tenant.current?.province]
      .filter(Boolean)
      .join(', ') || 'Address line'
}))

const isThermal = computed(
  () => props.printerType === 'thermal_58mm' || props.printerType === 'thermal_80mm'
)
const isNarrowThermal = computed(() => props.printerType === 'thermal_58mm')

// Sample payment payload — static, so the preview looks the same every
// time an operator opens Terminal Settings. Picked to exercise the
// discount / tendered / change rows.
const sample = {
  payment_number: 'PY-000123',
  payment_date: new Date(),
  patient_name: 'Juan Dela Cruz',
  items: [
    { code: 'CBC', name: 'Complete Blood Count', line_selling_price: 250 },
    { code: 'FBS', name: 'Fasting Blood Sugar', line_selling_price: 150 },
    { code: 'URINA', name: 'Urinalysis', line_selling_price: 120 }
  ],
  subtotal: 520,
  discount_amount: 20,
  total: 500,
  amount_tendered: 1000,
  change_amount: 500,
  payment_method: 'Cash'
}
</script>

<template>
  <!-- Regular (short-bond / A4) layout — table-based 6-column grid to
       match what the cashier's current PaymentsView prints. -->
  <div
    v-if="!isThermal"
    class="receipt-sheet-preview mx-auto w-full max-w-sm rounded-md border border-slate-200 bg-white p-3 font-sans text-[11px] leading-tight text-slate-900"
    style="font-family: Calibri, Arial, sans-serif"
  >
    <table class="w-full border-collapse">
      <tbody>
        <template v-if="headerLines.length">
          <tr v-for="(line, i) in headerLines" :key="'hdr' + i">
            <td colspan="6" class="text-center" :class="i === 0 && 'font-semibold'">
              {{ line || ' ' }}
            </td>
          </tr>
        </template>
        <template v-else>
          <tr>
            <td colspan="6" class="text-center font-semibold">{{ fallbackHeader.name }}</td>
          </tr>
          <tr>
            <td colspan="6" class="text-center">{{ fallbackHeader.address }}</td>
          </tr>
        </template>

        <tr><td colspan="6" class="border-t border-dashed border-slate-400 p-0"></td></tr>

        <tr>
          <td>Payment Slip</td>
          <td colspan="3" class="text-blue-800">{{ sample.payment_number }}</td>
          <td>Date</td>
          <td class="text-right text-blue-800">{{ formatDateTime(sample.payment_date) }}</td>
        </tr>
        <tr>
          <td>Payee</td>
          <td colspan="5" class="text-blue-800">{{ sample.patient_name }}</td>
        </tr>

        <tr>
          <td colspan="6" class="text-center font-semibold">Particulars</td>
        </tr>
        <tr class="border-b border-slate-500">
          <td colspan="5" class="font-semibold">Item</td>
          <td class="text-right font-semibold">Amount</td>
        </tr>
        <tr v-for="it in sample.items" :key="it.code" class="align-top">
          <td colspan="5">{{ it.code }} · {{ it.name }}</td>
          <td class="text-right">{{ money(it.line_selling_price) }}</td>
        </tr>

        <tr><td colspan="6" class="border-t border-dashed border-slate-400 p-0"></td></tr>

        <tr>
          <td></td>
          <td>Discount</td>
          <td></td>
          <td class="text-right text-blue-800">{{ money(sample.discount_amount) }}</td>
          <td>Sub Total</td>
          <td class="text-right text-blue-800">{{ money(sample.subtotal) }}</td>
        </tr>
        <tr>
          <td></td>
          <td>Payment Method</td>
          <td></td>
          <td class="text-right">{{ sample.payment_method }}</td>
          <td>Due</td>
          <td class="text-right">{{ money(sample.total) }}</td>
        </tr>
        <tr>
          <td></td>
          <td>Tendered</td>
          <td></td>
          <td class="text-right text-blue-800">{{ money(sample.amount_tendered) }}</td>
          <td>Change</td>
          <td class="text-right text-blue-800">{{ money(sample.change_amount) }}</td>
        </tr>

        <tr class="text-[10px]">
          <td>Cashier</td>
          <td class="text-blue-800">{{ auth.user?.name || auth.user?.username || 'sample-user' }}</td>
          <td></td>
          <td class="text-right">Terminal</td>
          <td colspan="2" class="text-center text-blue-800">
            #{{ terminalNumber ?? '—' }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- Thermal roll layout — narrow single-column, monospace. Width maps
       to the chosen roll size (58mm ≈ ~220px of chars; 80mm ≈ ~300px). -->
  <div
    v-else
    class="receipt-thermal-preview mx-auto rounded border border-dashed border-slate-300 bg-white px-2 py-3 font-mono text-[10px] leading-snug text-slate-900"
    :style="{ width: isNarrowThermal ? '220px' : '300px' }"
  >
    <div class="text-center font-semibold">
      <template v-if="headerLines.length">
        <div v-for="(line, i) in headerLines" :key="'thdr' + i" :class="i !== 0 && 'font-normal'">
          {{ line }}
        </div>
      </template>
      <template v-else>
        <div>{{ fallbackHeader.name }}</div>
        <div class="font-normal">{{ fallbackHeader.address }}</div>
      </template>
    </div>

    <div class="my-1 border-t border-dashed border-slate-400"></div>

    <div class="flex justify-between">
      <span>Slip</span>
      <span>{{ sample.payment_number }}</span>
    </div>
    <div class="flex justify-between">
      <span>Date</span>
      <span>{{ formatDateTime(sample.payment_date) }}</span>
    </div>
    <div class="truncate">Payee: {{ sample.patient_name }}</div>

    <div class="my-1 border-t border-dashed border-slate-400"></div>
    <div class="text-center font-semibold">Particulars</div>

    <div v-for="it in sample.items" :key="'t' + it.code" class="flex justify-between gap-2">
      <span class="truncate">{{ it.code }} {{ it.name }}</span>
      <span class="shrink-0 tabular-nums">{{ money(it.line_selling_price) }}</span>
    </div>

    <div class="my-1 border-t border-dashed border-slate-400"></div>

    <div class="flex justify-between">
      <span>Discount</span>
      <span class="tabular-nums">{{ money(sample.discount_amount) }}</span>
    </div>
    <div class="flex justify-between">
      <span>Sub Total</span>
      <span class="tabular-nums">{{ money(sample.subtotal) }}</span>
    </div>
    <div class="flex justify-between font-semibold">
      <span>Total Due</span>
      <span class="tabular-nums">{{ money(sample.total) }}</span>
    </div>
    <div class="flex justify-between">
      <span>Cash</span>
      <span class="tabular-nums">{{ money(sample.amount_tendered) }}</span>
    </div>
    <div class="flex justify-between">
      <span>Change</span>
      <span class="tabular-nums">{{ money(sample.change_amount) }}</span>
    </div>

    <div class="my-1 border-t border-dashed border-slate-400"></div>

    <div class="flex justify-between text-[9px]">
      <span>Cashier</span>
      <span class="truncate">{{ auth.user?.name || auth.user?.username || 'sample-user' }}</span>
    </div>
    <div class="flex justify-between text-[9px]">
      <span>Terminal</span>
      <span>#{{ terminalNumber ?? '—' }}</span>
    </div>

    <div class="mt-2 text-center text-[9px]">— Thank you —</div>
  </div>
</template>

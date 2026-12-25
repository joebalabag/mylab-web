<script setup>
import { computed, onMounted, ref } from 'vue'
import { useTenantTerminalsStore } from '../stores/tenantTerminals'
import { useAuthStore } from '../stores/auth'
import Modal from './Modal.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import EmptyState from './EmptyState.vue'
import SkeletonRows from './SkeletonRows.vue'
import RowActionMenu from './RowActionMenu.vue'
import MobileFilterBar from './MobileFilterBar.vue'
import { formatDateTime } from '../utils/format'

const terminals = useTenantTerminalsStore()
const auth = useAuthStore()

const canEdit = computed(() => {
  if (auth.user?.type === 'admin') return true
  const r = (auth.role || '').toLowerCase()
  return r === 'admin' || r === 'manager'
})

const search = ref('')
const statusFilter = ref('')
const listError = ref('')

async function loadTerminals() {
  listError.value = ''
  terminals.setFilters({
    tenant_uuid: auth.tenantUuid || '',
    keywords: search.value.trim(),
    status: statusFilter.value ? [statusFilter.value] : []
  })
  try {
    await terminals.fetch()
  } catch (e) {
    listError.value = e?.message || 'Failed to load terminals'
  }
}
onMounted(loadTerminals)

function onSearchEnter() {
  loadTerminals()
}
function onFilterChange() {
  loadTerminals()
}

const filtered = computed(() => terminals.items)
const totalCount = computed(() => terminals.total || terminals.items.length)
const activeCount = computed(() => terminals.items.filter((t) => t.status === 'active').length)

const toast = ref('')
const toastTone = ref('emerald')
let toastTimer = null
function flash(m, tone = 'emerald') {
  toast.value = m
  toastTone.value = tone
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = ''), 2500)
}
function flashError(e, fallback) {
  flash(e?.message || fallback || 'Something went wrong', 'rose')
}

const showForm = ref(false)
const editing = ref(null)
const form = ref({ terminal_number: null })
const formError = ref('')
const submitting = ref(false)

function openAdd() {
  editing.value = null
  form.value = { terminal_number: nextAvailableNumber() }
  formError.value = ''
  showForm.value = true
}
function openEdit(t) {
  editing.value = t
  form.value = { terminal_number: Number(t.terminal_number) || null }
  formError.value = ''
  showForm.value = true
}

function nextAvailableNumber() {
  const taken = new Set(
    terminals.items.map((t) => Number(t.terminal_number)).filter(Number.isFinite)
  )
  let n = 1
  while (taken.has(n)) n += 1
  return n
}

async function submit() {
  formError.value = ''
  const n = Number(form.value.terminal_number)
  if (!Number.isInteger(n) || n < 1) {
    formError.value = 'Terminal number must be a whole number ≥ 1'
    return
  }
  submitting.value = true
  try {
    if (editing.value) {
      await terminals.update(editing.value.uuid, { terminal_number: n })
      flash(`Updated Terminal #${n}`)
    } else {
      const created = await terminals.create({
        tenant_uuid: auth.tenantUuid || undefined,
        terminal_number: n
      })
      flash(`Created Terminal #${created?.terminal_number ?? n}`)
    }
    showForm.value = false
  } catch (e) {
    formError.value = e?.message || 'Failed to save terminal'
  } finally {
    submitting.value = false
  }
}

const confirmDelete = ref({ show: false, term: null })
function askDelete(t) {
  confirmDelete.value = { show: true, term: t }
}
async function doDelete() {
  const t = confirmDelete.value.term
  confirmDelete.value = { show: false, term: null }
  try {
    await terminals.remove(t.uuid)
    flash(`Deleted Terminal #${t.terminal_number}`)
  } catch (e) {
    flashError(e, 'Failed to delete terminal')
  }
}

const confirmStatus = ref({ show: false, term: null, next: '' })
function askToggleStatus(t) {
  const next = t.status === 'active' ? 'inactive' : 'active'
  confirmStatus.value = { show: true, term: t, next }
}
async function doToggleStatus() {
  const { term, next } = confirmStatus.value
  confirmStatus.value = { show: false, term: null, next: '' }
  try {
    await terminals.setStatus(term.uuid, next)
    flash(`Terminal #${term.terminal_number} is now ${next}`)
  } catch (e) {
    flashError(e, 'Failed to update status')
  }
}

function actionsFor(t) {
  const isActive = t.status === 'active'
  return [
    { label: 'Edit terminal', icon: 'edit', onClick: () => openEdit(t) },
    {
      label: isActive ? 'Deactivate terminal' : 'Activate terminal',
      icon: isActive ? 'deactivate' : 'activate',
      variant: isActive ? 'danger' : 'success',
      onClick: () => askToggleStatus(t)
    },
    { divider: true },
    { label: 'Delete terminal', icon: 'trash', variant: 'danger', onClick: () => askDelete(t) }
  ]
}

function printerSummary(t) {
  const parts = []
  if (t.printer_name) parts.push(t.printer_name)
  if (t.printer_type) parts.push(t.printer_type)
  if (t.printer_connection) parts.push(t.printer_connection)
  return parts.length ? parts.join(' · ') : '—'
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="grid grid-cols-2 gap-3">
      <div class="card">
        <div class="card-body">
          <div class="text-xs font-semibold uppercase text-slate-500">Total Terminals</div>
          <div class="mt-1 text-2xl font-bold">{{ totalCount }}</div>
        </div>
      </div>
      <div class="card">
        <div class="card-body">
          <div class="text-xs font-semibold uppercase text-slate-500">Active</div>
          <div class="mt-1 text-2xl font-bold text-emerald-600">{{ activeCount }}</div>
          <div class="mt-1 text-[11px] text-slate-500">Plan cap: unlimited</div>
        </div>
      </div>
    </div>

    <div class="card flex flex-col overflow-hidden">
      <div class="card-header">
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">All Terminals</div>
          <div class="text-xs text-slate-500">
            {{ filtered.length }} shown
            <span v-if="terminals.loading" class="ml-1 text-brand-600">· loading…</span>
          </div>
        </div>
        <MobileFilterBar>
          <input
            v-model="search"
            @keyup.enter="onSearchEnter"
            placeholder="Search terminal… (Enter)"
            class="input w-full sm:w-64"
          />
          <select
            v-model="statusFilter"
            @change="onFilterChange"
            class="input w-full sm:w-36"
          >
            <option value="">All status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <button
            class="btn-secondary"
            @click="loadTerminals"
            :disabled="terminals.loading"
            title="Refresh"
          >
            Refresh
          </button>
          <template #action>
            <button class="btn-primary" :disabled="!canEdit" @click="openAdd">+ Add Terminal</button>
          </template>
        </MobileFilterBar>
      </div>

      <transition name="fade">
        <div
          v-if="toast"
          class="border-t px-4 py-2 text-sm"
          :class="toastTone === 'emerald'
            ? 'border-emerald-100 bg-emerald-50 text-emerald-800'
            : 'border-rose-100 bg-rose-50 text-rose-800'"
        >
          {{ toast }}
        </div>
      </transition>

      <div
        v-if="listError"
        class="border-t border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-800"
      >
        {{ listError }}
      </div>

      <div class="min-h-0 flex-1 overflow-auto">
        <SkeletonRows
          v-if="terminals.loading && !terminals.items.length"
          :rows="4"
          label="Loading terminals…"
          :columns="['bar', 'lines', 'wide', 'pill', 'dot']"
        />
        <table class="table" v-else-if="filtered.length">
          <thead class="sticky top-0 z-10 bg-slate-50 shadow-[inset_0_-1px_0_theme(colors.slate.100)]">
            <tr>
              <th class="w-24">Terminal #</th>
              <th class="hidden md:table-cell">Printer</th>
              <th>Status</th>
              <th class="hidden md:table-cell">Created</th>
              <th class="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="t in filtered"
              :key="t.uuid"
              :class="t.status !== 'active' && 'bg-slate-50/50'"
            >
              <td>
                <span class="font-mono text-base font-bold text-slate-700 dark:text-slate-200">#{{ t.terminal_number }}</span>
              </td>
              <td class="hidden md:table-cell text-xs text-slate-600 dark:text-slate-300">{{ printerSummary(t) }}</td>
              <td>
                <span
                  class="badge"
                  :class="t.status === 'active' ? 'badge-success' : 'badge-danger'"
                >
                  {{ t.status === 'active' ? 'Active' : 'Inactive' }}
                </span>
              </td>
              <td class="hidden md:table-cell text-xs text-slate-500">
                {{ formatDateTime(t.created_at) }}
              </td>
              <td class="text-right">
                <RowActionMenu :actions="actionsFor(t)" />
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-else-if="!terminals.loading"
          title="No terminals"
          message="Add a terminal to register a cashier station."
        />
      </div>
    </div>

    <Modal
      :show="showForm"
      :title="editing ? `Edit Terminal #${editing.terminal_number}` : 'Add Terminal'"
      @close="showForm = false"
    >
      <form id="terminalForm" @submit.prevent="submit" class="space-y-4">
        <div>
          <label class="label">Terminal number</label>
          <input
            v-model.number="form.terminal_number"
            type="number"
            required
            min="1"
            step="1"
            class="input font-mono"
            placeholder="1"
          />
          <p class="mt-1 text-xs text-slate-500">
            Whole number, unique per tenant. Identifies the cashier station on receipts.
          </p>
        </div>
        <div class="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          Printer config (paper size, connection, copies, auto-print, cash drawer) lives in
          <b>Administration → Terminal Settings</b>.
        </div>
        <div
          v-if="formError"
          class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
        >
          {{ formError }}
        </div>
      </form>
      <template #footer>
        <button class="btn-secondary" :disabled="submitting" @click="showForm = false">Cancel</button>
        <button class="btn-primary" :disabled="submitting" form="terminalForm" type="submit">
          {{ submitting ? 'Saving…' : editing ? 'Save' : 'Create' }}
        </button>
      </template>
    </Modal>

    <ConfirmDialog
      :show="confirmStatus.show"
      :title="confirmStatus.next === 'active' ? 'Activate terminal' : 'Deactivate terminal'"
      :message="confirmStatus.next === 'active'
        ? `Make Terminal #${confirmStatus.term?.terminal_number} available to cashiers again?`
        : `Terminal #${confirmStatus.term?.terminal_number} will be hidden from cashiers. Continue?`"
      :confirm-text="confirmStatus.next === 'active' ? 'Activate' : 'Deactivate'"
      :danger="confirmStatus.next !== 'active'"
      @close="confirmStatus = { show: false, term: null, next: '' }"
      @confirm="doToggleStatus"
    />

    <ConfirmDialog
      :show="confirmDelete.show"
      title="Delete terminal"
      :message="confirmDelete.term
        ? `This will permanently delete Terminal #${confirmDelete.term.terminal_number}. This cannot be undone.`
        : ''"
      confirm-text="Delete"
      @close="confirmDelete = { show: false, term: null }"
      @confirm="doDelete"
    />
  </div>
</template>

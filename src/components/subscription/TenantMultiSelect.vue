<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: Array, required: true },         // string[] of tenant uuids
  tenants:    { type: Array, required: true },         // [{ uuid, display_name, store_code, owner: { uuid, name, business_name } | null }]
  disabled:   { type: Boolean, default: false },
  placeholder: { type: String, default: 'Pick one or more tenants…' },
  loading:    { type: Boolean, default: false },
  isDisabledFn: { type: Function, default: null },
  disabledBadge: { type: String, default: '' },
})
const emit = defineEmits(['update:modelValue'])

const open    = ref(false)
const query   = ref('')
const rootEl  = ref(null)
const inputEl = ref(null)

const selectedUuids = computed(() => new Set(props.modelValue))

const tenantsByUuid = computed(() => {
  const m = new Map()
  for (const t of props.tenants) m.set(t.uuid, t)
  return m
})

// Dropdown items: filter by query, then group by owner. Tenants with no owner
// appear under a synthetic 'unassigned' bucket at the bottom.
const groupedItems = computed(() => {
  const q = query.value.trim().toLowerCase()
  const filtered = q
    ? props.tenants.filter(t =>
        (t.display_name || '').toLowerCase().includes(q)
        || (t.store_code || '').toLowerCase().includes(q)
        || (t.owner?.name || '').toLowerCase().includes(q)
        || (t.owner?.business_name || '').toLowerCase().includes(q))
    : props.tenants

  const groups = new Map()  // ownerKey → { owner, tenants[] }
  for (const t of filtered) {
    const key = t.owner?.uuid || '__none__'
    if (!groups.has(key)) {
      groups.set(key, {
        owner: t.owner || null,
        ownerLabel: t.owner?.business_name || t.owner?.name || 'Unassigned',
        tenants: [],
      })
    }
    groups.get(key).tenants.push(t)
  }
  // Named owners first, unassigned last.
  return Array.from(groups.values())
    .sort((a, b) => {
      if (!a.owner && b.owner) return 1
      if (a.owner && !b.owner) return -1
      return a.ownerLabel.localeCompare(b.ownerLabel)
    })
})

function isTenantDisabled(t) {
  return typeof props.isDisabledFn === 'function' && !!props.isDisabledFn(t)
}

function toggleTenant(uuid) {
  const t = tenantsByUuid.value.get(uuid)
  if (t && isTenantDisabled(t)) return
  const set = new Set(props.modelValue)
  if (set.has(uuid)) set.delete(uuid); else set.add(uuid)
  emit('update:modelValue', Array.from(set))
}

function addAllFromGroup(group) {
  const set = new Set(props.modelValue)
  for (const t of group.tenants) {
    if (isTenantDisabled(t)) continue
    set.add(t.uuid)
  }
  emit('update:modelValue', Array.from(set))
}

function removeChip(uuid) {
  emit('update:modelValue', props.modelValue.filter(u => u !== uuid))
}

function openDropdown() {
  if (props.disabled) return
  open.value = true
  queueMicrotask(() => inputEl.value?.focus())
}
function closeDropdown() {
  open.value = false
  query.value = ''
}

// Close on outside click.
function onDocClick(e) {
  if (!rootEl.value) return
  if (!rootEl.value.contains(e.target)) closeDropdown()
}
watch(open, (v) => {
  if (v) document.addEventListener('mousedown', onDocClick)
  else   document.removeEventListener('mousedown', onDocClick)
})
</script>

<template>
  <div ref="rootEl" class="relative">
    <!-- Trigger pill (chips + "+" affordance) -->
    <div role="button"
         class="input flex min-h-[2.5rem] w-full flex-wrap items-center gap-1 text-left"
         :class="disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'"
         :tabindex="disabled ? -1 : 0"
         :aria-disabled="disabled"
         aria-haspopup="listbox"
         :aria-expanded="open"
         @click="openDropdown"
         @keydown.enter.prevent="openDropdown"
         @keydown.space.prevent="openDropdown">
      <span v-if="!modelValue.length" class="text-slate-400">{{ placeholder }}</span>
      <span v-for="uuid in modelValue" :key="uuid"
            class="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-800">
        {{ tenantsByUuid.get(uuid)?.display_name
           || tenantsByUuid.get(uuid)?.store_code
           || uuid.slice(0, 8) + '…' }}
        <button type="button" class="ml-0.5 text-indigo-600 hover:text-indigo-900"
                :disabled="disabled"
                :aria-label="`Remove ${tenantsByUuid.get(uuid)?.display_name || tenantsByUuid.get(uuid)?.store_code || uuid.slice(0, 8)}`"
                @click.stop="removeChip(uuid)">×</button>
      </span>
      <span v-if="!disabled" class="ml-auto text-slate-400">▾</span>
    </div>

    <!-- Dropdown -->
    <div v-if="open"
         role="listbox"
         aria-label="Tenants"
         class="absolute left-0 right-0 z-30 mt-1 max-h-72 overflow-auto rounded-md border border-slate-200 bg-white shadow-lg">
      <div class="sticky top-0 border-b border-slate-100 bg-white p-2">
        <input ref="inputEl" v-model="query" type="text"
               placeholder="Search tenants by name, store code, or owner…"
               class="input w-full !h-8 !text-xs" />
      </div>
      <div v-if="loading" class="p-3 text-center text-xs text-slate-500">Loading tenants…</div>
      <div v-else-if="!groupedItems.length" class="p-3 text-center text-xs text-slate-500">
        No matching tenants.
      </div>
      <div v-else>
        <div v-for="group in groupedItems" :key="group.owner?.uuid || '__none__'" class="py-1">
          <div class="flex items-center justify-between gap-2 bg-slate-50 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
            <span>{{ group.ownerLabel }}</span>
            <template v-if="(group.tenants.filter(t => !isTenantDisabled(t)).length) > 1">
              <button type="button"
                      class="text-[10px] font-semibold text-indigo-600 hover:underline"
                      @click="addAllFromGroup(group)">
                + Add all ({{ group.tenants.filter(t => !isTenantDisabled(t)).length }})
              </button>
            </template>
          </div>
          <button v-for="t in group.tenants" :key="t.uuid"
                  type="button"
                  :disabled="isTenantDisabled(t)"
                  :class="[
                    'flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm',
                    isTenantDisabled(t) ? 'cursor-not-allowed opacity-50' : 'hover:bg-indigo-50',
                  ]"
                  @click="toggleTenant(t.uuid)">
            <span class="min-w-0 flex-1 truncate">
              <span class="font-medium text-slate-800">{{ t.display_name || t.store_code }}</span>
              <span v-if="t.store_code" class="ml-1 font-mono text-[10px] text-slate-500">· {{ t.store_code }}</span>
              <span v-if="isTenantDisabled(t) && disabledBadge"
                    class="ml-2 rounded bg-amber-100 px-1 py-0 text-[9px] font-bold text-amber-800">
                {{ disabledBadge }}
              </span>
            </span>
            <span v-if="selectedUuids.has(t.uuid)" class="text-indigo-600">✓</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

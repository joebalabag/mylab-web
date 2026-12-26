import { defineStore } from 'pinia'

// Which terminal this browser is currently operating as.
// Per-browser, per-tenant; persisted in localStorage so the cashier
// doesn't have to re-pick on every reload. Grocery uses the same pattern.

const keyFor = (tenantUuid) => `mylab.activeTerminal.${tenantUuid || 'default'}`

function readStored(tenantUuid) {
  try {
    const raw = localStorage.getItem(keyFor(tenantUuid))
    return raw ? JSON.parse(raw) : null
  } catch (_) {
    return null
  }
}

function writeStored(tenantUuid, value) {
  try {
    if (!value) localStorage.removeItem(keyFor(tenantUuid))
    else localStorage.setItem(keyFor(tenantUuid), JSON.stringify(value))
  } catch (_) {
    /* private mode / disabled storage — proceed in-memory only */
  }
}

export const useActiveTerminalStore = defineStore('activeTerminal', {
  state: () => ({
    tenantUuid: '',
    uuid: '',
    record: null
  }),
  actions: {
    bind(tenantUuid) {
      this.tenantUuid = tenantUuid || ''
      const stored = readStored(this.tenantUuid)
      this.uuid = stored?.uuid || ''
      this.record = stored?.record || null
    },
    setActive(uuid, record = null) {
      this.uuid = uuid || ''
      this.record = record
      writeStored(this.tenantUuid, uuid ? { uuid, record } : null)
    },
    hydrateRecord(record) {
      if (!record || record.uuid !== this.uuid) return
      this.record = record
      writeStored(this.tenantUuid, { uuid: this.uuid, record })
    },
    clear() {
      this.uuid = ''
      this.record = null
      writeStored(this.tenantUuid, null)
    }
  }
})

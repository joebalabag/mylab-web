import { api } from './client'

// Dashboard list. User tokens are auto-scoped on the server;
// tenant_uuid is only used by admin tokens.
export function listTenantTerminals(filters = {}) {
  const query = {}
  if (filters.tenant_uuid) query.tenant_uuid = filters.tenant_uuid
  if (filters.keywords)    query.keywords    = filters.keywords
  if (Array.isArray(filters.status) && filters.status.length) query.status = filters.status
  query.page_number = filters.page_number ?? 0
  query.page_size   = filters.page_size   ?? 0
  return api.get('/tenant-terminal/dashboard', { query })
}

export function viewTenantTerminal(uuid) {
  return api.get(`/tenant-terminal/view/${uuid}`)
}

export function createTenantTerminal(payload) {
  return api.post('/tenant-terminal/create', payload)
}

export function updateTenantTerminal(uuid, payload) {
  return api.patch(`/tenant-terminal/update/${uuid}`, payload)
}

export function deleteTenantTerminal(uuid) {
  return api.delete(`/tenant-terminal/delete/${uuid}`)
}

export function setTenantTerminalStatus(uuid, status) {
  return api.patch(`/tenant-terminal/set-status/${uuid}`, { status })
}

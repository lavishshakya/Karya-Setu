// Admin console API (live mode).
import { api, openPrivateFile, withQuery } from '@/lib/api'

export const adminApi = {
  stats: () => api('/admin/stats').then((r) => r.stats),
  activity: (params) => api(withQuery('/admin/activity', params)),
  users: (params) => api(withQuery('/admin/users', params)),
  user: (id) => api(`/admin/users/${id}`),
  setStatus: (id, body) => api(`/admin/users/${id}/status`, { method: 'PATCH', body }).then((r) => r.user),
  setVerified: (id, verified) =>
    api(`/admin/users/${id}/verification`, { method: 'PATCH', body: { verified } }).then((r) => r.user),
  bulk: (body) => api('/admin/users/bulk', { method: 'POST', body }),
  documents: (params) => api(withQuery('/admin/documents', params)),
  reviewDocument: (id, body) => api(`/admin/documents/${id}`, { method: 'PATCH', body }).then((r) => r.document),
  openDocument: (id) => openPrivateFile(`/users/me/documents/${id}`),
  overdueEmployers: () => api('/admin/payments/overdue-employers').then((r) => r.employers),
}

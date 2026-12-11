// Job Applications API (live mode). Mock mode uses src/data/jobs.js.
import { api, withQuery } from '@/lib/api'

export const applicationsApi = {
  list: (params) => api(withQuery('/applications', params)),
  forJob: (jobId, params) => api(withQuery(`/applications/job/${jobId}`, params)),
  stats: (params) => api(withQuery('/applications/stats', params)),
  get: (id) => api(`/applications/${id}`).then((r) => r.application),
  updateStatus: (id, body) => api(`/applications/${id}/status`, { method: 'PATCH', body }).then((r) => r.application),
  shortlist: (id, remark = '') =>
    api(`/applications/${id}/shortlist`, { method: 'POST', body: { remark } }).then((r) => r.application),
  accept: (id, remark = '') =>
    api(`/applications/${id}/accept`, { method: 'POST', body: { remark } }).then((r) => r.application),
  reject: (id, remark = '') =>
    api(`/applications/${id}/reject`, { method: 'POST', body: { remark } }).then((r) => r.application),
  withdraw: (id) => api(`/applications/${id}/withdraw`, { method: 'PATCH' }),
}

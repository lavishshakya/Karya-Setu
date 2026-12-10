// Jobs API (live mode). Mock mode falls back to src/data/jobs.js.
import { api, withQuery } from '@/lib/api'

export const JOB_TYPES = [
  { value: 'daily', label: 'Daily wage' },
  { value: 'contract', label: 'Contract' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'seasonal', label: 'Seasonal' },
]

export const JOB_TYPE_LABELS = Object.fromEntries(JOB_TYPES.map((t) => [t.value, t.label]))

export const jobsApi = {
  list: (params) => api(withQuery('/jobs', params)),
  nearby: (params) => api(withQuery('/jobs/nearby', params)),
  recommended: (params) => api(withQuery('/jobs/recommended', params)),
  mine: (params) => api(withQuery('/jobs/mine', params)),
  myApplications: () => api('/jobs/applications/mine'),
  get: (id) => api(`/jobs/${id}`).then((r) => r.job),
  create: (body) => api('/jobs', { method: 'POST', body }).then((r) => r.job),
  update: (id, body) => api(`/jobs/${id}`, { method: 'PATCH', body }).then((r) => r.job),
  remove: (id) => api(`/jobs/${id}`, { method: 'DELETE' }),
  apply: (id) => api(`/jobs/${id}/apply`, { method: 'POST' }),
  withdraw: (id) => api(`/jobs/${id}/apply`, { method: 'DELETE' }),
}

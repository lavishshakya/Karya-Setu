// Attendance & Work History APIs (live mode). Mock mode uses src/data/lifecycle.js.
import { api, withQuery } from '@/lib/api'

export const attendanceApi = {
  list: (params) => api(withQuery('/attendance', params)),
  forJob: (jobId, params) => api(withQuery(`/attendance/job/${jobId}`, params)),
  forWorker: (params) => api(withQuery('/attendance/worker', params)),
  summary: (params) => api(withQuery('/attendance/summary', params)),
  mark: (body) => api('/attendance', { method: 'POST', body }).then((r) => r.attendance),
  markBulk: (body) => api('/attendance/bulk', { method: 'POST', body }),
  update: (id, body) => api(`/attendance/${id}`, { method: 'PATCH', body }).then((r) => r.attendance),
}

export const workHistoryApi = {
  list: () => api('/work-history'),
  get: (applicationId) => api(`/work-history/${applicationId}`),
}

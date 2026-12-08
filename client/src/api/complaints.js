// Complaints API (live mode).
import { api, openPrivateFile, withQuery } from '@/lib/api'

export const COMPLAINT_OUTCOMES = [
  'Paid in full',
  'Partial settlement agreed',
  'Complaint not upheld',
  'Referred to labour department',
  'Account suspended',
]

export const complaintsApi = {
  list: (params) => api(withQuery('/complaints', params)),
  stats: () => api('/complaints/stats').then((r) => r.stats),
  get: (id) => api(`/complaints/${id}`).then((r) => r.complaint),
  /** `form` is a FormData so evidence files can be attached. */
  create: (form) => api('/complaints', { method: 'POST', body: form }).then((r) => r.complaint),
  comment: (id, body) => api(`/complaints/${id}/comments`, { method: 'POST', body }).then((r) => r.complaint),
  update: (id, body) => api(`/complaints/${id}`, { method: 'PATCH', body }).then((r) => r.complaint),
  openEvidence: (id, fileId) => openPrivateFile(`/complaints/${id}/evidence/${fileId}`),
}

// Milestones still to come, by current status.
const UPCOMING = {
  open: ['Assigned to a labour facilitator', 'Resolved'],
  'in-review': ['Resolved'],
  escalated: ['Outcome from the labour department', 'Resolved'],
  resolved: [],
}

/** Timeline steps for the stepper UI: what has happened, then what is still to come. */
export function timelineSteps(complaint) {
  const done = complaint.timeline.map((e) => ({
    key: e.id ?? `${e.label}-${e.at}`,
    label: e.label,
    note: e.note,
    at: e.at,
    done: true,
    internal: e.internal,
  }))
  const upcoming = (UPCOMING[complaint.status] ?? []).map((label) => ({ key: `todo-${label}`, label, done: false }))
  return [...done, ...upcoming]
}

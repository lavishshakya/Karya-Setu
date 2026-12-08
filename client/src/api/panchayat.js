// Panchayat portal API (live mode).
import { api, withQuery } from '@/lib/api'

export const panchayatApi = {
  overview: () => api('/panchayat/overview').then((r) => r.overview),
  members: (params) => api(withQuery('/panchayat/members', params)).then((r) => r.members),
  createMember: (body) => api('/panchayat/members', { method: 'POST', body }).then((r) => r.member),
  updateMember: (id, body) => api(`/panchayat/members/${id}`, { method: 'PATCH', body }).then((r) => r.member),
  deleteMember: (id) => api(`/panchayat/members/${id}`, { method: 'DELETE' }),
  eligibility: (id) => api(`/panchayat/members/${id}/eligibility`).then((r) => r.schemes),
  enrol: (id, schemeId) =>
    api(`/panchayat/members/${id}/enrolments`, { method: 'POST', body: { schemeId } }).then((r) => r.member),
  unenrol: (id, schemeId) =>
    api(`/panchayat/members/${id}/enrolments/${schemeId}`, { method: 'DELETE' }).then((r) => r.member),
  schemes: () => api('/panchayat/schemes'),
  check: (person) => api('/panchayat/eligibility', { method: 'POST', body: person }).then((r) => r.schemes),
  events: (params) => api(withQuery('/panchayat/events', params)).then((r) => r.events),
  createEvent: (body) => api('/panchayat/events', { method: 'POST', body }).then((r) => r.event),
  deleteEvent: (id) => api(`/panchayat/events/${id}`, { method: 'DELETE' }),
}

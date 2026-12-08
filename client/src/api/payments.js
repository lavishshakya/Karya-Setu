// Payments API (live mode). See docs/PAYMENTS_COMPLAINTS_ADMIN_CONTRACT.md.
import { api, withQuery } from '@/lib/api'

export const PAYMENT_METHODS = ['UPI', 'Bank', 'Cash']

/** Status moves an employer may make; mirrors backend EMPLOYER_TRANSITIONS. */
export const EMPLOYER_TRANSITIONS = {
  pending: ['processing', 'paid', 'cancelled'],
  processing: ['paid', 'failed'],
  failed: ['processing', 'paid', 'cancelled'],
  disputed: ['paid'],
  paid: [],
  cancelled: [],
}

export const paymentsApi = {
  list: (params) => api(withQuery('/payments', params)),
  summary: () => api('/payments/summary').then((r) => r.summary),
  get: (id) => api(`/payments/${id}`).then((r) => r.payment),
  create: (body) => api('/payments', { method: 'POST', body }).then((r) => r.payment),
  update: (id, body) => api(`/payments/${id}`, { method: 'PATCH', body }).then((r) => r.payment),
  setStatus: (id, body) => api(`/payments/${id}/status`, { method: 'PATCH', body }).then((r) => r.payment),
  bulkStatus: (body) => api('/payments/bulk-status', { method: 'POST', body }),
}

const short = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short' })

/** "06 – 11 Oct" style label for a wage period. */
export function periodLabel(p) {
  const start = new Date(p.periodStart)
  const end = new Date(p.periodEnd)
  if (start.getMonth() === end.getMonth()) {
    return `${String(start.getDate()).padStart(2, '0')} – ${short.format(end)}`
  }
  return `${short.format(start)} – ${short.format(end)}`
}

/** Shape the payslip PDF helper expects. */
export const toPayslip = (p) => ({
  id: p.ref,
  period: periodLabel(p),
  employer: p.employerName,
  days: p.days,
  rate: p.rate,
  gross: p.gross,
  deductions: p.deductions,
  net: p.net,
  status: p.status,
  method: p.method,
})

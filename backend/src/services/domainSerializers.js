// Serializers for payments, complaints and panchayat records. Never expose storage keys,
// internal case notes (to non-admins) or anonymous complainants' identities (to respondents).
import { DAY, HOUR } from '../utils/query.js'

const idOf = (v) => (v ? String(v) : null)

export function serializePayment(p) {
  const now = Date.now()
  const open = !['paid', 'cancelled'].includes(p.status)
  return {
    id: String(p._id),
    ref: p.ref,
    employerId: idOf(p.employerId),
    employerName: p.employerName,
    workerId: idOf(p.workerId),
    workerName: p.workerName,
    workerCode: p.workerCode || '',
    district: p.district || '',
    jobId: idOf(p.jobId),
    jobTitle: p.jobTitle || '',
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    days: p.days,
    rate: p.rate,
    gross: p.gross,
    deductions: p.deductions,
    net: p.net,
    method: p.method,
    reference: p.reference || '',
    note: p.note || '',
    status: p.status,
    dueDate: p.dueDate,
    paidAt: p.paidAt,
    overdue: open && p.status !== 'disputed' && new Date(p.dueDate).getTime() < now,
    onTime: p.status === 'paid' && p.paidAt ? new Date(p.paidAt) <= new Date(p.dueDate) : null,
    complaintId: idOf(p.complaintId),
    statusHistory: (p.statusHistory || []).map((e) => ({
      status: e.status,
      at: e.at,
      byRole: e.byRole,
      note: e.note || '',
    })),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }
}

export function complaintSla(c, now = Date.now()) {
  if (c.status === 'resolved') return { state: 'closed', label: 'Closed', breached: false, dueAt: c.slaDueAt }
  if (c.status === 'escalated') return { state: 'external', label: 'Escalated', breached: false, dueAt: c.slaDueAt }
  const hoursLeft = (new Date(c.slaDueAt).getTime() - now) / HOUR
  const breached = hoursLeft < 0
  return {
    state: breached ? 'breached' : 'running',
    label: breached ? 'SLA breached' : `${Math.max(1, Math.ceil(hoursLeft))}h left`,
    breached,
    hoursLeft: Math.round(hoursLeft),
    dueAt: c.slaDueAt,
  }
}

/**
 * relation: 'admin' | 'complainant' | 'respondent' | 'panchayat'
 */
export function serializeComplaint(c, relation, extras = {}) {
  const hideIdentity = relation === 'respondent' && c.anonymous
  const showInternal = relation === 'admin'
  return {
    id: String(c._id),
    ref: c.ref,
    relation,
    category: c.category,
    title: c.title,
    description: c.description,
    against: c.against,
    againstLinked: Boolean(c.againstUserId),
    amount: c.amount ?? null,
    priority: c.priority,
    status: c.status,
    anonymous: Boolean(c.anonymous),
    complainant: hideIdentity
      ? { name: 'Anonymous', role: c.complainantRole }
      : { id: idOf(c.complainantId), name: c.complainantName, role: c.complainantRole },
    district: c.district || '',
    paymentId: idOf(c.paymentId),
    paymentRef: extras.paymentRef ?? null,
    evidence:
      relation === 'respondent'
        ? []
        : (c.evidence || []).map((e) => ({
            id: e.id,
            originalName: e.originalName,
            mimeType: e.mimeType,
            size: e.size,
          })),
    timeline: (c.timeline || [])
      .filter((e) => showInternal || !e.internal)
      .map((e) => ({
        id: idOf(e._id),
        type: e.type,
        label: e.label,
        note: e.note || '',
        status: e.status || null,
        at: e.at,
        byRole: e.byRole,
        internal: Boolean(e.internal),
      })),
    assigned: Boolean(c.assignedTo),
    ...(showInternal ? { assignedTo: idOf(c.assignedTo) } : {}),
    sla: complaintSla(c),
    resolution: c.resolution?.outcome
      ? { outcome: c.resolution.outcome, note: c.resolution.note || '', at: c.resolution.at }
      : null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    resolvedAt: c.resolvedAt,
  }
}

export function daysSince(date, now = Date.now()) {
  if (!date) return null
  return Math.max(0, Math.floor((now - new Date(date).getTime()) / DAY))
}

/** `lastPaidPeriodEnd` comes from the linked worker's latest payment, when there is one. */
export function serializeMember(m, { lastPaidPeriodEnd = null } = {}) {
  const candidates = [m.lastWorkedAt, lastPaidPeriodEnd].filter(Boolean).map((d) => new Date(d).getTime())
  const lastWorkedAt = candidates.length ? new Date(Math.max(...candidates)) : null
  return {
    id: String(m._id),
    name: m.name,
    age: m.age,
    gender: m.gender,
    ward: m.ward,
    skill: m.skill,
    phone: m.phone || '',
    income: m.monthlyIncome ?? 0,
    eShram: Boolean(m.eShram),
    status: m.workStatus,
    lastWorkedAt,
    daysIdle: m.workStatus === 'employed' ? 0 : daysSince(lastWorkedAt ?? m.createdAt),
    schemes: (m.enrolments || []).map((e) => e.schemeId),
    enrolments: (m.enrolments || []).map((e) => ({ schemeId: e.schemeId, enrolledAt: e.enrolledAt })),
    workerCode: m.workerCode || '',
    linked: Boolean(m.linkedUserId),
    createdAt: m.createdAt,
  }
}

export function serializeEvent(e) {
  return {
    id: String(e._id),
    title: e.title,
    kind: e.kind,
    date: e.date,
    place: e.place,
  }
}

export function serializeActivity(a) {
  return {
    id: String(a._id),
    type: a.type,
    action: a.action,
    text: a.text,
    actorRole: a.actorRole,
    at: a.createdAt,
  }
}

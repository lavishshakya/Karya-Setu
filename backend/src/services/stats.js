// Aggregate statistics shared by the payments, complaints, admin and panchayat APIs.
// `scope` is a Mongo filter that limits which records are counted (e.g. one employer's payments).
import { COMPLAINT_STATUSES, Complaint, RECOVERY_OUTCOMES } from '../models/Complaint.js'
import { PAYMENT_STATUSES, Payment } from '../models/Payment.js'
import { HOUR, lastMonths, monthBucket, monthsAgoStart } from '../utils/query.js'

export async function paymentSummary(scope = {}, { months: monthCount = 6 } = {}) {
  const now = new Date()
  const months = lastMonths(monthCount, now)
  const since = monthsAgoStart(monthCount - 1, now)

  const [byStatusRows, monthlyRows, onTimeRows, recent, counterpartyRows, overdueRows] = await Promise.all([
    Payment.aggregate([
      { $match: scope },
      { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$net' } } },
    ]),
    Payment.aggregate([
      { $match: { ...scope, status: 'paid', paidAt: { $gte: since } } },
      {
        $group: {
          _id: monthBucket('$paidAt'),
          amount: { $sum: '$net' },
          days: { $sum: '$days' },
          workers: { $addToSet: '$workerId' },
          employers: { $addToSet: '$employerId' },
        },
      },
    ]),
    Payment.aggregate([
      { $match: { ...scope, status: 'paid', paidAt: { $ne: null } } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          onTime: { $sum: { $cond: [{ $lte: ['$paidAt', '$dueDate'] }, 1, 0] } },
        },
      },
    ]),
    Payment.find({ ...scope, status: { $ne: 'cancelled' } })
      .sort({ periodEnd: -1 })
      .limit(10)
      .select('rate'),
    Payment.aggregate([
      { $match: { ...scope, status: { $ne: 'cancelled' }, periodEnd: { $gte: since } } },
      { $group: { _id: null, workers: { $addToSet: '$workerId' }, employers: { $addToSet: '$employerId' } } },
    ]),
    Payment.aggregate([
      { $match: { ...scope, status: { $in: ['pending', 'processing', 'failed'] }, dueDate: { $lt: now } } },
      { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$net' } } },
    ]),
  ])

  const byStatus = Object.fromEntries(PAYMENT_STATUSES.map((s) => [s, { count: 0, amount: 0 }]))
  for (const row of byStatusRows) byStatus[row._id] = { count: row.count, amount: row.amount }

  const monthlyByKey = new Map(monthlyRows.map((r) => [r._id, r]))
  const monthly = months.map(({ key, month }) => {
    const row = monthlyByKey.get(key)
    return {
      key,
      month,
      amount: row?.amount ?? 0,
      days: row?.days ?? 0,
      workers: row?.workers?.length ?? 0,
      employers: row?.employers?.length ?? 0,
    }
  })

  const onTime = onTimeRows[0]
  return {
    byStatus,
    monthly,
    paidInPeriod: monthly.reduce((s, m) => s + m.amount, 0),
    outstanding: {
      count: byStatus.pending.count + byStatus.processing.count + byStatus.failed.count,
      amount: byStatus.pending.amount + byStatus.processing.amount + byStatus.failed.amount,
    },
    overdue: { count: overdueRows[0]?.count ?? 0, amount: overdueRows[0]?.amount ?? 0 },
    onTimeRate: onTime?.total ? Math.round((onTime.onTime / onTime.total) * 100) : null,
    avgRate: recent.length ? Math.round(recent.reduce((s, p) => s + p.rate, 0) / recent.length) : 0,
    workers: counterpartyRows[0]?.workers?.length ?? 0,
    employers: counterpartyRows[0]?.employers?.length ?? 0,
  }
}

export async function complaintStats(scope = {}) {
  const now = new Date()
  const months = lastMonths(6, now)
  const [statusRows, categoryRows, breached, resolvedRows, monthlyRows] = await Promise.all([
    Complaint.aggregate([{ $match: scope }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    Complaint.aggregate([
      { $match: scope },
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Complaint.countDocuments({ ...scope, status: { $in: ['open', 'in-review'] }, slaDueAt: { $lt: now } }),
    Complaint.aggregate([
      { $match: { ...scope, status: 'resolved', resolvedAt: { $ne: null } } },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          hours: { $avg: { $divide: [{ $subtract: ['$resolvedAt', '$createdAt'] }, HOUR] } },
          recovered: {
            $sum: {
              $cond: [{ $in: ['$resolution.outcome', [...RECOVERY_OUTCOMES]] }, { $ifNull: ['$amount', 0] }, 0],
            },
          },
        },
      },
    ]),
    Complaint.aggregate([
      { $match: { ...scope, createdAt: { $gte: monthsAgoStart(5, now) } } },
      { $group: { _id: monthBucket('$createdAt'), filed: { $sum: 1 } } },
    ]),
  ])

  const byStatus = Object.fromEntries(COMPLAINT_STATUSES.map((s) => [s, 0]))
  for (const row of statusRows) byStatus[row._id] = row.count
  const monthlyByKey = new Map(monthlyRows.map((r) => [r._id, r.filed]))
  const resolved = resolvedRows[0]

  return {
    total: Object.values(byStatus).reduce((s, n) => s + n, 0),
    byStatus,
    active: byStatus.open + byStatus['in-review'] + byStatus.escalated,
    slaBreached: breached,
    byCategory: categoryRows.map((r) => ({ category: r._id, count: r.count })),
    avgResolutionHours: resolved?.hours ? Math.round(resolved.hours * 10) / 10 : null,
    wagesRecovered: resolved?.recovered ?? 0,
    monthly: months.map(({ key, month }) => ({ key, month, filed: monthlyByKey.get(key) ?? 0 })),
  }
}

import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { logActivity } from '../models/ActivityLog.js'
import { Complaint } from '../models/Complaint.js'
import { nextSequence } from '../models/Counter.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import {
  DEFAULT_DUE_DAYS,
  EMPLOYER_TRANSITIONS,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  Payment,
} from '../models/Payment.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { serializePayment } from '../services/domainSerializers.js'
import { paymentSummary } from '../services/stats.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { DAY, assertObjectId, paginated, parsePagination, searchRegex } from '../utils/query.js'

const halfDays = (v) => Number.isInteger(v * 2)

const paymentBaseFields = {
  periodStart: z.coerce.date(),
  periodEnd: z.coerce.date(),
  days: z.coerce.number().min(0.5).max(31).refine(halfDays, 'Days must be in half-day steps.'),
  rate: z.coerce.number().int('Daily rate must be a whole number of rupees.').min(1).max(100000),
  deductions: z.coerce.number().int().min(0).max(10000000),
  method: z.enum(PAYMENT_METHODS),
  jobTitle: z.string().trim().max(140),
  note: z.string().trim().max(300),
  dueDate: z.coerce.date().optional(),
}

const createSchema = z
  .object({
    ...paymentBaseFields,
    deductions: paymentBaseFields.deductions.default(0),
    method: paymentBaseFields.method.default('UPI'),
    jobTitle: paymentBaseFields.jobTitle.default(''),
    note: paymentBaseFields.note.default(''),
    workerCode: z.string().trim().min(4, 'Enter the worker’s Karya Setu ID.').max(64),
  })
  .strict()

const editSchema = z.object(paymentBaseFields).partial().strict()

const statusSchema = z
  .object({
    status: z.enum(PAYMENT_STATUSES),
    method: z.enum(PAYMENT_METHODS).optional(),
    reference: z.string().trim().max(64).optional(),
    note: z.string().trim().max(300).optional().default(''),
  })
  .strict()

const bulkSchema = z
  .object({
    ids: z.array(z.string()).min(1).max(200),
    status: z.enum(['processing', 'paid']),
    method: z.enum(PAYMENT_METHODS).optional(),
    reference: z.string().trim().max(64).optional(),
    note: z.string().trim().max(300).optional().default(''),
  })
  .strict()

const toObjectId = (id) => new mongoose.Types.ObjectId(String(id))

/** Which payments the caller may see. */
function scopeFor(req) {
  if (req.user.role === 'worker') return { workerId: toObjectId(req.user.id) }
  if (req.user.role === 'employer') return { employerId: toObjectId(req.user.id) }
  if (req.user.role === 'admin') {
    const scope = {}
    if (req.query.employerId && mongoose.isValidObjectId(req.query.employerId)) {
      scope.employerId = toObjectId(req.query.employerId)
    }
    if (req.query.workerId && mongoose.isValidObjectId(req.query.workerId)) {
      scope.workerId = toObjectId(req.query.workerId)
    }
    return scope
  }
  throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access payments.')
}

function validatePeriod({ periodStart, periodEnd, days, rate, deductions = 0 }) {
  if (periodEnd < periodStart) {
    throw new AppError(422, 'INVALID_PERIOD', 'Period end must be on or after period start.', {
      periodEnd: 'Period end must be on or after period start.',
    })
  }
  const spanDays = Math.round((periodEnd - periodStart) / DAY) + 1
  if (spanDays > 31) {
    throw new AppError(422, 'INVALID_PERIOD', 'A wage period can be at most 31 days long.', {
      periodEnd: 'A wage period can be at most 31 days long.',
    })
  }
  if (periodStart.getTime() > Date.now() + DAY) {
    throw new AppError(422, 'INVALID_PERIOD', 'Wage periods cannot start in the future.', {
      periodStart: 'Wage periods cannot start in the future.',
    })
  }
  if (days > spanDays) {
    throw new AppError(422, 'INVALID_DAYS', `Days worked cannot exceed the ${spanDays}-day period.`, {
      days: `Days worked cannot exceed the ${spanDays}-day period.`,
    })
  }
  if (deductions > Math.round(days * rate)) {
    throw new AppError(422, 'INVALID_DEDUCTIONS', 'Deductions cannot be more than gross wages.', {
      deductions: 'Deductions cannot be more than gross wages.',
    })
  }
}

/** A non-cancelled record for the same employer and worker whose period overlaps this one. */
function findOverlap({ employerId, workerId, periodStart, periodEnd, excludeId = null }) {
  return Payment.findOne({
    employerId,
    workerId,
    status: { $ne: 'cancelled' },
    periodStart: { $lte: periodEnd },
    periodEnd: { $gte: periodStart },
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('ref')
}

async function loadPaymentFor(req) {
  const id = assertObjectId(req.params.id, 'PAYMENT_NOT_FOUND', 'Payment not found.')
  const payment = await Payment.findOne({ _id: id, ...scopeFor(req) })
  if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.')
  return payment
}

/** Mutates `payment` to the new status and records the change in its history. */
function applyStatus(payment, { status, method, reference, note = '' }, actor) {
  const previous = payment.status
  payment.status = status
  if (status === 'paid') {
    payment.paidAt = new Date()
    if (method) payment.method = method
    if (reference !== undefined) payment.reference = reference
  } else if (previous === 'paid') {
    payment.paidAt = null
  }
  payment.statusHistory.push({ status, byId: actor.id, byRole: actor.role, note })
  return previous
}

async function noteOnLinkedComplaint(payment, label, actor) {
  if (!payment.complaintId) return
  await Complaint.updateOne(
    { _id: payment.complaintId },
    { $push: { timeline: { type: 'system', label, byId: actor.id, byRole: actor.role } } },
  )
}

function assertEmployerTransition(from, to) {
  if (!EMPLOYER_TRANSITIONS[from]?.includes(to)) {
    throw new AppError(409, 'INVALID_TRANSITION', `A ${from} payment cannot be marked ${to}.`)
  }
}

export function createPaymentRouter(_config, { authenticate, requireRole, requireActiveAccount }) {
  const router = Router()
  router.use(authenticate, requireRole('worker', 'employer', 'admin'))

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const filter = { ...scopeFor(req) }
      const statuses = String(req.query.status || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => PAYMENT_STATUSES.includes(s))
      if (statuses.length) filter.status = { $in: statuses }
      if (req.query.overdue === 'true') {
        filter.status = { $in: ['pending', 'processing', 'failed'] }
        filter.dueDate = { $lt: new Date() }
      }
      const from = req.query.from ? new Date(req.query.from) : null
      const to = req.query.to ? new Date(req.query.to) : null
      if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
        filter.periodEnd = {
          ...(from && !Number.isNaN(from.getTime()) ? { $gte: from } : {}),
          ...(to && !Number.isNaN(to.getTime()) ? { $lte: to } : {}),
        }
      }
      const rx = searchRegex(req.query.q)
      if (rx) {
        filter.$or = [{ ref: rx }, { workerName: rx }, { employerName: rx }, { workerCode: rx }, { jobTitle: rx }]
      }

      const pg = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 })
      const [items, total] = await Promise.all([
        Payment.find(filter).sort({ periodEnd: -1, createdAt: -1 }).skip(pg.skip).limit(pg.limit),
        Payment.countDocuments(filter),
      ])
      const { items: payments, ...meta } = paginated(items.map(serializePayment), total, pg)
      res.status(200).json({ payments, ...meta })
    }),
  )

  router.get(
    '/summary',
    asyncHandler(async (req, res) => {
      res.status(200).json({ summary: await paymentSummary(scopeFor(req)) })
    }),
  )

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const payment = await loadPaymentFor(req)
      res.status(200).json({ payment: serializePayment(payment) })
    }),
  )

  router.post(
    '/',
    requireRole('employer'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const data = createSchema.parse(req.body)
      validatePeriod(data)

      const workerProfile = await WorkerProfile.findOne({ workerId: data.workerCode.toUpperCase() })
      const worker = workerProfile ? await User.findById(workerProfile.userId) : null
      if (!worker || worker.role !== 'worker' || worker.status === 'suspended') {
        throw new AppError(404, 'WORKER_NOT_FOUND', 'No active worker has this Karya Setu ID.', {
          workerCode: 'No active worker has this Karya Setu ID.',
        })
      }

      const overlap = await findOverlap({
        employerId: req.user.id,
        workerId: worker._id,
        periodStart: data.periodStart,
        periodEnd: data.periodEnd,
      })
      if (overlap) {
        throw new AppError(409, 'OVERLAPPING_PAYMENT', `This period overlaps ${overlap.ref} for the same worker.`, {
          periodStart: `Overlaps ${overlap.ref}`,
        })
      }

      const [employer, employerProfile] = await Promise.all([
        User.findById(req.user.id),
        EmployerProfile.findOne({ userId: req.user.id }),
      ])
      const seq = await nextSequence('payment', 10000)

      const payment = await Payment.create({
        ...data,
        ref: `PAY-${seq}`,
        employerId: req.user.id,
        workerId: worker._id,
        employerName: employerProfile?.company || employer?.name || 'Employer',
        workerName: worker.name,
        workerCode: workerProfile.workerId,
        district: workerProfile.district || worker.district || '',
        dueDate: data.dueDate ?? new Date(data.periodEnd.getTime() + DEFAULT_DUE_DAYS * DAY),
        statusHistory: [{ status: 'pending', byId: req.user.id, byRole: 'employer', note: 'Wage record created' }],
      })

      res.status(201).json({ payment: serializePayment(payment) })
    }),
  )

  router.patch(
    '/:id',
    requireRole('employer'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const patch = editSchema.parse(req.body)
      const payment = await loadPaymentFor(req)
      if (payment.status !== 'pending') {
        throw new AppError(409, 'PAYMENT_LOCKED', 'Only pending payments can be edited.')
      }
      Object.assign(payment, patch)
      validatePeriod(payment)
      if (patch.periodStart || patch.periodEnd) {
        const overlap = await findOverlap({
          employerId: payment.employerId,
          workerId: payment.workerId,
          periodStart: payment.periodStart,
          periodEnd: payment.periodEnd,
          excludeId: payment._id,
        })
        if (overlap) {
          throw new AppError(409, 'OVERLAPPING_PAYMENT', `This period overlaps ${overlap.ref} for the same worker.`)
        }
      }
      if (patch.periodEnd && !patch.dueDate) {
        payment.dueDate = new Date(payment.periodEnd.getTime() + DEFAULT_DUE_DAYS * DAY)
      }
      payment.statusHistory.push({ status: 'pending', byId: req.user.id, byRole: 'employer', note: 'Details edited' })
      await payment.save()
      res.status(200).json({ payment: serializePayment(payment) })
    }),
  )

  router.patch(
    '/:id/status',
    asyncHandler(async (req, res) => {
      if (req.user.role === 'worker') {
        throw new AppError(403, 'FORBIDDEN', 'Workers raise payment problems by filing a complaint.')
      }
      const data = statusSchema.parse(req.body)
      const payment = await loadPaymentFor(req)
      if (payment.status === data.status) {
        throw new AppError(409, 'NO_CHANGE', `Payment is already ${data.status}.`)
      }

      if (req.user.role === 'employer') {
        if (req.user.status !== 'active') throw new AppError(403, 'ACCOUNT_INACTIVE', 'Your account is not active.')
        assertEmployerTransition(payment.status, data.status)
      } else if (data.note.length < 5) {
        throw new AppError(422, 'NOTE_REQUIRED', 'Add a short note explaining the admin override.', {
          note: 'Add a short note explaining the admin override.',
        })
      }

      const previous = applyStatus(payment, data, req.user)
      await payment.save()

      if (previous === 'disputed' && data.status === 'paid') {
        await noteOnLinkedComplaint(payment, `Payment ${payment.ref} marked as paid`, req.user)
      }
      if (req.user.role === 'admin') {
        await logActivity({
          type: 'payment',
          action: 'payment.override',
          text: `Admin changed ${payment.ref} from ${previous} to ${data.status}`,
          actor: req.user,
          targetType: 'Payment',
          targetId: payment._id,
        })
      }
      res.status(200).json({ payment: serializePayment(payment) })
    }),
  )

  router.post(
    '/bulk-status',
    requireRole('employer'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const data = bulkSchema.parse(req.body)
      const ids = [...new Set(data.ids)].filter((id) => mongoose.isValidObjectId(id))
      const payments = await Payment.find({ _id: { $in: ids }, employerId: req.user.id })
      const found = new Set(payments.map((p) => String(p._id)))

      const updated = []
      const skipped = data.ids.filter((id) => !found.has(id)).map((id) => ({ id, reason: 'Not found' }))
      for (const payment of payments) {
        if (!EMPLOYER_TRANSITIONS[payment.status]?.includes(data.status)) {
          skipped.push({ id: String(payment._id), reason: `A ${payment.status} payment cannot be marked ${data.status}.` })
          continue
        }
        const previous = applyStatus(payment, data, req.user)
        await payment.save()
        if (previous === 'disputed' && data.status === 'paid') {
          await noteOnLinkedComplaint(payment, `Payment ${payment.ref} marked as paid`, req.user)
        }
        updated.push(serializePayment(payment))
      }

      res.status(200).json({
        updated,
        skipped,
        total: updated.reduce((s, p) => s + p.net, 0),
      })
    }),
  )

  return router
}

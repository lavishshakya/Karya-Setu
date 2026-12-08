import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import mongoose from 'mongoose'
import multer from 'multer'
import { z } from 'zod'
import { logActivity } from '../models/ActivityLog.js'
import {
  COMPLAINT_CATEGORIES,
  COMPLAINT_OUTCOMES,
  COMPLAINT_PRIORITIES,
  COMPLAINT_STATUSES,
  Complaint,
  SLA_HOURS,
  defaultPriority,
} from '../models/Complaint.js'
import { nextSequence } from '../models/Counter.js'
import { Payment } from '../models/Payment.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { serializeComplaint } from '../services/domainSerializers.js'
import { linkedWorkerIds } from '../services/jurisdiction.js'
import { complaintStats } from '../services/stats.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { validateUploadedFile } from '../utils/magicBytes.js'
import { HOUR, assertObjectId, paginated, parsePagination, searchRegex } from '../utils/query.js'

const WORKER_CODE_RX = /^KS-[A-Z]{2}-\d{4}-[A-Z0-9]{6}$/i
const MAX_EVIDENCE_FILES = 3

// Multipart fields arrive as strings, so accept "true"/"false" and empty numbers.
const boolish = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean())
const optionalAmount = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.coerce.number().int('Amount must be in whole rupees.').min(0).max(10000000).optional(),
)
const optionalId = z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().max(40).optional())

const createSchema = z
  .object({
    category: z.enum(COMPLAINT_CATEGORIES),
    against: z.preprocess(
      (v) => (typeof v === 'string' && !v.trim() ? undefined : v),
      z.string().trim().min(2, 'Tell us who the complaint is against.').max(160).optional(),
    ),
    amount: optionalAmount,
    title: z.string().trim().max(120).optional(),
    description: z.string().trim().min(15, 'Describe what happened in at least 15 characters.').max(3000),
    anonymous: boolish.optional().default(false),
    paymentId: optionalId,
  })
  .strict()

const commentSchema = z
  .object({
    message: z.string().trim().min(2, 'Write a message.').max(1000),
    internal: z.boolean().optional().default(false),
  })
  .strict()

const adminUpdateSchema = z
  .object({
    status: z.enum(COMPLAINT_STATUSES).optional(),
    priority: z.enum(COMPLAINT_PRIORITIES).optional(),
    assignToMe: z.boolean().optional(),
    outcome: z.enum(COMPLAINT_OUTCOMES).optional(),
    note: z.string().trim().max(1000).optional().default(''),
  })
  .strict()
  .refine((d) => d.status || d.priority || d.assignToMe !== undefined, {
    message: 'Nothing to update.',
  })

const STATUS_LABELS = {
  open: 'Case reopened',
  'in-review': 'Under review by a labour facilitator',
  escalated: 'Escalated to the labour department',
}

const titleFrom = (description) => description.trim().split(/[.!?\n]/)[0].slice(0, 70).trim() || 'Complaint'

/** How the caller relates to a complaint, or null if they may not see it. */
async function relationFor(complaint, user, linkedIds = null) {
  if (user.role === 'admin') return 'admin'
  if (String(complaint.complainantId) === user.id) return 'complainant'
  if (complaint.againstUserId && String(complaint.againstUserId) === user.id) return 'respondent'
  if (user.role === 'panchayat') {
    const ids = linkedIds ?? (await linkedWorkerIds(user))
    if (ids.some((id) => String(id) === String(complaint.complainantId))) return 'panchayat'
  }
  return null
}

async function paymentRefs(complaints) {
  const ids = complaints.map((c) => c.paymentId).filter(Boolean)
  if (!ids.length) return new Map()
  const payments = await Payment.find({ _id: { $in: ids } }).select('ref')
  return new Map(payments.map((p) => [String(p._id), p.ref]))
}

/** Undo the `disputed` status a complaint put on a payment, returning it to what it was before. */
function statusBeforeDispute(payment) {
  const history = payment.statusHistory || []
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].status === 'disputed') {
      const prior = history.slice(0, i).reverse().find((e) => e.status !== 'disputed')
      return prior?.status ?? 'pending'
    }
  }
  return 'pending'
}

export function createComplaintRouter(config, { authenticate, requireRole }) {
  const router = Router()
  router.use(authenticate)

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: MAX_EVIDENCE_FILES },
  })

  const createLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: config.isTest ? 500 : 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', message: 'Too many complaints filed. Please try again later.' },
  })

  // ---- Registration -------------------------------------------------------------------------

  router.post(
    '/',
    requireRole('worker', 'employer'),
    createLimiter,
    upload.array('evidence', MAX_EVIDENCE_FILES),
    asyncHandler(async (req, res) => {
      const data = createSchema.parse(req.body ?? {})
      const files = req.files || []

      let against = data.against
      let againstUserId = null
      let amount = data.amount ?? null
      let payment = null

      if (data.paymentId) {
        const paymentId = assertObjectId(data.paymentId, 'PAYMENT_NOT_FOUND', 'Payment not found.')
        payment = await Payment.findById(paymentId)
        const isParty =
          payment && [String(payment.workerId), String(payment.employerId)].includes(req.user.id)
        if (!isParty) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.')
        if (payment.status === 'cancelled') {
          throw new AppError(409, 'PAYMENT_CANCELLED', 'This payment was cancelled; file a general complaint instead.')
        }
        if (payment.complaintId) {
          const existing = await Complaint.findById(payment.complaintId).select('status ref')
          if (existing && existing.status !== 'resolved') {
            throw new AppError(409, 'ALREADY_DISPUTED', `Complaint ${existing.ref} is already open for this payment.`)
          }
        }
        const complainantIsWorker = String(payment.workerId) === req.user.id
        againstUserId = complainantIsWorker ? payment.employerId : payment.workerId
        against =
          against ||
          (complainantIsWorker ? payment.employerName : `${payment.workerName} (${payment.workerCode})`)
        amount = amount ?? payment.net
      } else if (against && WORKER_CODE_RX.test(against)) {
        const profile = await WorkerProfile.findOne({ workerId: against.toUpperCase() })
        if (profile && String(profile.userId) !== req.user.id) {
          againstUserId = profile.userId
          const worker = await User.findById(profile.userId).select('name')
          if (worker) against = `${worker.name} (${profile.workerId})`
        }
      }

      if (!against) {
        throw new AppError(422, 'AGAINST_REQUIRED', 'Tell us who the complaint is against.', {
          against: 'Tell us who the complaint is against.',
        })
      }

      const checkedFiles = files.map((file) => {
        const checked = validateUploadedFile(file)
        if (!checked.ok) throw new AppError(422, 'INVALID_FILE', `${file.originalname}: ${checked.message}`)
        return { file, ...checked }
      })

      const complainant = await User.findById(req.user.id)
      const written = []
      try {
        await fs.mkdir(config.complaintUploadDir, { recursive: true })
        const evidence = []
        for (const { file, ext, mimeType } of checkedFiles) {
          const storageKey = `${crypto.randomUUID()}.${ext}`
          const target = path.join(config.complaintUploadDir, storageKey)
          await fs.writeFile(target, file.buffer, { flag: 'wx' })
          written.push(target)
          evidence.push({
            id: crypto.randomUUID(),
            originalName: path.basename(file.originalname || `evidence.${ext}`).slice(0, 200),
            mimeType,
            size: file.size,
            storageKey,
            sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
          })
        }

        const seq = await nextSequence('complaint', 1000)
        const now = new Date()
        const complaint = await Complaint.create({
          ref: `KS-C-${seq}`,
          complainantId: req.user.id,
          complainantRole: req.user.role,
          complainantName: complainant?.name || 'User',
          district: complainant?.district || '',
          category: data.category,
          title: data.title || titleFrom(data.description),
          description: data.description,
          against,
          againstUserId,
          paymentId: payment?._id ?? null,
          amount,
          priority: defaultPriority(data.category, amount),
          anonymous: data.anonymous,
          evidence,
          slaDueAt: new Date(now.getTime() + SLA_HOURS * HOUR),
          timeline: [
            { type: 'created', label: 'Complaint submitted', status: 'open', byId: req.user.id, byRole: req.user.role },
          ],
        })

        if (payment) {
          payment.status = 'disputed'
          payment.complaintId = complaint._id
          payment.statusHistory.push({
            status: 'disputed',
            byId: req.user.id,
            byRole: req.user.role,
            note: `Complaint ${complaint.ref} filed`,
          })
          await payment.save()
        }

        await logActivity({
          type: 'dispute',
          action: 'complaint.created',
          text: `${complaint.ref} filed: ${complaint.category}`,
          actor: req.user,
          targetType: 'Complaint',
          targetId: complaint._id,
        })

        res.status(201).json({
          complaint: serializeComplaint(complaint, 'complainant', { paymentRef: payment?.ref ?? null }),
        })
      } catch (err) {
        await Promise.all(written.map((p) => fs.unlink(p).catch(() => {})))
        throw err
      }
    }),
  )

  // ---- Listing & stats ----------------------------------------------------------------------

  async function baseScope(req) {
    const me = new mongoose.Types.ObjectId(req.user.id)
    if (req.user.role === 'admin') return { filter: {}, linkedIds: null }
    if (req.user.role === 'panchayat') {
      const linkedIds = await linkedWorkerIds(req.user)
      return { filter: { complainantId: { $in: linkedIds } }, linkedIds }
    }
    const scope = req.query.scope === 'against' ? 'against' : req.query.scope === 'all' ? 'all' : 'mine'
    if (scope === 'against') return { filter: { againstUserId: me }, linkedIds: null }
    if (scope === 'all') return { filter: { $or: [{ complainantId: me }, { againstUserId: me }] }, linkedIds: null }
    return { filter: { complainantId: me }, linkedIds: null }
  }

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const { filter: scope, linkedIds } = await baseScope(req)
      const filter = { ...scope }

      if (COMPLAINT_STATUSES.includes(req.query.status)) filter.status = req.query.status
      if (req.query.status === 'active') filter.status = { $ne: 'resolved' }
      if (COMPLAINT_CATEGORIES.includes(req.query.category)) filter.category = req.query.category
      if (COMPLAINT_PRIORITIES.includes(req.query.priority)) filter.priority = req.query.priority
      if (req.user.role === 'admin' && typeof req.query.district === 'string' && req.query.district.trim()) {
        filter.district = req.query.district.trim()
      }
      if (req.query.sla === 'breached') {
        filter.status = { $in: ['open', 'in-review'] }
        filter.slaDueAt = { $lt: new Date() }
      }
      const rx = searchRegex(req.query.q)
      if (rx) {
        const or = [{ ref: rx }, { title: rx }, { against: rx }, { complainantName: rx }]
        filter.$and = [...(filter.$and || []), { $or: or }]
      }

      const pg = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 })
      const [items, total, statusRows] = await Promise.all([
        Complaint.find(filter).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.limit),
        Complaint.countDocuments(filter),
        Complaint.aggregate([{ $match: scope }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      ])

      const refs = await paymentRefs(items)
      const complaints = []
      for (const c of items) {
        const relation = await relationFor(c, req.user, linkedIds)
        if (!relation) continue
        complaints.push(serializeComplaint(c, relation, { paymentRef: refs.get(String(c.paymentId)) ?? null }))
      }

      const counts = Object.fromEntries(COMPLAINT_STATUSES.map((s) => [s, 0]))
      for (const row of statusRows) counts[row._id] = row.count
      const { items: _items, ...meta } = paginated(complaints, total, pg)
      res.status(200).json({ complaints, counts, ...meta })
    }),
  )

  router.get(
    '/stats',
    requireRole('admin', 'panchayat'),
    asyncHandler(async (req, res) => {
      const { filter: scope } = await baseScope(req)
      res.status(200).json({ stats: await complaintStats(scope) })
    }),
  )

  // ---- Single complaint ---------------------------------------------------------------------

  async function loadVisible(req) {
    const id = assertObjectId(req.params.id, 'COMPLAINT_NOT_FOUND', 'Complaint not found.')
    const complaint = await Complaint.findById(id)
    if (!complaint) throw new AppError(404, 'COMPLAINT_NOT_FOUND', 'Complaint not found.')
    const relation = await relationFor(complaint, req.user)
    // Respond 404 rather than 403 so complaint ids can't be probed.
    if (!relation) throw new AppError(404, 'COMPLAINT_NOT_FOUND', 'Complaint not found.')
    return { complaint, relation }
  }

  async function respond(res, complaint, relation, status = 200) {
    const refs = await paymentRefs([complaint])
    res
      .status(status)
      .json({ complaint: serializeComplaint(complaint, relation, { paymentRef: refs.get(String(complaint.paymentId)) ?? null }) })
  }

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const { complaint, relation } = await loadVisible(req)
      await respond(res, complaint, relation)
    }),
  )

  router.post(
    '/:id/comments',
    asyncHandler(async (req, res) => {
      const data = commentSchema.parse(req.body)
      const { complaint, relation } = await loadVisible(req)
      if (data.internal && relation !== 'admin') {
        throw new AppError(403, 'FORBIDDEN', 'Only admins can add internal notes.')
      }
      if (complaint.status === 'resolved' && relation !== 'admin') {
        throw new AppError(409, 'COMPLAINT_CLOSED', 'This complaint is resolved. File a new one if the problem continues.')
      }

      const entry = {
        complainant: { type: 'comment', label: 'Update from the complainant' },
        respondent: { type: 'response', label: 'Response from the other party' },
        panchayat: { type: 'comment', label: 'Note from the gram panchayat' },
        admin: data.internal
          ? { type: 'comment', label: 'Internal case note' }
          : { type: 'comment', label: 'Message from the labour facilitator' },
      }[relation]

      complaint.timeline.push({
        ...entry,
        note: data.message,
        byId: req.user.id,
        byRole: req.user.role,
        internal: data.internal,
      })
      await complaint.save()
      await respond(res, complaint, relation, 201)
    }),
  )

  router.patch(
    '/:id',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const data = adminUpdateSchema.parse(req.body)
      const { complaint } = await loadVisible(req)
      const previous = complaint.status

      if (data.priority && data.priority !== complaint.priority) {
        complaint.timeline.push({
          type: 'system',
          label: `Priority set to ${data.priority}`,
          byId: req.user.id,
          byRole: 'admin',
          internal: true,
        })
        complaint.priority = data.priority
      }

      if (data.assignToMe !== undefined) {
        complaint.assignedTo = data.assignToMe ? req.user.id : null
      }

      if (data.status && data.status !== previous) {
        if (data.status === 'resolved') {
          if (!data.outcome) {
            throw new AppError(422, 'OUTCOME_REQUIRED', 'Choose an outcome to resolve the complaint.', {
              outcome: 'Choose an outcome to resolve the complaint.',
            })
          }
          complaint.resolution = { outcome: data.outcome, note: data.note, at: new Date(), byId: req.user.id }
          complaint.resolvedAt = new Date()
          complaint.timeline.push({
            type: 'status',
            status: 'resolved',
            label: `Resolved: ${data.outcome}`,
            note: data.note,
            byId: req.user.id,
            byRole: 'admin',
          })
        } else {
          if (previous === 'resolved') {
            complaint.resolution = { outcome: null, note: '', at: null, byId: null }
            complaint.resolvedAt = null
          }
          complaint.timeline.push({
            type: 'status',
            status: data.status,
            label: STATUS_LABELS[data.status],
            note: data.note,
            byId: req.user.id,
            byRole: 'admin',
          })
        }
        if (!complaint.assignedTo) complaint.assignedTo = req.user.id
        complaint.status = data.status
      } else if (data.note) {
        complaint.timeline.push({
          type: 'comment',
          label: 'Message from the labour facilitator',
          note: data.note,
          byId: req.user.id,
          byRole: 'admin',
        })
      }

      await complaint.save()

      // Settle the linked payment when the outcome decides it.
      if (data.status === 'resolved' && complaint.paymentId) {
        const payment = await Payment.findById(complaint.paymentId)
        if (payment && payment.status === 'disputed') {
          const next =
            data.outcome === 'Paid in full'
              ? 'paid'
              : data.outcome === 'Complaint not upheld'
                ? statusBeforeDispute(payment)
                : null
          if (next) {
            payment.status = next
            if (next === 'paid' && !payment.paidAt) payment.paidAt = new Date()
            payment.statusHistory.push({
              status: next,
              byId: req.user.id,
              byRole: 'admin',
              note: `${complaint.ref} resolved: ${data.outcome}`,
            })
            await payment.save()
          }
        }
      }

      if (data.status && data.status !== previous) {
        await logActivity({
          type: 'dispute',
          action: `complaint.${data.status}`,
          text:
            data.status === 'resolved'
              ? `${complaint.ref} resolved: ${data.outcome}`
              : `${complaint.ref} moved to ${data.status}`,
          actor: req.user,
          targetType: 'Complaint',
          targetId: complaint._id,
        })
      }

      await respond(res, complaint, 'admin')
    }),
  )

  router.get(
    '/:id/evidence/:fileId',
    asyncHandler(async (req, res) => {
      const { complaint, relation } = await loadVisible(req)
      if (relation === 'respondent') throw new AppError(404, 'EVIDENCE_NOT_FOUND', 'Evidence not found.')
      const item = complaint.evidence.find((e) => e.id === req.params.fileId)
      if (!item) throw new AppError(404, 'EVIDENCE_NOT_FOUND', 'Evidence not found.')

      const root = path.resolve(config.complaintUploadDir)
      const filePath = path.resolve(root, path.basename(item.storageKey))
      if (!filePath.startsWith(root + path.sep)) throw new AppError(400, 'INVALID_PATH', 'Invalid storage reference.')

      let data
      try {
        data = await fs.readFile(filePath)
      } catch {
        throw new AppError(404, 'EVIDENCE_FILE_MISSING', 'Evidence file is unavailable.')
      }
      res.setHeader('Content-Type', item.mimeType)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Content-Disposition', `inline; filename="${item.originalName.replace(/["\\]/g, '_')}"`)
      res.status(200).send(data)
    }),
  )

  return router
}

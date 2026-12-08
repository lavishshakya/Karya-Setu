import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { ActivityLog, logActivity } from '../models/ActivityLog.js'
import { Complaint } from '../models/Complaint.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { Payment } from '../models/Payment.js'
import { User, USER_ROLES, USER_STATUSES } from '../models/User.js'
import { DOCUMENT_STATUSES, VerificationDocument } from '../models/VerificationDocument.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { serializeActivity, serializeComplaint } from '../services/domainSerializers.js'
import { serializeDocument, serializeEmployerProfile, serializeWorkerProfile } from '../services/serializers.js'
import { complaintStats, paymentSummary } from '../services/stats.js'
import { revokeAllUserSessions } from '../services/tokenService.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { formatDisplayPhone } from '../utils/normalize.js'
import {
  HOUR,
  assertObjectId,
  lastMonths,
  monthBucket,
  monthsAgoStart,
  paginated,
  parsePagination,
  searchRegex,
} from '../utils/query.js'

const statusSchema = z
  .object({
    status: z.enum(USER_STATUSES),
    reason: z.string().trim().max(300).optional().default(''),
  })
  .strict()

const verificationSchema = z
  .object({
    verified: z.boolean(),
    reason: z.string().trim().max(300).optional().default(''),
  })
  .strict()

const bulkSchema = z
  .object({
    ids: z.array(z.string()).min(1).max(100),
    action: z.enum(['verify', 'suspend', 'reinstate']),
    reason: z.string().trim().max(300).optional().default(''),
  })
  .strict()

const reviewSchema = z
  .object({
    status: z.enum(['approved', 'rejected']),
    reason: z.string().trim().max(400).optional().default(''),
  })
  .strict()

// Which profile flag each approved document turns on.
const WORKER_DOC_FLAGS = {
  aadhaar_kyc: 'aadhaar',
  skill_certificate: 'skills',
  bank_proof: 'bank',
  police_verification: 'police',
}
const EMPLOYER_DOC_FLAGS = {
  gstin: 'gstin',
  udyam: 'udyam',
  address_proof: 'address',
  labour_licence: 'licence',
}
export const DOC_LABELS = {
  aadhaar_kyc: 'Aadhaar e-KYC',
  skill_certificate: 'Skill certificate',
  bank_proof: 'Bank proof',
  police_verification: 'Police verification',
  gstin: 'GSTIN certificate',
  udyam: 'Udyam certificate',
  address_proof: 'Address proof',
  labour_licence: 'Contractor labour licence',
}

const toId = (id) => new mongoose.Types.ObjectId(String(id))
const countMap = (rows) => new Map(rows.map((r) => [String(r._id), r.count]))

async function profilesFor(users) {
  const workerIds = users.filter((u) => u.role === 'worker').map((u) => u._id)
  const employerIds = users.filter((u) => u.role === 'employer').map((u) => u._id)
  const [workers, employers] = await Promise.all([
    workerIds.length ? WorkerProfile.find({ userId: { $in: workerIds } }) : [],
    employerIds.length ? EmployerProfile.find({ userId: { $in: employerIds } }) : [],
  ])
  return new Map([...workers, ...employers].map((p) => [String(p.userId), p]))
}

/** Counts that feed the explainable risk score, for a batch of users. */
async function riskContext(ids) {
  const objectIds = ids.map(toId)
  const group = { $group: { _id: '$_k', count: { $sum: 1 } } }
  const [openAgainst, upheldAgainst, rejectedDocs, pendingDocs] = await Promise.all([
    Complaint.aggregate([
      { $match: { againstUserId: { $in: objectIds }, status: { $ne: 'resolved' } } },
      { $project: { _k: '$againstUserId' } },
      group,
    ]),
    Complaint.aggregate([
      {
        $match: {
          againstUserId: { $in: objectIds },
          status: 'resolved',
          'resolution.outcome': { $ne: 'Complaint not upheld' },
        },
      },
      { $project: { _k: '$againstUserId' } },
      group,
    ]),
    VerificationDocument.aggregate([
      { $match: { ownerId: { $in: objectIds }, status: 'rejected' } },
      { $project: { _k: '$ownerId' } },
      group,
    ]),
    VerificationDocument.aggregate([
      { $match: { ownerId: { $in: objectIds }, status: 'pending' } },
      { $project: { _k: '$ownerId' } },
      group,
    ]),
  ])
  return {
    openAgainst: countMap(openAgainst),
    upheldAgainst: countMap(upheldAgainst),
    rejectedDocs: countMap(rejectedDocs),
    pendingDocs: countMap(pendingDocs),
  }
}

/** Transparent, rule-based risk score (0–100) with the reasons behind it. */
export function riskFor(user, ctx) {
  const id = String(user._id)
  const reasons = []
  let score = 0
  const add = (points, reason) => {
    score += points
    reasons.push(reason)
  }
  const open = ctx.openAgainst.get(id) ?? 0
  const upheld = ctx.upheldAgainst.get(id) ?? 0
  const rejected = ctx.rejectedDocs.get(id) ?? 0
  if (open) add(Math.min(50, open * 25), `${open} open complaint${open > 1 ? 's' : ''} against this account`)
  if (upheld) add(Math.min(30, upheld * 15), `${upheld} upheld complaint${upheld > 1 ? 's' : ''} in the past`)
  if (rejected) add(Math.min(30, rejected * 15), `${rejected} rejected verification document${rejected > 1 ? 's' : ''}`)
  if (!user.phoneVerified) add(15, 'Phone number not OTP-verified')
  if (['worker', 'employer'].includes(user.role) && !user.verified) add(10, 'Identity not yet verified')
  if (user.status === 'suspended') add(20, 'Account is suspended')
  return { risk: Math.min(100, score), riskReasons: reasons }
}

function detailFor(user, profile) {
  if (user.role === 'worker') {
    return profile ? `${profile.primarySkill} · ${profile.experience ?? 0} yrs · ${profile.workerId}` : 'Worker'
  }
  if (user.role === 'employer') {
    return profile ? [profile.company, profile.gstin && `GSTIN ${profile.gstin}`].filter(Boolean).join(' · ') : 'Employer'
  }
  if (user.role === 'panchayat') return [user.title || 'Sarpanch', user.panchayat].filter(Boolean).join(' · ')
  return user.title || 'Platform administrator'
}

function serializeAdminUser(user, profile, ctx) {
  const id = String(user._id)
  return {
    id,
    name: user.name,
    role: user.role,
    phone: formatDisplayPhone(user.phone),
    email: user.email || '',
    district: user.district || '',
    status: user.status,
    verified: Boolean(user.verified),
    phoneVerified: Boolean(user.phoneVerified),
    contractor: Boolean(user.contractor),
    joined: user.createdAt,
    detail: detailFor(user, profile),
    ...(user.role === 'worker' && profile ? { workerId: profile.workerId, skill: profile.primarySkill } : {}),
    ...(user.role === 'employer' && profile ? { company: profile.company } : {}),
    ...(user.role === 'panchayat' ? { panchayat: user.panchayat || '' } : {}),
    pendingDocs: ctx.pendingDocs.get(id) ?? 0,
    openComplaints: ctx.openAgainst.get(id) ?? 0,
    ...riskFor(user, ctx),
  }
}

async function serializeUsers(users) {
  const [profiles, ctx] = await Promise.all([profilesFor(users), riskContext(users.map((u) => u._id))])
  return users.map((u) => serializeAdminUser(u, profiles.get(String(u._id)), ctx))
}

async function flaggedUserIds() {
  return Complaint.distinct('againstUserId', { status: { $ne: 'resolved' }, againstUserId: { $ne: null } })
}

/** Applies a status change to one user; returns { http, message } instead of throwing, for bulk use. */
async function changeStatus(target, status, actor, reason) {
  if (String(target._id) === actor.id) return { http: 403, message: 'You cannot change your own account status.' }
  if (target.role === 'admin') return { http: 403, message: 'Admin accounts cannot be changed from the console.' }
  if (target.status === status) return { http: 409, message: `Account is already ${status}.` }
  if (status === 'suspended' && reason.length < 5) {
    return { http: 422, message: 'Give a reason (5+ characters) for the suspension.' }
  }

  const previous = target.status
  target.status = status
  if (status === 'suspended') target.tokenVersion = (target.tokenVersion ?? 0) + 1
  await target.save()
  if (status === 'suspended') await revokeAllUserSessions(target._id)

  await logActivity({
    type: 'user',
    action: `user.${status}`,
    text:
      status === 'suspended'
        ? `${target.name} suspended${reason ? `: ${reason}` : ''}`
        : `${target.name} moved from ${previous} to ${status}`,
    actor,
    targetType: 'User',
    targetId: target._id,
  })
  return null
}

async function changeVerification(target, verified, actor) {
  if (!['worker', 'employer'].includes(target.role)) {
    return { http: 403, message: 'Only workers and employers carry a verified badge.' }
  }
  if (target.status === 'suspended' && verified) {
    return { http: 409, message: 'Reinstate the account before verifying it.' }
  }
  if (Boolean(target.verified) === verified) {
    return { http: 409, message: `Account is already ${verified ? 'verified' : 'unverified'}.` }
  }
  target.verified = verified
  await target.save()
  if (target.role === 'employer') {
    await EmployerProfile.updateOne(
      { userId: target._id },
      { $set: { verified, ...(verified ? {} : { verifiedPlus: false }) } },
    )
  }
  await logActivity({
    type: 'verify',
    action: verified ? 'user.verified' : 'user.unverified',
    text: `${target.name} ${verified ? 'marked verified' : 'verification removed'}`,
    actor,
    targetType: 'User',
    targetId: target._id,
  })
  return null
}

/** Updates profile flags (and the verified badge) after a document is reviewed. */
async function applyDocumentReview(doc, approved) {
  if (doc.ownerRole === 'worker') {
    const flag = WORKER_DOC_FLAGS[doc.docType]
    const profile = await WorkerProfile.findOne({ userId: doc.ownerId })
    if (!profile || !flag) return
    if (flag === 'police') {
      if (approved) profile.verification.police = 'verified'
      else if (profile.verification.police === 'requested') profile.verification.police = 'none'
    } else if (approved) {
      profile.verification[flag] = true
    }
    await profile.save()
    if (approved && profile.verification.aadhaar) {
      await User.updateOne({ _id: doc.ownerId }, { $set: { verified: true } })
    }
    return
  }

  const flag = EMPLOYER_DOC_FLAGS[doc.docType]
  const profile = await EmployerProfile.findOne({ userId: doc.ownerId })
  if (!profile || !flag) return
  if (flag === 'licence') profile.verification.licence = approved ? 'verified' : 'rejected'
  else if (approved) profile.verification[flag] = true

  const identityOk = profile.verification.gstin || profile.verification.udyam
  if (approved && identityOk) {
    profile.verified = true
    await User.updateOne({ _id: doc.ownerId }, { $set: { verified: true } })
  }
  profile.verifiedPlus = Boolean(profile.verified && profile.verification.licence === 'verified')
  await profile.save()
}

export function createAdminRouter(_config, { authenticate, requireRole }) {
  const router = Router()
  router.use(authenticate, requireRole('admin'))

  // ---- Dashboard statistics -----------------------------------------------------------------

  router.get(
    '/stats',
    asyncHandler(async (_req, res) => {
      const now = new Date()
      const months = lastMonths(12, now)
      const [roleRows, statusRows, verifiedCount, regRows, districtRows, queue, complaints, payments, activity] =
        await Promise.all([
          User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
          User.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
          User.countDocuments({ role: { $in: ['worker', 'employer'] }, verified: true }),
          User.aggregate([
            { $match: { role: { $in: ['worker', 'employer'] }, createdAt: { $gte: monthsAgoStart(11, now) } } },
            { $group: { _id: { month: monthBucket('$createdAt'), role: '$role' }, count: { $sum: 1 } } },
          ]),
          User.aggregate([
            { $match: { role: { $in: ['worker', 'employer'] } } },
            {
              $group: {
                _id: '$district',
                workers: { $sum: { $cond: [{ $eq: ['$role', 'worker'] }, 1, 0] } },
                employers: { $sum: { $cond: [{ $eq: ['$role', 'employer'] }, 1, 0] } },
                total: { $sum: 1 },
              },
            },
            { $sort: { total: -1 } },
            { $limit: 10 },
          ]),
          VerificationDocument.aggregate([
            { $match: { status: 'pending' } },
            { $group: { _id: null, count: { $sum: 1 }, oldest: { $min: '$createdAt' }, avgCreated: { $avg: { $toLong: '$createdAt' } } } },
          ]),
          complaintStats(),
          paymentSummary({}, { months: 6 }),
          ActivityLog.find().sort({ createdAt: -1 }).limit(8),
        ])

      const byRole = Object.fromEntries(USER_ROLES.map((r) => [r, 0]))
      for (const row of roleRows) byRole[row._id] = row.count
      const byStatus = Object.fromEntries(USER_STATUSES.map((s) => [s, 0]))
      for (const row of statusRows) byStatus[row._id] = row.count

      const regByKey = new Map()
      for (const row of regRows) {
        const entry = regByKey.get(row._id.month) ?? { workers: 0, employers: 0 }
        entry[row._id.role === 'worker' ? 'workers' : 'employers'] = row.count
        regByKey.set(row._id.month, entry)
      }
      const q = queue[0]

      res.status(200).json({
        stats: {
          users: { ...byRole, ...byStatus, verified: verifiedCount, total: Object.values(byRole).reduce((s, n) => s + n, 0) },
          registrations: months.map(({ key, month }) => ({
            key,
            month,
            workers: regByKey.get(key)?.workers ?? 0,
            employers: regByKey.get(key)?.employers ?? 0,
          })),
          districts: districtRows.map((d) => ({
            district: d._id || 'Unknown',
            workers: d.workers,
            employers: d.employers,
          })),
          verificationQueue: {
            pending: q?.count ?? 0,
            oldest: q?.oldest ?? null,
            avgWaitHours: q?.avgCreated ? Math.round((now.getTime() - q.avgCreated) / HOUR) : 0,
          },
          complaints,
          payments,
          activity: activity.map(serializeActivity),
        },
      })
    }),
  )

  router.get(
    '/activity',
    asyncHandler(async (req, res) => {
      const pg = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 })
      const filter = typeof req.query.type === 'string' && req.query.type ? { type: req.query.type } : {}
      const [items, total] = await Promise.all([
        ActivityLog.find(filter).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.limit),
        ActivityLog.countDocuments(filter),
      ])
      const { items: activity, ...meta } = paginated(items.map(serializeActivity), total, pg)
      res.status(200).json({ activity, ...meta })
    }),
  )

  // ---- User management ----------------------------------------------------------------------

  router.get(
    '/users',
    asyncHandler(async (req, res) => {
      const filter = {}
      if (USER_ROLES.includes(req.query.role)) filter.role = req.query.role
      if (USER_STATUSES.includes(req.query.status)) filter.status = req.query.status
      if (req.query.verified === 'true') filter.verified = true
      if (req.query.verified === 'false') filter.verified = false
      if (typeof req.query.district === 'string' && req.query.district.trim()) filter.district = req.query.district.trim()

      const and = []
      if (req.query.filter === 'pendingDocs') {
        and.push({ _id: { $in: await VerificationDocument.distinct('ownerId', { status: 'pending' }) } })
      }
      if (req.query.filter === 'flagged') {
        and.push({ $or: [{ status: 'suspended' }, { _id: { $in: await flaggedUserIds() } }] })
      }
      const rx = searchRegex(req.query.q)
      if (rx) {
        const digits = String(req.query.q).replace(/\D/g, '')
        const [workerIds, employerIds] = await Promise.all([
          WorkerProfile.find({ $or: [{ workerId: rx }, { primarySkill: rx }] }).distinct('userId'),
          EmployerProfile.find({ $or: [{ company: rx }, { gstin: rx }] }).distinct('userId'),
        ])
        and.push({
          $or: [
            { name: rx },
            { email: rx },
            ...(digits.length >= 4 ? [{ phone: new RegExp(digits) }] : []),
            { _id: { $in: [...workerIds, ...employerIds] } },
          ],
        })
      }
      if (and.length) filter.$and = and

      const pg = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 })
      const [users, total, roleRows, pendingDocOwners, flaggedIds, suspended] = await Promise.all([
        User.find(filter).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.limit),
        User.countDocuments(filter),
        User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
        VerificationDocument.distinct('ownerId', { status: 'pending' }),
        flaggedUserIds(),
        User.find({ status: 'suspended' }).distinct('_id'),
      ])

      const byRole = Object.fromEntries(roleRows.map((r) => [r._id, r.count]))
      const flagged = new Set([...flaggedIds, ...suspended].map(String))
      const { items, ...meta } = paginated(await serializeUsers(users), total, pg)
      res.status(200).json({
        users: items,
        counts: {
          all: Object.values(byRole).reduce((s, n) => s + n, 0),
          worker: byRole.worker ?? 0,
          employer: byRole.employer ?? 0,
          admin: byRole.admin ?? 0,
          panchayat: byRole.panchayat ?? 0,
          pendingDocs: pendingDocOwners.length,
          flagged: flagged.size,
        },
        ...meta,
      })
    }),
  )

  router.get(
    '/users/:id',
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'USER_NOT_FOUND', 'User not found.')
      const user = await User.findById(id)
      if (!user) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.')

      const profiles = await profilesFor([user])
      const profile = profiles.get(String(user._id))
      const scope = user.role === 'worker' ? { workerId: user._id } : { employerId: user._id }
      const [ctx, documents, filed, against, payments] = await Promise.all([
        riskContext([user._id]),
        VerificationDocument.find({ ownerId: user._id }).sort({ createdAt: -1 }),
        Complaint.find({ complainantId: user._id }).sort({ createdAt: -1 }).limit(10),
        Complaint.find({ againstUserId: user._id }).sort({ createdAt: -1 }).limit(10),
        ['worker', 'employer'].includes(user.role) ? paymentSummary(scope) : null,
      ])

      res.status(200).json({
        user: serializeAdminUser(user, profile, ctx),
        profile:
          user.role === 'worker' && profile
            ? serializeWorkerProfile(user, profile)
            : user.role === 'employer' && profile
              ? serializeEmployerProfile(user, profile)
              : null,
        documents: documents.map((d) => ({ ...serializeDocument(d), label: DOC_LABELS[d.docType] ?? d.docType })),
        complaints: {
          filed: filed.map((c) => serializeComplaint(c, 'admin')),
          against: against.map((c) => serializeComplaint(c, 'admin')),
        },
        payments,
      })
    }),
  )

  router.patch(
    '/users/:id/status',
    asyncHandler(async (req, res) => {
      const data = statusSchema.parse(req.body)
      const id = assertObjectId(req.params.id, 'USER_NOT_FOUND', 'User not found.')
      const target = await User.findById(id)
      if (!target) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.')
      const problem = await changeStatus(target, data.status, req.user, data.reason)
      if (problem) throw new AppError(problem.http, 'STATUS_CHANGE_REJECTED', problem.message)
      const [user] = await serializeUsers([target])
      res.status(200).json({ user })
    }),
  )

  router.patch(
    '/users/:id/verification',
    asyncHandler(async (req, res) => {
      const data = verificationSchema.parse(req.body)
      const id = assertObjectId(req.params.id, 'USER_NOT_FOUND', 'User not found.')
      const target = await User.findById(id)
      if (!target) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.')
      const problem = await changeVerification(target, data.verified, req.user)
      if (problem) throw new AppError(problem.http, 'VERIFICATION_REJECTED', problem.message)
      const [user] = await serializeUsers([target])
      res.status(200).json({ user })
    }),
  )

  router.post(
    '/users/bulk',
    asyncHandler(async (req, res) => {
      const data = bulkSchema.parse(req.body)
      const ids = [...new Set(data.ids)].filter((id) => mongoose.isValidObjectId(id))
      const targets = await User.find({ _id: { $in: ids } })
      const found = new Set(targets.map((t) => String(t._id)))
      const skipped = data.ids.filter((id) => !found.has(id)).map((id) => ({ id, reason: 'User not found.' }))
      const updated = []

      for (const target of targets) {
        const problem =
          data.action === 'verify'
            ? await changeVerification(target, true, req.user)
            : await changeStatus(target, data.action === 'suspend' ? 'suspended' : 'active', req.user, data.reason)
        if (problem) skipped.push({ id: String(target._id), name: target.name, reason: problem.message })
        else updated.push(target)
      }

      res.status(200).json({ updated: await serializeUsers(updated), skipped })
    }),
  )

  // ---- Document verification queue ----------------------------------------------------------

  router.get(
    '/documents',
    asyncHandler(async (req, res) => {
      const status = DOCUMENT_STATUSES.includes(req.query.status) ? req.query.status : 'pending'
      const filter = { status }
      if (['worker', 'employer'].includes(req.query.role)) filter.ownerRole = req.query.role

      const pg = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 })
      const [docs, total] = await Promise.all([
        VerificationDocument.find(filter)
          .sort({ createdAt: status === 'pending' ? 1 : -1 })
          .skip(pg.skip)
          .limit(pg.limit),
        VerificationDocument.countDocuments(filter),
      ])
      const owners = await User.find({ _id: { $in: docs.map((d) => d.ownerId) } })
      const profiles = await profilesFor(owners)
      const ownerById = new Map(owners.map((u) => [String(u._id), u]))

      const documents = docs.map((d) => {
        const owner = ownerById.get(String(d.ownerId))
        return {
          ...serializeDocument(d),
          label: DOC_LABELS[d.docType] ?? d.docType,
          owner: owner
            ? {
                id: String(owner._id),
                name: owner.name,
                role: owner.role,
                district: owner.district || '',
                detail: detailFor(owner, profiles.get(String(owner._id))),
              }
            : null,
        }
      })
      const { items, ...meta } = paginated(documents, total, pg)
      res.status(200).json({ documents: items, ...meta })
    }),
  )

  router.patch(
    '/documents/:id',
    asyncHandler(async (req, res) => {
      const data = reviewSchema.parse(req.body)
      if (data.status === 'rejected' && data.reason.length < 5) {
        throw new AppError(422, 'REASON_REQUIRED', 'Tell the user why the document was rejected.', {
          reason: 'Tell the user why the document was rejected.',
        })
      }
      const id = assertObjectId(req.params.id, 'DOCUMENT_NOT_FOUND', 'Document not found.')
      const doc = await VerificationDocument.findById(id)
      if (!doc) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.')
      if (doc.status !== 'pending') {
        throw new AppError(409, 'ALREADY_REVIEWED', `This document was already ${doc.status}.`)
      }

      doc.status = data.status
      doc.reviewReason = data.reason
      doc.reviewerId = req.user.id
      doc.reviewedAt = new Date()
      await doc.save()
      await applyDocumentReview(doc, data.status === 'approved')

      const owner = await User.findById(doc.ownerId).select('name')
      await logActivity({
        type: 'verify',
        action: `document.${data.status}`,
        text: `${DOC_LABELS[doc.docType] ?? doc.docType} for ${owner?.name ?? 'user'} ${data.status}`,
        actor: req.user,
        targetType: 'VerificationDocument',
        targetId: doc._id,
      })

      res.status(200).json({ document: { ...serializeDocument(doc), label: DOC_LABELS[doc.docType] ?? doc.docType } })
    }),
  )

  // Platform-wide payment oversight is served by /api/payments (admins see every record).
  router.get(
    '/payments/summary',
    asyncHandler(async (_req, res) => {
      res.status(200).json({ summary: await paymentSummary({}) })
    }),
  )

  router.get(
    '/payments/overdue-employers',
    asyncHandler(async (_req, res) => {
      const rows = await Payment.aggregate([
        { $match: { status: { $in: ['pending', 'processing', 'failed'] }, dueDate: { $lt: new Date() } } },
        { $group: { _id: '$employerId', name: { $first: '$employerName' }, count: { $sum: 1 }, amount: { $sum: '$net' } } },
        { $sort: { amount: -1 } },
        { $limit: 10 },
      ])
      res.status(200).json({
        employers: rows.map((r) => ({ id: String(r._id), name: r.name, count: r.count, amount: r.amount })),
      })
    }),
  )

  return router
}

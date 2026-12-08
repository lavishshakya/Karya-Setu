import { Router } from 'express'
import { z } from 'zod'
import { SCHEMES, ineligibilityReasons, schemeById } from '../data/schemes.js'
import { logActivity } from '../models/ActivityLog.js'
import { Complaint } from '../models/Complaint.js'
import { EVENT_KINDS, PanchayatEvent } from '../models/PanchayatEvent.js'
import { GENDERS, PanchayatMember, WORK_STATUSES } from '../models/PanchayatMember.js'
import { Payment } from '../models/Payment.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { serializeEvent, serializeMember } from '../services/domainSerializers.js'
import { jurisdictionOf } from '../services/jurisdiction.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { normalizePhone } from '../utils/normalize.js'
import { DAY, assertObjectId, lastMonths, monthBucket, monthsAgoStart, searchRegex } from '../utils/query.js'

const IDLE_DAYS = 30

const memberFields = {
  name: z.string().trim().min(2, 'Enter the worker’s name.').max(120),
  age: z.coerce.number().int().min(14, 'Minimum working age is 14.').max(100),
  gender: z.enum(GENDERS),
  ward: z.coerce.number().int().min(1).max(50),
  skill: z.string().trim().min(2).max(80),
  phone: z.string().trim().max(24).optional(),
  income: z.coerce.number().int().min(0).max(1000000).optional(),
  eShram: z.boolean().optional(),
  status: z.enum(WORK_STATUSES).optional(),
  lastWorkedAt: z.coerce.date().nullable().optional(),
  workerCode: z.string().trim().max(64).optional(),
}
const createMemberSchema = z.object(memberFields).strict()
const updateMemberSchema = z.object(memberFields).partial().strict()

const enrolSchema = z.object({ schemeId: z.string().trim().min(2).max(40) }).strict()
const checkSchema = z
  .object({
    age: z.coerce.number().int().min(14).max(100),
    skill: z.string().trim().min(2).max(80),
    income: z.coerce.number().min(0).max(1000000),
  })
  .strict()

const eventSchema = z
  .object({
    title: z.string().trim().min(3).max(140),
    kind: z.enum(EVENT_KINDS),
    date: z.coerce.date(),
    place: z.string().trim().min(2).max(160),
  })
  .strict()

const personOf = (m) => ({ age: m.age, income: m.monthlyIncome ?? 0, skill: m.skill })

/** Latest wage-period end per linked worker, from payment records (work actually done). */
async function lastPaidByUser(members) {
  const ids = members.map((m) => m.linkedUserId).filter(Boolean)
  if (!ids.length) return new Map()
  const rows = await Payment.aggregate([
    { $match: { workerId: { $in: ids }, status: { $ne: 'cancelled' } } },
    { $group: { _id: '$workerId', last: { $max: '$periodEnd' } } },
  ])
  return new Map(rows.map((r) => [String(r._id), r.last]))
}

async function serializeMembers(members) {
  const lastPaid = await lastPaidByUser(members)
  return members.map((m) =>
    serializeMember(m, { lastPaidPeriodEnd: m.linkedUserId ? lastPaid.get(String(m.linkedUserId)) : null }),
  )
}

/** Resolves a Worker ID to a platform worker in this district, enforcing one registry per worker. */
async function resolveLink(workerCode, jurisdiction, memberId = null) {
  const profile = await WorkerProfile.findOne({ workerId: workerCode.toUpperCase() })
  const user = profile ? await User.findById(profile.userId) : null
  if (!profile || !user || user.role !== 'worker') {
    throw new AppError(404, 'WORKER_NOT_FOUND', 'No worker has this Karya Setu ID.', {
      workerCode: 'No worker has this Karya Setu ID.',
    })
  }
  const district = profile.district || user.district
  if (district && district !== jurisdiction.district) {
    throw new AppError(422, 'OUTSIDE_JURISDICTION', `This worker is registered in ${district} district.`, {
      workerCode: `This worker is registered in ${district} district.`,
    })
  }
  const clash = await PanchayatMember.findOne({ linkedUserId: user._id, ...(memberId ? { _id: { $ne: memberId } } : {}) })
  if (clash) {
    throw new AppError(409, 'ALREADY_LINKED', 'This worker is already in a village registry.', {
      workerCode: 'This worker is already in a village registry.',
    })
  }
  return { user, profile }
}

function phoneOrEmpty(raw) {
  if (raw === undefined) return undefined
  if (!raw.trim()) return ''
  return normalizePhone(raw)
}

export function createPanchayatRouter(_config, { authenticate, requireRole }) {
  const router = Router()
  router.use(authenticate, requireRole('panchayat'), (req, _res, next) => {
    try {
      req.jurisdiction = jurisdictionOf(req.user)
      next()
    } catch (err) {
      next(err)
    }
  })

  const scoped = (req, extra = {}) => ({ ...req.jurisdiction, ...extra })

  async function loadMember(req) {
    const id = assertObjectId(req.params.id, 'MEMBER_NOT_FOUND', 'Worker not found in your registry.')
    const member = await PanchayatMember.findOne(scoped(req, { _id: id }))
    if (!member) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Worker not found in your registry.')
    return member
  }

  // ---- Overview -----------------------------------------------------------------------------

  router.get(
    '/overview',
    asyncHandler(async (req, res) => {
      const now = new Date()
      const startOfToday = new Date(now.getTime() - (now.getTime() % DAY))
      const [official, rawMembers, events] = await Promise.all([
        User.findById(req.user.id).select('name title'),
        PanchayatMember.find(scoped(req)),
        PanchayatEvent.find(scoped(req, { date: { $gte: startOfToday } })).sort({ date: 1 }).limit(5),
      ])
      const members = await serializeMembers(rawMembers)
      const linkedIds = rawMembers.map((m) => m.linkedUserId).filter(Boolean)

      const [personDayRows, wageRows, complaintRows] = await Promise.all([
        linkedIds.length
          ? Payment.aggregate([
              {
                $match: {
                  workerId: { $in: linkedIds },
                  status: { $ne: 'cancelled' },
                  periodEnd: { $gte: monthsAgoStart(5, now) },
                },
              },
              { $group: { _id: monthBucket('$periodEnd'), days: { $sum: '$days' } } },
            ])
          : [],
        linkedIds.length
          ? Payment.aggregate([
              { $match: { workerId: { $in: linkedIds }, status: 'paid', paidAt: { $gte: monthsAgoStart(5, now) } } },
              { $group: { _id: null, amount: { $sum: '$net' } } },
            ])
          : [],
        linkedIds.length
          ? Complaint.aggregate([
              { $match: { complainantId: { $in: linkedIds } } },
              { $group: { _id: { $eq: ['$status', 'resolved'] }, count: { $sum: 1 } } },
            ])
          : [],
      ])

      const wards = new Map()
      const skills = new Map()
      for (const m of members) {
        const w = wards.get(m.ward) ?? { ward: `Ward ${m.ward}`, wardNo: m.ward, employed: 0, seeking: 0 }
        w[m.status] += 1
        wards.set(m.ward, w)
        skills.set(m.skill, (skills.get(m.skill) ?? 0) + 1)
      }
      const daysByKey = new Map(personDayRows.map((r) => [r._id, r.days]))
      const employed = members.filter((m) => m.status === 'employed').length
      const complaintsResolved = complaintRows.find((r) => r._id === true)?.count ?? 0
      const complaintsActive = complaintRows.find((r) => r._id === false)?.count ?? 0

      res.status(200).json({
        overview: {
          info: {
            name: req.jurisdiction.panchayat,
            district: req.jurisdiction.district,
            official: { name: official?.name ?? '', title: official?.title || 'Sarpanch' },
            wards: wards.size,
          },
          stats: {
            registered: members.length,
            employed,
            seeking: members.length - employed,
            employedPct: members.length ? Math.round((employed / members.length) * 100) : 0,
            idle: members.filter((m) => (m.daysIdle ?? 0) >= IDLE_DAYS).length,
            noEShram: members.filter((m) => !m.eShram).length,
            enrolments: members.reduce((s, m) => s + m.schemes.length, 0),
            linked: linkedIds.length,
            wagesPaid6Months: wageRows[0]?.amount ?? 0,
            complaintsActive,
            complaintsResolved,
          },
          wardEmployment: [...wards.values()].sort((a, b) => a.wardNo - b.wardNo),
          localSkills: [...skills.entries()]
            .map(([skill, workers]) => ({ skill, workers }))
            .sort((a, b) => b.workers - a.workers)
            .slice(0, 7),
          personDays: lastMonths(6, now).map(({ key, month }) => ({ key, month, days: daysByKey.get(key) ?? 0 })),
          idle: members
            .filter((m) => (m.daysIdle ?? 0) >= IDLE_DAYS)
            .sort((a, b) => b.daysIdle - a.daysIdle)
            .slice(0, 8),
          events: events.map(serializeEvent),
        },
      })
    }),
  )

  // ---- Village worker registry --------------------------------------------------------------

  router.get(
    '/members',
    asyncHandler(async (req, res) => {
      const filter = scoped(req)
      if (WORK_STATUSES.includes(req.query.status)) filter.workStatus = req.query.status
      const ward = Number.parseInt(req.query.ward, 10)
      if (Number.isInteger(ward) && ward > 0) filter.ward = ward
      if (req.query.noEShram === 'true') filter.eShram = false
      const rx = searchRegex(req.query.q)
      if (rx) filter.$or = [{ name: rx }, { skill: rx }, { workerCode: rx }]

      let members = await serializeMembers(await PanchayatMember.find(filter).sort({ ward: 1, name: 1 }).limit(2000))
      if (req.query.idle === 'true') members = members.filter((m) => (m.daysIdle ?? 0) >= IDLE_DAYS)
      res.status(200).json({ members, total: members.length })
    }),
  )

  router.post(
    '/members',
    asyncHandler(async (req, res) => {
      const data = createMemberSchema.parse(req.body)
      let link = null
      if (data.workerCode) link = await resolveLink(data.workerCode, req.jurisdiction)

      const member = await PanchayatMember.create({
        ...req.jurisdiction,
        name: data.name,
        age: data.age,
        gender: data.gender,
        ward: data.ward,
        skill: data.skill,
        phone: phoneOrEmpty(data.phone) ?? '',
        monthlyIncome: data.income ?? 0,
        eShram: data.eShram ?? false,
        workStatus: data.status ?? 'seeking',
        lastWorkedAt: data.lastWorkedAt ?? null,
        workerCode: link?.profile.workerId ?? '',
        linkedUserId: link?.user._id ?? null,
        createdBy: req.user.id,
      })
      await logActivity({
        type: 'panchayat',
        action: 'member.created',
        text: `${member.name} added to the ${req.jurisdiction.panchayat} registry`,
        actor: req.user,
        targetType: 'PanchayatMember',
        targetId: member._id,
      })
      const [serialized] = await serializeMembers([member])
      res.status(201).json({ member: serialized })
    }),
  )

  router.get(
    '/members/:id',
    asyncHandler(async (req, res) => {
      const [member] = await serializeMembers([await loadMember(req)])
      res.status(200).json({ member })
    }),
  )

  router.patch(
    '/members/:id',
    asyncHandler(async (req, res) => {
      const data = updateMemberSchema.parse(req.body)
      const member = await loadMember(req)

      for (const field of ['name', 'age', 'gender', 'ward', 'skill', 'eShram']) {
        if (data[field] !== undefined) member[field] = data[field]
      }
      if (data.income !== undefined) member.monthlyIncome = data.income
      if (data.phone !== undefined) member.phone = phoneOrEmpty(data.phone)
      if (data.lastWorkedAt !== undefined) member.lastWorkedAt = data.lastWorkedAt
      if (data.status !== undefined && data.status !== member.workStatus) {
        // Someone who just stopped working was last at work today.
        if (data.status === 'seeking' && data.lastWorkedAt === undefined) member.lastWorkedAt = new Date()
        member.workStatus = data.status
      }
      if (data.workerCode !== undefined) {
        if (!data.workerCode) {
          member.workerCode = ''
          member.linkedUserId = null
        } else if (data.workerCode.toUpperCase() !== member.workerCode) {
          const link = await resolveLink(data.workerCode, req.jurisdiction, member._id)
          member.workerCode = link.profile.workerId
          member.linkedUserId = link.user._id
        }
      }
      await member.save()
      const [serialized] = await serializeMembers([member])
      res.status(200).json({ member: serialized })
    }),
  )

  router.delete(
    '/members/:id',
    asyncHandler(async (req, res) => {
      const member = await loadMember(req)
      await member.deleteOne()
      await logActivity({
        type: 'panchayat',
        action: 'member.removed',
        text: `${member.name} removed from the ${req.jurisdiction.panchayat} registry`,
        actor: req.user,
        targetType: 'PanchayatMember',
        targetId: member._id,
      })
      res.status(204).end()
    }),
  )

  // ---- Schemes & eligibility ----------------------------------------------------------------

  router.get(
    '/schemes',
    asyncHandler(async (req, res) => {
      const members = await PanchayatMember.find(scoped(req))
      const schemes = SCHEMES.map((s) => ({
        ...s,
        enrolled: members.filter((m) => m.enrolments.some((e) => e.schemeId === s.id)).length,
        eligible: members.filter((m) => ineligibilityReasons(s, personOf(m)).length === 0).length,
      }))
      res.status(200).json({ schemes, registered: members.length })
    }),
  )

  router.post(
    '/eligibility',
    asyncHandler(async (req, res) => {
      const person = checkSchema.parse(req.body)
      res.status(200).json({
        schemes: SCHEMES.map((s) => {
          const reasons = ineligibilityReasons(s, person)
          return { id: s.id, short: s.short, eligible: reasons.length === 0, reasons }
        }),
      })
    }),
  )

  router.get(
    '/members/:id/eligibility',
    asyncHandler(async (req, res) => {
      const member = await loadMember(req)
      const enrolled = new Set(member.enrolments.map((e) => e.schemeId))
      res.status(200).json({
        schemes: SCHEMES.map((s) => {
          const reasons = ineligibilityReasons(s, personOf(member))
          return {
            id: s.id,
            short: s.short,
            name: s.name,
            category: s.category,
            benefit: s.benefit,
            eligible: reasons.length === 0,
            reasons,
            enrolled: enrolled.has(s.id),
          }
        }),
      })
    }),
  )

  router.post(
    '/members/:id/enrolments',
    asyncHandler(async (req, res) => {
      const { schemeId } = enrolSchema.parse(req.body)
      const scheme = schemeById(schemeId)
      if (!scheme) throw new AppError(404, 'SCHEME_NOT_FOUND', 'Scheme not found.')
      const member = await loadMember(req)
      if (member.enrolments.some((e) => e.schemeId === schemeId)) {
        throw new AppError(409, 'ALREADY_ENROLLED', `${member.name} is already enrolled in ${scheme.short}.`)
      }
      const reasons = ineligibilityReasons(scheme, personOf(member))
      if (reasons.length) {
        throw new AppError(422, 'NOT_ELIGIBLE', `${member.name} is not eligible for ${scheme.short}: ${reasons.join('; ')}.`)
      }

      member.enrolments.push({ schemeId, byId: req.user.id })
      if (schemeId === 'eshram') member.eShram = true
      await member.save()
      await logActivity({
        type: 'panchayat',
        action: 'scheme.enrolled',
        text: `${member.name} enrolled in ${scheme.short} (${req.jurisdiction.panchayat})`,
        actor: req.user,
        targetType: 'PanchayatMember',
        targetId: member._id,
      })
      const [serialized] = await serializeMembers([member])
      res.status(201).json({ member: serialized })
    }),
  )

  router.delete(
    '/members/:id/enrolments/:schemeId',
    asyncHandler(async (req, res) => {
      const member = await loadMember(req)
      const before = member.enrolments.length
      member.enrolments = member.enrolments.filter((e) => e.schemeId !== req.params.schemeId)
      if (member.enrolments.length === before) {
        throw new AppError(404, 'ENROLMENT_NOT_FOUND', 'This worker is not enrolled in that scheme.')
      }
      if (req.params.schemeId === 'eshram') member.eShram = false
      await member.save()
      const [serialized] = await serializeMembers([member])
      res.status(200).json({ member: serialized })
    }),
  )

  // ---- Events (camps, job fairs, training) --------------------------------------------------

  router.get(
    '/events',
    asyncHandler(async (req, res) => {
      const filter = scoped(req)
      if (req.query.upcoming !== 'false') {
        const now = Date.now()
        filter.date = { $gte: new Date(now - (now % DAY)) }
      }
      const events = await PanchayatEvent.find(filter).sort({ date: 1 }).limit(100)
      res.status(200).json({ events: events.map(serializeEvent) })
    }),
  )

  router.post(
    '/events',
    asyncHandler(async (req, res) => {
      const data = eventSchema.parse(req.body)
      const now = Date.now()
      if (data.date.getTime() < now - (now % DAY)) {
        throw new AppError(422, 'DATE_IN_PAST', 'Pick today or a future date.', { date: 'Pick today or a future date.' })
      }
      const event = await PanchayatEvent.create({ ...data, ...req.jurisdiction, createdBy: req.user.id })
      await logActivity({
        type: 'panchayat',
        action: 'event.created',
        text: `${data.kind} scheduled: ${data.title}`,
        actor: req.user,
        targetType: 'PanchayatEvent',
        targetId: event._id,
      })
      res.status(201).json({ event: serializeEvent(event) })
    }),
  )

  router.delete(
    '/events/:id',
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'EVENT_NOT_FOUND', 'Event not found.')
      const result = await PanchayatEvent.deleteOne(scoped(req, { _id: id }))
      if (!result.deletedCount) throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found.')
      res.status(204).end()
    }),
  )

  return router
}

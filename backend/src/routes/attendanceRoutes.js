import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { logActivity } from '../models/ActivityLog.js'
import { ATTENDANCE_STATUSES, Attendance } from '../models/Attendance.js'
import { Job } from '../models/Job.js'
import { JobApplication } from '../models/JobApplication.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { assertObjectId, paginated, parsePagination } from '../utils/query.js'

const DATE_RX = /^\d{4}-\d{2}-\d{2}$/

const createAttendanceSchema = z
  .object({
    jobId: z.string().trim().min(1),
    workerId: z.string().trim().min(1),
    date: z.string().trim().min(8).max(30),
    status: z.enum(ATTENDANCE_STATUSES),
    checkIn: z.string().trim().max(10).optional().default(''),
    hoursWorked: z.coerce.number().min(0).max(24).optional(),
    note: z.string().trim().max(300).optional().default(''),
  })
  .strict()

const bulkAttendanceSchema = z
  .object({
    jobId: z.string().trim().min(1),
    date: z.string().trim().min(8).max(30),
    records: z
      .array(
        z.object({
          workerId: z.string().trim().min(1),
          status: z.enum(ATTENDANCE_STATUSES),
          checkIn: z.string().trim().max(10).optional().default(''),
          hoursWorked: z.coerce.number().min(0).max(24).optional(),
          note: z.string().trim().max(300).optional().default(''),
        }),
      )
      .min(1)
      .max(200),
  })
  .strict()

const updateAttendanceSchema = z
  .object({
    status: z.enum(ATTENDANCE_STATUSES).optional(),
    checkIn: z.string().trim().max(10).optional(),
    hoursWorked: z.coerce.number().min(0).max(24).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict()

export function normalizeWorkDate(raw) {
  const str = String(raw || '').trim()
  let ymd = ''
  if (DATE_RX.test(str)) {
    ymd = str
  } else {
    const parsed = new Date(str)
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(422, 'INVALID_DATE', 'Provide a valid attendance date (YYYY-MM-DD).', {
        date: 'Provide a valid attendance date (YYYY-MM-DD).',
      })
    }
    ymd = parsed.toISOString().slice(0, 10)
  }

  const [y, m, d] = ymd.split('-').map(Number)
  const workDate = new Date(Date.UTC(y, m - 1, d))
  if (
    Number.isNaN(workDate.getTime()) ||
    workDate.getUTCFullYear() !== y ||
    workDate.getUTCMonth() !== m - 1 ||
    workDate.getUTCDate() !== d
  ) {
    throw new AppError(422, 'INVALID_DATE', 'Invalid calendar date.', { date: 'Invalid calendar date.' })
  }

  // Allow up to +1 day for IST vs UTC timezone offset, reject further future dates
  const tomorrowUtc = new Date(Date.now() + 24 * 3600 * 1000)
  if (workDate.getTime() > Date.UTC(tomorrowUtc.getUTCFullYear(), tomorrowUtc.getUTCMonth(), tomorrowUtc.getUTCDate())) {
    throw new AppError(422, 'FUTURE_DATE', 'Attendance cannot be marked for future dates.', {
      date: 'Attendance cannot be marked for future dates.',
    })
  }

  return { date: ymd, workDate }
}

function defaultHours(status, explicit) {
  if (explicit !== undefined && explicit !== null) return explicit
  if (status === 'present') return 8
  if (status === 'half') return 4
  return 0
}

export function summarizeAttendance(records) {
  const totalDays = records.length
  const presentDays = records.filter((r) => r.status === 'present').length
  const absentDays = records.filter((r) => r.status === 'absent').length
  const halfDays = records.filter((r) => r.status === 'half').length
  const totalHours = records.reduce((s, r) => s + (r.hoursWorked ?? 0), 0)
  const effectivePresent = presentDays + halfDays * 0.5
  const attendanceRate = totalDays > 0 ? Math.round((effectivePresent / totalDays) * 100) : 0
  return { totalDays, presentDays, absentDays, halfDays, totalHours, attendanceRate }
}

export function serializeAttendance(record, { job = null, worker = null } = {}) {
  return {
    id: String(record._id),
    jobId: String(record.jobId),
    workerId: String(record.workerId),
    employerId: String(record.employerId),
    applicationId: String(record.applicationId),
    date: record.date,
    workDate: record.workDate,
    status: record.status,
    checkIn: record.checkIn || '',
    hoursWorked: record.hoursWorked ?? 0,
    note: record.note || '',
    markedBy: String(record.markedBy),
    markedByRole: record.markedByRole || 'employer',
    modifiedBy: record.modifiedBy ? String(record.modifiedBy) : null,
    history: (record.history || []).map((h) => ({
      status: h.status,
      note: h.note || '',
      at: h.at,
      byRole: h.byRole || 'employer',
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(job ? { job } : {}),
    ...(worker ? { worker } : {}),
  }
}

async function hydrateAttendanceRecords(records) {
  if (!records.length) return []
  const jobIds = [...new Set(records.map((r) => String(r.jobId)))]
  const workerIds = [...new Set(records.map((r) => String(r.workerId)))]

  const [jobs, users, profiles] = await Promise.all([
    Job.find({ _id: { $in: jobIds } }).select('title category area district employerName wage shift status'),
    User.find({ _id: { $in: workerIds } }).select('name phone verified'),
    WorkerProfile.find({ userId: { $in: workerIds } }).select('userId workerId primarySkill'),
  ])

  const jobMap = new Map(
    jobs.map((j) => [
      String(j._id),
      {
        id: String(j._id),
        title: j.title,
        category: j.category,
        area: j.area,
        district: j.district,
        employerName: j.employerName,
        wage: j.wage,
        shift: j.shift,
        status: j.status,
      },
    ]),
  )
  const userMap = new Map(users.map((u) => [String(u._id), u]))
  const profileMap = new Map(profiles.map((p) => [String(p.userId), p]))

  return records.map((r) => {
    const u = userMap.get(String(r.workerId))
    const p = profileMap.get(String(r.workerId))
    return serializeAttendance(r, {
      job: jobMap.get(String(r.jobId)) || null,
      worker: u
        ? {
            id: String(u._id),
            workerId: p?.workerId || '',
            name: u.name,
            primarySkill: p?.primarySkill || 'Worker',
            verified: Boolean(u.verified),
          }
        : null,
    })
  })
}

async function upsertOrMarkAttendance({ job, workerId, date, workDate, status, checkIn, hoursWorked, note, actor, allowUpdate = false }) {
  const application = await JobApplication.findOne({
    jobId: job._id,
    workerId,
    stage: 'hired',
  })

  if (!application) {
    throw new AppError(
      403,
      'WORKER_NOT_ACCEPTED',
      'Attendance can only be marked for workers accepted into this job.',
    )
  }

  const existing = await Attendance.findOne({ jobId: job._id, workerId, date })
  if (existing) {
    if (!allowUpdate) {
      throw new AppError(
        409,
        'DUPLICATE_ATTENDANCE',
        `Attendance for this worker on ${date} is already recorded.`,
      )
    }
    const hrs = defaultHours(status, hoursWorked)
    const ci = status === 'absent' ? '' : checkIn || existing.checkIn || ''
    if (existing.status !== status || existing.note !== note || existing.checkIn !== ci || existing.hoursWorked !== hrs) {
      existing.status = status
      existing.checkIn = ci
      existing.hoursWorked = hrs
      if (note !== undefined) existing.note = note
      existing.modifiedBy = actor.id
      existing.history.push({ status, note: note || 'Attendance updated', byId: actor.id, byRole: actor.role })
      await existing.save()
    }
    return existing
  }

  const hrs = defaultHours(status, hoursWorked)
  const ci = status === 'absent' ? '' : checkIn || ''
  try {
    return await Attendance.create({
      jobId: job._id,
      workerId,
      employerId: job.employerId,
      applicationId: application._id,
      date,
      workDate,
      status,
      checkIn: ci,
      hoursWorked: hrs,
      note: note || '',
      markedBy: actor.id,
      markedByRole: actor.role === 'admin' ? 'admin' : 'employer',
      history: [{ status, note: note || 'Attendance marked', byId: actor.id, byRole: actor.role }],
    })
  } catch (err) {
    if (err?.code === 11000) {
      throw new AppError(
        409,
        'DUPLICATE_ATTENDANCE',
        `Attendance for this worker on ${date} is already recorded.`,
      )
    }
    throw err
  }
}

function buildDateFilter(query) {
  const filter = {}
  if (query.date && DATE_RX.test(String(query.date).trim())) {
    filter.date = String(query.date).trim()
    return filter
  }
  if (query.month && /^\d{4}-\d{2}$/.test(String(query.month).trim())) {
    const [y, m] = String(query.month).trim().split('-').map(Number)
    const start = new Date(Date.UTC(y, m - 1, 1))
    const end = new Date(Date.UTC(y, m, 0, 23, 59, 59))
    filter.workDate = { $gte: start, $lte: end }
    return filter
  }
  const from = query.from ? new Date(query.from) : null
  const to = query.to ? new Date(query.to) : null
  if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
    filter.workDate = {
      ...(from && !Number.isNaN(from.getTime()) ? { $gte: from } : {}),
      ...(to && !Number.isNaN(to.getTime()) ? { $lte: to } : {}),
    }
  }
  return filter
}

export function createAttendanceRouter(_config, { authenticate, requireRole, requireActiveAccount }) {
  const router = Router()
  router.use(authenticate)

  // POST /api/attendance — Employer (or admin) marks attendance for an accepted worker on a job
  router.post(
    '/',
    requireRole('employer', 'admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const data = createAttendanceSchema.parse(req.body)
      const jobId = assertObjectId(data.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      const workerId = assertObjectId(data.workerId, 'WORKER_NOT_FOUND', 'Worker not found.')
      const { date, workDate } = normalizeWorkDate(data.date)

      const jobFilter = req.user.role === 'admin' ? { _id: jobId } : { _id: jobId, employerId: req.user.id }
      const job = await Job.findOne(jobFilter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const record = await upsertOrMarkAttendance({
        job,
        workerId,
        date,
        workDate,
        status: data.status,
        checkIn: data.checkIn,
        hoursWorked: data.hoursWorked,
        note: data.note,
        actor: req.user,
        allowUpdate: false,
      })

      await logActivity({
        type: 'attendance',
        action: 'attendance.marked',
        text: `Marked ${data.status} attendance for "${job.title}" on ${date}`,
        actor: req.user,
        targetType: 'Attendance',
        targetId: record._id,
      })

      const [hydrated] = await hydrateAttendanceRecords([record])
      res.status(201).json({ attendance: hydrated })
    }),
  )

  // POST /api/attendance/bulk — Mark/save attendance for multiple accepted workers on a job and date
  router.post(
    '/bulk',
    requireRole('employer', 'admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const data = bulkAttendanceSchema.parse(req.body)
      const jobId = assertObjectId(data.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      const { date, workDate } = normalizeWorkDate(data.date)

      const jobFilter = req.user.role === 'admin' ? { _id: jobId } : { _id: jobId, employerId: req.user.id }
      const job = await Job.findOne(jobFilter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const saved = []
      for (const item of data.records) {
        const workerId = assertObjectId(item.workerId, 'WORKER_NOT_FOUND', 'Worker not found.')
        const record = await upsertOrMarkAttendance({
          job,
          workerId,
          date,
          workDate,
          status: item.status,
          checkIn: item.checkIn,
          hoursWorked: item.hoursWorked,
          note: item.note,
          actor: req.user,
          allowUpdate: true,
        })
        saved.push(record)
      }

      const hydrated = await hydrateAttendanceRecords(saved)
      res.status(200).json({ records: hydrated, count: hydrated.length })
    }),
  )

  // PATCH /api/attendance/:id — Correct/update an existing attendance record
  router.patch(
    '/:id',
    requireRole('employer', 'admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'ATTENDANCE_NOT_FOUND', 'Attendance record not found.')
      const patch = updateAttendanceSchema.parse(req.body)
      if (Object.keys(patch).length === 0) {
        throw new AppError(422, 'EMPTY_UPDATE', 'Provide at least one field to update.')
      }

      const filter = req.user.role === 'admin' ? { _id: id } : { _id: id, employerId: req.user.id }
      const record = await Attendance.findOne(filter)
      if (!record) throw new AppError(404, 'ATTENDANCE_NOT_FOUND', 'Attendance record not found.')

      const nextStatus = patch.status ?? record.status
      record.status = nextStatus
      if (patch.checkIn !== undefined) {
        record.checkIn = nextStatus === 'absent' ? '' : patch.checkIn
      } else if (nextStatus === 'absent') {
        record.checkIn = ''
      }
      record.hoursWorked =
        patch.hoursWorked !== undefined
          ? patch.hoursWorked
          : patch.status !== undefined
            ? defaultHours(nextStatus, undefined)
            : record.hoursWorked
      if (patch.note !== undefined) record.note = patch.note
      record.modifiedBy = req.user.id
      record.history.push({
        status: record.status,
        note: patch.note || 'Attendance corrected',
        byId: req.user.id,
        byRole: req.user.role,
      })

      await record.save()

      await logActivity({
        type: 'attendance',
        action: 'attendance.updated',
        text: `Updated attendance on ${record.date} to ${record.status}`,
        actor: req.user,
        targetType: 'Attendance',
        targetId: record._id,
      })

      const [hydrated] = await hydrateAttendanceRecords([record])
      res.status(200).json({ attendance: hydrated })
    }),
  )

  // GET /api/attendance/summary — Aggregated attendance summaries
  router.get(
    '/summary',
    requireRole('worker', 'employer', 'admin'),
    asyncHandler(async (req, res) => {
      const filter = {
        ...buildDateFilter(req.query),
      }

      if (req.user.role === 'worker') {
        filter.workerId = new mongoose.Types.ObjectId(req.user.id)
      } else if (req.user.role === 'employer') {
        filter.employerId = new mongoose.Types.ObjectId(req.user.id)
      } else {
        if (req.query.employerId) filter.employerId = assertObjectId(req.query.employerId, 'NOT_FOUND', 'Employer not found.')
        if (req.query.workerId) filter.workerId = assertObjectId(req.query.workerId, 'NOT_FOUND', 'Worker not found.')
      }

      if (req.query.jobId && req.query.jobId !== 'all') {
        filter.jobId = assertObjectId(req.query.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      }

      const records = await Attendance.find(filter).sort({ workDate: -1 })
      const hydrated = await hydrateAttendanceRecords(records)
      const summary = summarizeAttendance(records)

      const byJobMap = new Map()
      const byWorkerMap = new Map()
      for (const r of hydrated) {
        if (!byJobMap.has(r.jobId)) {
          byJobMap.set(r.jobId, { jobId: r.jobId, job: r.job, items: [] })
        }
        byJobMap.get(r.jobId).items.push(r)

        if (!byWorkerMap.has(r.workerId)) {
          byWorkerMap.set(r.workerId, { workerId: r.workerId, worker: r.worker, items: [] })
        }
        byWorkerMap.get(r.workerId).items.push(r)
      }

      const byJob = [...byJobMap.values()].map((g) => ({
        jobId: g.jobId,
        job: g.job,
        ...summarizeAttendance(g.items),
      }))
      const byWorker = [...byWorkerMap.values()].map((g) => ({
        workerId: g.workerId,
        worker: g.worker,
        ...summarizeAttendance(g.items),
      }))

      res.status(200).json({ summary, byJob, byWorker })
    }),
  )

  // GET /api/attendance/worker — Worker's personal attendance history + job-wise breakdown
  router.get(
    '/worker',
    requireRole('worker'),
    asyncHandler(async (req, res) => {
      const filter = {
        workerId: new mongoose.Types.ObjectId(req.user.id),
        ...buildDateFilter(req.query),
      }
      if (req.query.jobId && req.query.jobId !== 'all') {
        filter.jobId = assertObjectId(req.query.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      }
      if (req.query.status && ATTENDANCE_STATUSES.includes(req.query.status)) {
        filter.status = req.query.status
      }

      const [records, acceptedApps] = await Promise.all([
        Attendance.find(filter).sort({ workDate: -1, createdAt: -1 }),
        JobApplication.find({ workerId: req.user.id, stage: 'hired' }).sort({ acceptedAt: -1 }),
      ])

      const hydrated = await hydrateAttendanceRecords(records)
      const summary = summarizeAttendance(records)

      const jobIds = [...new Set(acceptedApps.map((a) => String(a.jobId)))]
      const acceptedJobDocs = jobIds.length
        ? await Job.find({ _id: { $in: jobIds } }).select('title category area district employerName wage shift status')
        : []

      const byJobMap = new Map()
      for (const j of acceptedJobDocs) {
        byJobMap.set(String(j._id), {
          jobId: String(j._id),
          job: {
            id: String(j._id),
            title: j.title,
            category: j.category,
            area: j.area,
            district: j.district,
            employerName: j.employerName,
            wage: j.wage,
            shift: j.shift,
            status: j.status,
          },
          items: [],
        })
      }
      for (const r of hydrated) {
        if (!byJobMap.has(r.jobId)) {
          byJobMap.set(r.jobId, { jobId: r.jobId, job: r.job, items: [] })
        }
        byJobMap.get(r.jobId).items.push(r)
      }

      const byJob = [...byJobMap.values()].map((g) => ({
        jobId: g.jobId,
        job: g.job,
        ...summarizeAttendance(g.items),
      }))

      res.status(200).json({
        records: hydrated,
        summary,
        byJob,
      })
    }),
  )

  // GET /api/attendance/job/:jobId — Attendance & accepted roster for a specific job
  router.get(
    '/job/:jobId',
    requireRole('employer', 'admin'),
    asyncHandler(async (req, res) => {
      const jobId = assertObjectId(req.params.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      const jobFilter = req.user.role === 'admin' ? { _id: jobId } : { _id: jobId, employerId: req.user.id }
      const job = await Job.findOne(jobFilter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const dateFilter = buildDateFilter(req.query)
      const [records, acceptedApps] = await Promise.all([
        Attendance.find({ jobId: job._id, ...dateFilter }).sort({ workDate: -1, createdAt: -1 }),
        JobApplication.find({ jobId: job._id, stage: 'hired' }).sort({ acceptedAt: -1 }),
      ])

      const acceptedWorkerIds = acceptedApps.map((a) => a.workerId)
      const [workerUsers, workerProfiles, allJobAttendance] = await Promise.all([
        acceptedWorkerIds.length ? User.find({ _id: { $in: acceptedWorkerIds } }).select('name phone verified') : [],
        acceptedWorkerIds.length
          ? WorkerProfile.find({ userId: { $in: acceptedWorkerIds } }).select('userId workerId primarySkill expectedWage')
          : [],
        Attendance.find({ jobId: job._id }),
      ])

      const userMap = new Map(workerUsers.map((u) => [String(u._id), u]))
      const profileMap = new Map(workerProfiles.map((p) => [String(p.userId), p]))

      const statsByWorker = new Map()
      for (const r of allJobAttendance) {
        const wid = String(r.workerId)
        if (!statsByWorker.has(wid)) statsByWorker.set(wid, [])
        statsByWorker.get(wid).push(r)
      }

      const acceptedWorkers = acceptedApps.map((app) => {
        const wid = String(app.workerId)
        const u = userMap.get(wid)
        const p = profileMap.get(wid)
        const wRecords = statsByWorker.get(wid) || []
        return {
          applicationId: String(app._id),
          workerId: wid,
          workerCode: p?.workerId || '',
          name: u?.name || 'Worker',
          primarySkill: p?.primarySkill || job.category,
          verified: Boolean(u?.verified),
          acceptedAt: app.acceptedAt || app.updatedAt,
          summary: summarizeAttendance(wRecords),
        }
      })

      const hydrated = await hydrateAttendanceRecords(records)
      res.status(200).json({
        job: {
          id: String(job._id),
          title: job.title,
          category: job.category,
          area: job.area,
          district: job.district,
          shift: job.shift,
          wage: job.wage,
          status: job.status,
        },
        acceptedWorkers,
        records: hydrated,
        summary: summarizeAttendance(records),
      })
    }),
  )

  // GET /api/attendance — Generic role-scoped attendance listing
  router.get(
    '/',
    requireRole('worker', 'employer', 'admin'),
    asyncHandler(async (req, res) => {
      const pg = parsePagination(req.query, { defaultLimit: 60, maxLimit: 200 })
      const filter = { ...buildDateFilter(req.query) }

      if (req.user.role === 'worker') {
        filter.workerId = new mongoose.Types.ObjectId(req.user.id)
      } else if (req.user.role === 'employer') {
        filter.employerId = new mongoose.Types.ObjectId(req.user.id)
      } else {
        if (req.query.employerId) filter.employerId = assertObjectId(req.query.employerId, 'NOT_FOUND', 'Employer not found.')
      }

      if (req.query.workerId && req.user.role !== 'worker') {
        filter.workerId = assertObjectId(req.query.workerId, 'WORKER_NOT_FOUND', 'Worker not found.')
      }
      if (req.query.jobId && req.query.jobId !== 'all') {
        filter.jobId = assertObjectId(req.query.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      }
      if (req.query.status && ATTENDANCE_STATUSES.includes(req.query.status)) {
        filter.status = req.query.status
      }

      const [docs, total, allForSummary] = await Promise.all([
        Attendance.find(filter).sort({ workDate: -1, createdAt: -1 }).skip(pg.skip).limit(pg.limit),
        Attendance.countDocuments(filter),
        Attendance.find(filter).select('status hoursWorked'),
      ])

      const hydrated = await hydrateAttendanceRecords(docs)
      const { items: records, ...meta } = paginated(hydrated, total, pg)
      res.status(200).json({
        records,
        summary: summarizeAttendance(allForSummary),
        ...meta,
      })
    }),
  )

  return router
}

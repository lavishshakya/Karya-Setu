import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { APPLICATION_STAGES, JobApplication } from '../models/JobApplication.js'
import { Job } from '../models/Job.js'
import {
  accumulateStats,
  emptyApplicationStats,
  hydrateApplications,
  normalizeTargetStage,
  transitionApplicationStage,
} from '../services/applicationService.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { assertObjectId, paginated, parsePagination, searchRegex } from '../utils/query.js'

const statusUpdateSchema = z
  .object({
    status: z.enum(['pending', 'applied', 'viewed', 'shortlisted', 'accepted', 'hired', 'rejected']),
    remark: z.string().trim().max(500).optional().default(''),
  })
  .strict()

const EMPLOYER_MANAGEABLE_STAGES = new Set(['applied', 'viewed', 'shortlisted', 'hired', 'rejected'])

function buildStatusFilter(statusParam) {
  if (!statusParam || statusParam === 'all') return null
  const parts = String(statusParam)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  const stages = new Set()
  for (const p of parts) {
    if (p === 'pending' || p === 'new') {
      stages.add('applied')
      stages.add('viewed')
    } else if (p === 'accepted') {
      stages.add('hired')
    } else if (APPLICATION_STAGES.includes(p)) {
      stages.add(p)
    }
  }
  if (!stages.size) return null
  return { $in: [...stages] }
}

export function createApplicationRouter(_config, { authenticate, requireRole, requireActiveAccount }) {
  const router = Router()
  router.use(authenticate)

  // GET /api/applications/stats — Employer (or admin) application stats overall and per job
  router.get(
    '/stats',
    requireRole('employer', 'admin'),
    asyncHandler(async (req, res) => {
      const match = req.user.role === 'employer' ? { employerId: new mongoose.Types.ObjectId(req.user.id) } : {}
      if (req.query.jobId) {
        match.jobId = assertObjectId(req.query.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      }

      const [overallRows, byJobRows] = await Promise.all([
        JobApplication.aggregate([
          { $match: match },
          { $group: { _id: '$stage', count: { $sum: 1 } } },
        ]),
        JobApplication.aggregate([
          { $match: match },
          { $group: { _id: { jobId: '$jobId', stage: '$stage' }, count: { $sum: 1 } } },
        ]),
      ])

      const byJob = {}
      for (const row of byJobRows) {
        const jid = String(row._id.jobId)
        if (!byJob[jid]) byJob[jid] = emptyApplicationStats()
        const stage = row._id.stage
        byJob[jid].total += row.count
        if (stage === 'applied' || stage === 'viewed') byJob[jid].pending += row.count
        else if (stage === 'shortlisted') byJob[jid].shortlisted += row.count
        else if (stage === 'hired') byJob[jid].accepted += row.count
        else if (stage === 'rejected') byJob[jid].rejected += row.count
        else if (stage === 'withdrawn') byJob[jid].withdrawn += row.count
      }

      res.status(200).json({
        stats: accumulateStats(overallRows),
        byJob,
      })
    }),
  )

  // GET /api/applications — Role-scoped application list
  router.get(
    '/',
    requireRole('worker', 'employer', 'admin'),
    asyncHandler(async (req, res) => {
      const pg = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 })
      const filter = {}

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

      const stageFilter = buildStatusFilter(req.query.status || req.query.stage)
      if (stageFilter) {
        filter.stage = stageFilter
      } else if (req.user.role === 'employer' && req.query.includeWithdrawn !== 'true') {
        filter.stage = { $ne: 'withdrawn' }
      }

      const baseScope =
        req.user.role === 'worker'
          ? { workerId: new mongoose.Types.ObjectId(req.user.id) }
          : req.user.role === 'employer'
            ? { employerId: new mongoose.Types.ObjectId(req.user.id) }
            : {}

      const [docs, statRows] = await Promise.all([
        JobApplication.find(filter).sort({ createdAt: -1 }),
        JobApplication.aggregate([{ $match: baseScope }, { $group: { _id: '$stage', count: { $sum: 1 } } }]),
      ])

      let hydrated = await hydrateApplications(docs, {
        includeWorker: req.user.role !== 'worker',
        includeEmployer: req.user.role === 'worker',
      })

      const rx = searchRegex(req.query.q)
      if (rx) {
        hydrated = hydrated.filter((a) => {
          const hay = [
            a.job?.title,
            a.job?.area,
            a.job?.category,
            a.job?.employer?.name,
            a.worker?.name,
            a.worker?.primarySkill,
            a.worker?.area,
            a.worker?.workerId,
          ]
            .filter(Boolean)
            .join(' ')
          return rx.test(hay)
        })
      }

      const total = hydrated.length
      const pageItems = hydrated.slice(pg.skip, pg.skip + pg.limit)
      const { items: applications, ...meta } = paginated(pageItems, total, pg)

      res.status(200).json({
        applications,
        stats: accumulateStats(statRows),
        ...meta,
      })
    }),
  )

  // GET /api/applications/job/:jobId — Applicants & stats for a specific employer job
  router.get(
    '/job/:jobId',
    requireRole('employer', 'admin'),
    asyncHandler(async (req, res) => {
      const jobId = assertObjectId(req.params.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      const jobFilter = req.user.role === 'admin' ? { _id: jobId } : { _id: jobId, employerId: req.user.id }
      const job = await Job.findOne(jobFilter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const stageFilter = buildStatusFilter(req.query.status || req.query.stage)
      const appFilter = {
        jobId: job._id,
        ...(stageFilter ? { stage: stageFilter } : req.query.includeWithdrawn === 'true' ? {} : { stage: { $ne: 'withdrawn' } }),
      }

      const [docs, statRows] = await Promise.all([
        JobApplication.find(appFilter).sort({ matchScore: -1, createdAt: -1 }),
        JobApplication.aggregate([{ $match: { jobId: job._id } }, { $group: { _id: '$stage', count: { $sum: 1 } } }]),
      ])

      const applications = await hydrateApplications(docs, { includeWorker: true })
      res.status(200).json({
        applications,
        stats: accumulateStats(statRows),
      })
    }),
  )

  // GET /api/applications/:id — Single application detail with profile & job info
  router.get(
    '/:id',
    requireRole('worker', 'employer', 'admin'),
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'APPLICATION_NOT_FOUND', 'Application not found.')
      const app = await JobApplication.findById(id)
      if (!app) throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.')

      const isWorkerOwner = req.user.role === 'worker' && String(app.workerId) === req.user.id
      const isEmployerOwner = req.user.role === 'employer' && String(app.employerId) === req.user.id
      if (req.user.role !== 'admin' && !isWorkerOwner && !isEmployerOwner) {
        throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.')
      }

      const [hydrated] = await hydrateApplications([app], {
        includeWorker: req.user.role !== 'worker',
        includeEmployer: true,
      })

      res.status(200).json({ application: hydrated })
    }),
  )

  // PATCH /api/applications/:id/status — Employer/Admin updates application status (shortlist / accept / reject)
  router.patch(
    '/:id/status',
    requireRole('employer', 'admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'APPLICATION_NOT_FOUND', 'Application not found.')
      const data = statusUpdateSchema.parse(req.body)
      const nextStage = normalizeTargetStage(data.status)
      if (!nextStage || !EMPLOYER_MANAGEABLE_STAGES.has(nextStage)) {
        throw new AppError(422, 'INVALID_STATUS', 'Invalid application status.')
      }

      const filter = req.user.role === 'admin' ? { _id: id } : { _id: id, employerId: req.user.id }
      const app = await JobApplication.findOne(filter)
      if (!app) throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.')

      await transitionApplicationStage({
        application: app,
        nextStage,
        actor: req.user,
        remark: data.remark,
      })

      const [hydrated] = await hydrateApplications([app], { includeWorker: true })
      res.status(200).json({ application: hydrated })
    }),
  )

  // Convenience endpoints: shortlist / accept / reject
  for (const [action, targetStage] of [
    ['shortlist', 'shortlisted'],
    ['accept', 'hired'],
    ['reject', 'rejected'],
  ]) {
    router.post(
      `/:id/${action}`,
      requireRole('employer', 'admin'),
      requireActiveAccount,
      asyncHandler(async (req, res) => {
        const id = assertObjectId(req.params.id, 'APPLICATION_NOT_FOUND', 'Application not found.')
        const remark = typeof req.body?.remark === 'string' ? req.body.remark.trim().slice(0, 500) : ''
        const filter = req.user.role === 'admin' ? { _id: id } : { _id: id, employerId: req.user.id }
        const app = await JobApplication.findOne(filter)
        if (!app) throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.')

        await transitionApplicationStage({
          application: app,
          nextStage: targetStage,
          actor: req.user,
          remark,
        })

        const [hydrated] = await hydrateApplications([app], { includeWorker: true })
        res.status(200).json({ application: hydrated })
      }),
    )
  }

  // PATCH /api/applications/:id/withdraw — Worker withdraws own application
  router.patch(
    '/:id/withdraw',
    requireRole('worker'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'APPLICATION_NOT_FOUND', 'Application not found.')
      const app = await JobApplication.findOne({ _id: id, workerId: req.user.id })
      if (!app) throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.')

      if (app.stage === 'withdrawn') {
        throw new AppError(409, 'ALREADY_WITHDRAWN', 'Application has already been withdrawn.')
      }
      if (app.stage === 'hired' || app.stage === 'rejected') {
        throw new AppError(409, 'CANNOT_WITHDRAW', 'Accepted or rejected applications cannot be withdrawn.')
      }

      const now = new Date()
      app.stage = 'withdrawn'
      app.withdrawnAt = now
      app.statusHistory.push({ stage: 'withdrawn', at: now, byId: req.user.id, byRole: 'worker', remark: 'Withdrawn by worker' })
      await app.save()
      await Job.updateOne({ _id: app.jobId, applicantsCount: { $gt: 0 } }, { $inc: { applicantsCount: -1 } })

      const [hydrated] = await hydrateApplications([app], { includeEmployer: true })
      res.status(200).json({ withdrawn: true, application: hydrated })
    }),
  )

  return router
}

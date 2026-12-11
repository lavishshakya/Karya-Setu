import { Router } from 'express'
import mongoose from 'mongoose'
import { z } from 'zod'
import { logActivity } from '../models/ActivityLog.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { JOB_CATEGORIES, JOB_STATUSES, JOB_TYPES, Job } from '../models/Job.js'
import { JobApplication } from '../models/JobApplication.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import {
  accumulateStats,
  hydrateApplications,
  serializeApplication,
  statusInfoFor,
} from '../services/applicationService.js'
import {
  assessJobPosting,
  coordsToLatLng,
  extractSearchTokens,
  haversineKm,
  parseExperienceYears,
  scoreJobForWorker,
  serializeJob,
} from '../services/jobIntelligence.js'
import { rankJobsWithRlFallback, recordRlEvent } from '../services/rlService.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { assertObjectId, escapeRegex, paginated, parsePagination, searchRegex } from '../utils/query.js'

const locationInputSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
})

const jobBaseFields = {
  title: z.string().trim().min(6, 'Job title must be at least 6 characters.').max(140),
  category: z.enum(JOB_CATEGORIES),
  jobType: z.enum(JOB_TYPES),
  description: z.string().trim().min(15, 'Description must be at least 15 characters.').max(3000),
  area: z.string().trim().min(2, 'Area or locality is required.').max(120),
  district: z.string().trim().min(2, 'District is required.').max(80),
  location: locationInputSchema,
  wage: z.coerce.number().int('Daily wage must be a whole number.').min(100, 'Daily wage must be at least ₹100.').max(100000),
  duration: z.string().trim().min(1).max(60),
  shift: z.string().trim().min(1).max(60),
  startDate: z.coerce.date().optional(),
  workersNeeded: z.coerce.number().int().min(1, 'At least 1 worker is required.').max(500),
  skills: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  experience: z.string().trim().max(60),
  perks: z.array(z.string().trim().min(1).max(80)).max(15),
  urgent: z.boolean(),
}

const createJobSchema = z
  .object({
    ...jobBaseFields,
    jobType: jobBaseFields.jobType.default('daily'),
    district: jobBaseFields.district.default('Jaipur'),
    duration: jobBaseFields.duration.default('1 month'),
    shift: jobBaseFields.shift.default('8 AM – 6 PM'),
    workersNeeded: jobBaseFields.workersNeeded.default(1),
    experience: jobBaseFields.experience.default('Any'),
    perks: jobBaseFields.perks.default([]),
    urgent: jobBaseFields.urgent.default(false),
    status: z.enum(['active', 'draft']).default('active'),
  })
  .strict()

const updateJobSchema = z
  .object({
    ...jobBaseFields,
    status: z.enum(JOB_STATUSES),
    hired: z.coerce.number().int().min(0).max(500),
  })
  .partial()
  .strict()

function parseCoords(query) {
  if (query.lat === undefined || query.lng === undefined || query.lat === '' || query.lng === '') return null
  const lat = Number(query.lat)
  const lng = Number(query.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new AppError(422, 'INVALID_COORDINATES', 'Provide valid latitude and longitude values.')
  }
  return { lat, lng }
}

function buildPublicFilter(query) {
  const filter = { status: 'active' }

  if (query.category && query.category !== 'all' && query.category !== 'All') {
    const cats = String(query.category)
      .split(',')
      .map((s) => s.trim())
      .filter((s) => JOB_CATEGORIES.includes(s))
    if (cats.length === 1) filter.category = cats[0]
    else if (cats.length > 1) filter.category = { $in: cats }
  }

  if (query.jobType && query.jobType !== 'all') {
    const types = String(query.jobType)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => JOB_TYPES.includes(s))
    if (types.length === 1) filter.jobType = types[0]
    else if (types.length > 1) filter.jobType = { $in: types }
  }

  if (query.district && query.district !== 'all') {
    const rx = searchRegex(query.district)
    if (rx) filter.district = rx
  }

  if (query.location) {
    const rx = searchRegex(query.location)
    if (rx) {
      filter.$and = [...(filter.$and || []), { $or: [{ area: rx }, { district: rx }] }]
    }
  }

  if (query.shift && query.shift !== 'all') {
    const s = String(query.shift).trim().toLowerCase()
    if (s === 'day') {
      filter.shift = { $not: /night/i }
    } else if (s === 'night') {
      filter.shift = /night/i
    } else {
      const rx = searchRegex(s)
      if (rx) filter.shift = rx
    }
  }

  const minWage = query.minWage !== undefined && query.minWage !== '' ? Number(query.minWage) : null
  const maxWage = query.maxWage !== undefined && query.maxWage !== '' ? Number(query.maxWage) : null
  if (Number.isFinite(minWage) || Number.isFinite(maxWage)) {
    filter.wage = {
      ...(Number.isFinite(minWage) ? { $gte: minWage } : {}),
      ...(Number.isFinite(maxWage) ? { $lte: maxWage } : {}),
    }
  }

  if (query.skills) {
    const skillList = String(query.skills)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 15)
    if (skillList.length) {
      const skillRegexes = skillList.map((s) => new RegExp(`^${escapeRegex(s)}$`, 'i'))
      filter.$and = [
        ...(filter.$and || []),
        { $or: [{ skills: { $in: skillRegexes } }, { category: { $in: skillRegexes } }] },
      ]
    }
  }

  if (query.verifiedOnly === 'true') {
    filter.employerVerified = true
  }

  if (query.urgent === 'true') {
    filter.urgent = true
  }

  if (query.includeFlagged !== 'true') {
    filter['fraud.level'] = { $ne: 'high' }
  }

  if (query.q) {
    const tokens = extractSearchTokens(query.q)
    if (tokens.length) {
      const tokenClauses = tokens.map((tok) => {
        const rx = new RegExp(escapeRegex(tok), 'i')
        return {
          $or: [
            { title: rx },
            { description: rx },
            { category: rx },
            { area: rx },
            { district: rx },
            { employerName: rx },
            { skills: rx },
          ],
        }
      })
      filter.$and = [...(filter.$and || []), ...tokenClauses]
    }
  }

  return filter
}

async function getWorkerContext(req) {
  if (req.user.role !== 'worker') return { workerProfile: null, appliedSet: new Set() }
  const [workerProfile, apps] = await Promise.all([
    WorkerProfile.findOne({ userId: req.user.id }),
    JobApplication.find({ workerId: req.user.id, stage: { $ne: 'withdrawn' } }).select('jobId'),
  ])
  return {
    workerProfile,
    appliedSet: new Set(apps.map((a) => String(a.jobId))),
  }
}

export function createJobRouter(config, { authenticate, requireRole, requireActiveAccount }) {
  const router = Router()
  router.use(authenticate)

  // GET /api/jobs — Browse, search & filter available jobs
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const pg = parsePagination(req.query, { defaultLimit: 30, maxLimit: 100 })
      const coords = parseCoords(req.query)
      const radiusKm = req.query.radiusKm ? Math.min(200, Math.max(1, Number(req.query.radiusKm) || 20)) : null
      const sort = String(req.query.sort || 'newest')

      const baseFilter = buildPublicFilter(req.query)
      if (req.query.openOnly !== 'false') {
        baseFilter.$expr = { $lt: ['$hired', '$workersNeeded'] }
      }

      const flaggedFilter = { ...baseFilter }
      delete flaggedFilter['fraud.level']
      flaggedFilter['fraud.level'] = 'high'

      const [{ workerProfile, appliedSet }, flaggedCount] = await Promise.all([
        getWorkerContext(req),
        Job.countDocuments(flaggedFilter),
      ])

      const origin = coords || coordsToLatLng(workerProfile?.location)

      // When distance filtering/sorting or AI match sorting is requested, score/compute in memory after matching DB filter.
      if (sort === 'match' || sort === 'nearest' || (coords && radiusKm)) {
        const docs = await Job.find(baseFilter).sort({ postedAt: -1 }).limit(300)
        let enriched = docs.map((job) => {
          const jobCoords = coordsToLatLng(job.location)
          const distanceKm = origin && jobCoords ? Math.round(haversineKm(origin, jobCoords) * 10) / 10 : undefined
          const match = workerProfile ? scoreJobForWorker(workerProfile, job, origin) : undefined
          return { job, distanceKm, match }
        })

        if (coords && radiusKm) {
          enriched = enriched.filter((item) => typeof item.distanceKm === 'number' && item.distanceKm <= radiusKm)
        }

        if (sort === 'nearest') {
          enriched.sort(
            (a, b) => (a.distanceKm ?? Number.MAX_SAFE_INTEGER) - (b.distanceKm ?? Number.MAX_SAFE_INTEGER),
          )
        } else if (sort === 'match' && workerProfile) {
          enriched.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0))
        } else if (sort === 'wage_desc') {
          enriched.sort((a, b) => b.job.wage - a.job.wage)
        } else if (sort === 'wage_asc') {
          enriched.sort((a, b) => a.job.wage - b.job.wage)
        }

        const total = enriched.length
        const pageItems = enriched.slice(pg.skip, pg.skip + pg.limit).map(({ job, distanceKm, match }) =>
          serializeJob(job, {
            distanceKm,
            match,
            hasApplied: req.user.role === 'worker' ? appliedSet.has(String(job._id)) : undefined,
          }),
        )
        const { items: jobs, ...meta } = paginated(pageItems, total, pg)
        return res.status(200).json({ jobs, flaggedCount, ...meta })
      }

      const sortSpec =
        sort === 'wage_desc'
          ? { wage: -1, postedAt: -1 }
          : sort === 'wage_asc'
            ? { wage: 1, postedAt: -1 }
            : { postedAt: -1, createdAt: -1 }

      const [docs, total] = await Promise.all([
        Job.find(baseFilter).sort(sortSpec).skip(pg.skip).limit(pg.limit),
        Job.countDocuments(baseFilter),
      ])

      const serialized = docs.map((job) => {
        const jobCoords = coordsToLatLng(job.location)
        const distanceKm = origin && jobCoords ? Math.round(haversineKm(origin, jobCoords) * 10) / 10 : undefined
        const match = workerProfile ? scoreJobForWorker(workerProfile, job, origin) : undefined
        return serializeJob(job, {
          distanceKm,
          match,
          hasApplied: req.user.role === 'worker' ? appliedSet.has(String(job._id)) : undefined,
        })
      })

      const { items: jobs, ...meta } = paginated(serialized, total, pg)
      res.status(200).json({ jobs, flaggedCount, ...meta })
    }),
  )

  // GET /api/jobs/nearby — Geolocation query using MongoDB $geoNear on 2dsphere index
  router.get(
    '/nearby',
    asyncHandler(async (req, res) => {
      const pg = parsePagination(req.query, { defaultLimit: 30, maxLimit: 100 })
      const radiusKm = Math.min(200, Math.max(1, Number(req.query.radiusKm) || 20))
      const queryCoords = parseCoords(req.query)
      const { workerProfile, appliedSet } = await getWorkerContext(req)
      const origin = queryCoords || coordsToLatLng(workerProfile?.location)

      if (!origin) {
        throw new AppError(
          422,
          'LOCATION_REQUIRED',
          'Provide lat/lng coordinates or save your location in your profile to find nearby jobs.',
        )
      }

      const matchQuery = buildPublicFilter(req.query)
      const flaggedQuery = { ...matchQuery }
      delete flaggedQuery['fraud.level']
      flaggedQuery['fraud.level'] = 'high'

      const pipeline = [
        {
          $geoNear: {
            near: { type: 'Point', coordinates: [origin.lng, origin.lat] },
            distanceField: 'distanceMeters',
            maxDistance: radiusKm * 1000,
            spherical: true,
            query: matchQuery,
          },
        },
      ]

      if (req.query.openOnly !== 'false') {
        pipeline.push({ $match: { $expr: { $lt: ['$hired', '$workersNeeded'] } } })
      }

      const [docs, flaggedDocs] = await Promise.all([
        Job.aggregate([...pipeline, { $skip: pg.skip }, { $limit: pg.limit }]),
        Job.aggregate([
          {
            $geoNear: {
              near: { type: 'Point', coordinates: [origin.lng, origin.lat] },
              distanceField: 'distanceMeters',
              maxDistance: radiusKm * 1000,
              spherical: true,
              query: flaggedQuery,
            },
          },
          ...(req.query.openOnly !== 'false' ? [{ $match: { $expr: { $lt: ['$hired', '$workersNeeded'] } } }] : []),
          { $count: 'count' },
        ]),
      ])

      const totalCountRes = await Job.aggregate([...pipeline, { $count: 'count' }])
      const total = totalCountRes[0]?.count ?? 0
      const flaggedCount = flaggedDocs[0]?.count ?? 0

      const serialized = docs.map((job) => {
        const distanceKm = Math.round((job.distanceMeters / 1000) * 10) / 10
        const match = workerProfile ? scoreJobForWorker(workerProfile, job, origin) : undefined
        return serializeJob(job, {
          distanceKm,
          match,
          hasApplied: req.user.role === 'worker' ? appliedSet.has(String(job._id)) : undefined,
        })
      })

      const { items: jobs, ...meta } = paginated(serialized, total, pg)
      res.status(200).json({ jobs, origin, radiusKm, flaggedCount, ...meta })
    }),
  )

  // GET /api/jobs/recommended — Personalized RL recommendations with automatic rule-based fallback
  router.get(
    '/recommended',
    requireRole('worker'),
    asyncHandler(async (req, res) => {
      const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20))
      const excludeApplied = req.query.excludeApplied === 'true'
      const requestedPolicy = typeof req.query.policy === 'string' && req.query.policy.trim() ? req.query.policy.trim() : 'double_dqn'
      const queryCoords = parseCoords(req.query)

      const [{ workerProfile, appliedSet }, activeDocs] = await Promise.all([
        getWorkerContext(req),
        Job.find({
          status: 'active',
          'fraud.level': { $ne: 'high' },
          $expr: { $lt: ['$hired', '$workersNeeded'] },
        }).sort({ postedAt: -1 }),
      ])

      const profile = workerProfile || {
        primarySkill: 'Mason',
        skills: [],
        experience: 0,
        expectedWage: 600,
        district: req.user.district || 'Jaipur',
        availability: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], shift: 'flexible', radiusKm: 25 },
      }
      const origin = queryCoords || coordsToLatLng(profile.location)

      const eligibleDocs = activeDocs.filter((job) => !excludeApplied || !appliedSet.has(String(job._id)))
      const { ranked, meta: recommendationMeta } =
        requestedPolicy === 'rule_based'
          ? {
              ranked: eligibleDocs
                .map((job) => {
                  const match = scoreJobForWorker(profile, job, origin)
                  return {
                    job,
                    match,
                    distanceKm: match.distance !== null ? Math.round(match.distance * 10) / 10 : undefined,
                  }
                })
                .sort((a, b) => b.match.score - a.match.score),
              meta: { engine: 'rule_based', rlUsed: false, fallbackReason: 'requested_rule_based' },
            }
          : await rankJobsWithRlFallback({
              config,
              workerUserId: req.user.id,
              profile,
              origin,
              eligibleDocs,
              modelName: requestedPolicy,
            })

      const jobs = ranked.slice(0, limit).map(({ job, match, distanceKm }) =>
        serializeJob(job, {
          distanceKm,
          match,
          hasApplied: appliedSet.has(String(job._id)),
        }),
      )

      res.status(200).json({
        jobs,
        total: ranked.length,
        recommendationMeta,
        profileUsed: {
          primarySkill: profile.primarySkill,
          skillsCount: (profile.skills || []).length,
          experience: profile.experience ?? 0,
          expectedWage: profile.expectedWage ?? 600,
          shift: profile.availability?.shift || 'flexible',
          radiusKm: profile.availability?.radiusKm || 15,
          hasLocation: Boolean(origin),
        },
      })
    }),
  )

  // GET /api/jobs/mine — Employer's own listings
  router.get(
    '/mine',
    requireRole('employer'),
    asyncHandler(async (req, res) => {
      const pg = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 })
      const baseScope = { employerId: new mongoose.Types.ObjectId(req.user.id) }
      const filter = { ...baseScope }

      if (req.query.status && req.query.status !== 'all' && JOB_STATUSES.includes(req.query.status)) {
        filter.status = req.query.status
      }
      if (req.query.category && req.query.category !== 'all' && JOB_CATEGORIES.includes(req.query.category)) {
        filter.category = req.query.category
      }
      if (req.query.jobType && req.query.jobType !== 'all' && JOB_TYPES.includes(req.query.jobType)) {
        filter.jobType = req.query.jobType
      }
      const rx = searchRegex(req.query.q)
      if (rx) {
        filter.$or = [{ title: rx }, { area: rx }, { district: rx }, { category: rx }]
      }

      const [docs, total, countRows] = await Promise.all([
        Job.find(filter).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.limit),
        Job.countDocuments(filter),
        Job.aggregate([
          { $match: baseScope },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]),
      ])

      const counts = { active: 0, draft: 0, closed: 0 }
      for (const r of countRows) {
        if (r._id in counts) counts[r._id] = r.count
      }

      const { items: jobs, ...meta } = paginated(
        docs.map((j) => serializeJob(j)),
        total,
        pg,
      )
      res.status(200).json({ jobs, counts, ...meta })
    }),
  )

  // GET /api/jobs/applications/mine — Worker's submitted job applications
  router.get(
    '/applications/mine',
    requireRole('worker'),
    asyncHandler(async (req, res) => {
      const apps = await JobApplication.find({ workerId: req.user.id }).sort({ createdAt: -1 })
      const hydrated = await hydrateApplications(apps, { includeEmployer: true })
      res.status(200).json({
        applications: hydrated,
        appliedJobIds: apps.filter((a) => a.stage !== 'withdrawn').map((a) => String(a.jobId)),
      })
    }),
  )

  // GET /api/jobs/:id/applicants — Employer/Admin retrieves applicants for a specific job
  router.get(
    '/:id/applicants',
    requireRole('employer', 'admin'),
    asyncHandler(async (req, res) => {
      const jobId = assertObjectId(req.params.id, 'JOB_NOT_FOUND', 'Job not found.')
      const jobFilter = req.user.role === 'admin' ? { _id: jobId } : { _id: jobId, employerId: req.user.id }
      const job = await Job.findOne(jobFilter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const [docs, statRows] = await Promise.all([
        JobApplication.find({ jobId: job._id, stage: { $ne: 'withdrawn' } }).sort({ matchScore: -1, createdAt: -1 }),
        JobApplication.aggregate([{ $match: { jobId: job._id } }, { $group: { _id: '$stage', count: { $sum: 1 } } }]),
      ])

      const applications = await hydrateApplications(docs, { includeWorker: true })
      res.status(200).json({
        applications,
        stats: accumulateStats(statRows),
      })
    }),
  )

  // GET /api/jobs/:id — Single job detail
  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'JOB_NOT_FOUND', 'Job not found.')
      const job = await Job.findById(id)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const isOwnerOrAdmin = req.user.role === 'admin' || String(job.employerId) === req.user.id
      if (job.status !== 'active' && !isOwnerOrAdmin) {
        throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')
      }

      const { workerProfile, appliedSet } = await getWorkerContext(req)
      const match = workerProfile ? scoreJobForWorker(workerProfile, job) : undefined
      const distanceKm = match?.distance !== null && match?.distance !== undefined ? Math.round(match.distance * 10) / 10 : undefined

      res.status(200).json({
        job: serializeJob(job, {
          distanceKm,
          match,
          hasApplied: req.user.role === 'worker' ? appliedSet.has(String(job._id)) : undefined,
        }),
      })
    }),
  )

  // POST /api/jobs — Create a new job listing
  router.post(
    '/',
    requireRole('employer'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const data = createJobSchema.parse(req.body)

      const [employer, employerProfile] = await Promise.all([
        User.findById(req.user.id),
        EmployerProfile.findOne({ userId: req.user.id }),
      ])

      const employerName = employerProfile?.company || employer?.name || 'Employer'
      const employerVerified = Boolean(employerProfile?.verified || employer?.verified)

      const fraud = assessJobPosting({
        title: data.title,
        description: data.description,
        category: data.category,
        wage: data.wage,
        employerVerified,
      })

      const skills = data.skills?.length ? data.skills : [data.category]
      const job = await Job.create({
        employerId: req.user.id,
        employerName,
        employerVerified,
        employerRating: 4.5,
        title: data.title,
        category: data.category,
        jobType: data.jobType,
        description: data.description,
        area: data.area,
        district: data.district,
        location: { type: 'Point', coordinates: [data.location.lng, data.location.lat] },
        wage: data.wage,
        duration: data.duration,
        shift: data.shift,
        startDate: data.startDate || new Date(),
        workersNeeded: data.workersNeeded,
        skills,
        experience: data.experience,
        experienceYears: parseExperienceYears(data.experience),
        perks: data.perks,
        urgent: data.urgent,
        status: data.status,
        fraud,
        postedAt: new Date(),
      })

      if (job.status === 'active') {
        await logActivity({
          type: 'job',
          action: 'job.created',
          text: `${employerName} posted "${job.title}" in ${job.area}`,
          actor: req.user,
          targetType: 'Job',
          targetId: job._id,
        })
      }

      res.status(201).json({ job: serializeJob(job) })
    }),
  )

  // PATCH /api/jobs/:id — Update an existing job listing
  router.patch(
    '/:id',
    requireRole('employer', 'admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'JOB_NOT_FOUND', 'Job not found.')
      const patch = updateJobSchema.parse(req.body)

      const filter = req.user.role === 'admin' ? { _id: id } : { _id: id, employerId: req.user.id }
      const job = await Job.findOne(filter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const nextWorkersNeeded = patch.workersNeeded ?? job.workersNeeded
      const nextHired = patch.hired ?? job.hired
      if (nextHired > nextWorkersNeeded) {
        throw new AppError(422, 'INVALID_HIRED_COUNT', 'Hired count cannot exceed workers needed.', {
          workersNeeded: 'Workers needed cannot be less than already hired count.',
        })
      }

      const wasDraft = job.status === 'draft'
      if (patch.title !== undefined) job.title = patch.title
      if (patch.category !== undefined) job.category = patch.category
      if (patch.jobType !== undefined) job.jobType = patch.jobType
      if (patch.description !== undefined) job.description = patch.description
      if (patch.area !== undefined) job.area = patch.area
      if (patch.district !== undefined) job.district = patch.district
      if (patch.location !== undefined) {
        job.location = { type: 'Point', coordinates: [patch.location.lng, patch.location.lat] }
      }
      if (patch.wage !== undefined) job.wage = patch.wage
      if (patch.duration !== undefined) job.duration = patch.duration
      if (patch.shift !== undefined) job.shift = patch.shift
      if (patch.startDate !== undefined) job.startDate = patch.startDate
      if (patch.workersNeeded !== undefined) job.workersNeeded = patch.workersNeeded
      if (patch.hired !== undefined) job.hired = patch.hired
      if (patch.skills !== undefined) job.skills = patch.skills.length ? patch.skills : [job.category]
      if (patch.experience !== undefined) {
        job.experience = patch.experience
        job.experienceYears = parseExperienceYears(patch.experience)
      }
      if (patch.perks !== undefined) job.perks = patch.perks
      if (patch.urgent !== undefined) job.urgent = patch.urgent
      if (patch.status !== undefined) {
        job.status = patch.status
        if (wasDraft && patch.status === 'active') job.postedAt = new Date()
        if (patch.status === 'closed') {
          const hiredToComplete = await JobApplication.find({
            jobId: job._id,
            stage: 'hired',
            completedAt: null,
          })
            .select('workerId')
            .lean()
          if (hiredToComplete.length) {
            await JobApplication.updateMany(
              { jobId: job._id, stage: 'hired', completedAt: null },
              { $set: { completedAt: new Date() } },
            )
            await Promise.all(
              hiredToComplete.map((h) =>
                recordRlEvent({
                  workerId: h.workerId,
                  jobId: job._id,
                  eventType: 'completed',
                  policy: 'job_completion',
                  metadata: { category: job.category },
                }).catch(() => {}),
              ),
            )
          }
        } else if (patch.status === 'active') {
          await JobApplication.updateMany(
            { jobId: job._id, stage: 'hired' },
            { $set: { completedAt: null } },
          )
        }
      }

      job.fraud = assessJobPosting({
        title: job.title,
        description: job.description,
        category: job.category,
        wage: job.wage,
        employerVerified: job.employerVerified,
      })

      await job.save()
      res.status(200).json({ job: serializeJob(job) })
    }),
  )

  // DELETE /api/jobs/:id — Delete a job listing
  router.delete(
    '/:id',
    requireRole('employer', 'admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'JOB_NOT_FOUND', 'Job not found.')
      const filter = req.user.role === 'admin' ? { _id: id } : { _id: id, employerId: req.user.id }
      const job = await Job.findOneAndDelete(filter)
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      await JobApplication.deleteMany({ jobId: job._id })
      res.status(200).json({ deleted: true, id: String(job._id) })
    }),
  )

  // POST /api/jobs/:id/apply — Worker applies to a job
  router.post(
    '/:id/apply',
    requireRole('worker'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'JOB_NOT_FOUND', 'Job not found.')
      const job = await Job.findOne({ _id: id, status: 'active' })
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found or no longer active.')

      if (job.hired >= job.workersNeeded) {
        throw new AppError(409, 'JOB_FILLED', 'This job has already filled all openings.')
      }

      const existing = await JobApplication.findOne({ jobId: job._id, workerId: req.user.id })
      if (existing && existing.stage !== 'withdrawn') {
        throw new AppError(409, 'ALREADY_APPLIED', 'You have already applied to this job.')
      }

      const workerProfile = await WorkerProfile.findOne({ userId: req.user.id })
      const match = workerProfile ? scoreJobForWorker(workerProfile, job) : { score: 50 }
      const now = new Date()

      let app
      if (existing && existing.stage === 'withdrawn') {
        existing.stage = 'applied'
        existing.matchScore = match.score
        existing.withdrawnAt = null
        existing.rejectedAt = null
        existing.remarks = ''
        existing.statusHistory.push({
          stage: 'applied',
          at: now,
          byId: req.user.id,
          byRole: 'worker',
          remark: 'Re-applied',
        })
        app = await existing.save()
      } else {
        app = await JobApplication.create({
          jobId: job._id,
          workerId: req.user.id,
          employerId: job.employerId,
          stage: 'applied',
          matchScore: match.score,
          statusHistory: [{ stage: 'applied', at: now, byId: req.user.id, byRole: 'worker', remark: 'Application submitted' }],
        })
      }

      await Job.updateOne({ _id: job._id }, { $inc: { applicantsCount: 1 } })
      await recordRlEvent({
        workerId: req.user.id,
        jobId: job._id,
        eventType: 'applied',
        policy: typeof req.body?.policy === 'string' && req.body.policy.trim() ? req.body.policy.trim().slice(0, 40) : 'recommendation',
        metadata: { category: job.category },
      }).catch(() => {})

      res.status(201).json({
        application: serializeApplication(app, { job: serializeJob(job) }),
      })
    }),
  )

  // DELETE /api/jobs/:id/apply — Worker withdraws application
  router.delete(
    '/:id/apply',
    requireRole('worker'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const id = assertObjectId(req.params.id, 'JOB_NOT_FOUND', 'Job not found.')
      const app = await JobApplication.findOne({ jobId: id, workerId: req.user.id })
      if (!app || app.stage === 'withdrawn') {
        throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.')
      }
      if (app.stage === 'hired' || app.stage === 'rejected') {
        throw new AppError(409, 'CANNOT_WITHDRAW', 'Accepted or rejected applications cannot be withdrawn.')
      }

      const now = new Date()
      app.stage = 'withdrawn'
      app.withdrawnAt = now
      app.statusHistory.push({
        stage: 'withdrawn',
        at: now,
        byId: req.user.id,
        byRole: 'worker',
        remark: `Withdrawn (${statusInfoFor('withdrawn').label})`,
      })
      await app.save()
      await Job.updateOne({ _id: id, applicantsCount: { $gt: 0 } }, { $inc: { applicantsCount: -1 } })
      res.status(200).json({ withdrawn: true, jobId: String(id), application: serializeApplication(app) })
    }),
  )

  return router
}

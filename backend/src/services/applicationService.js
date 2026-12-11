import { EmployerProfile } from '../models/EmployerProfile.js'
import { logActivity } from '../models/ActivityLog.js'
import { Job } from '../models/Job.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { AppError } from '../utils/errors.js'
import { formatDisplayPhone } from '../utils/normalize.js'
import { coordsToLatLng, haversineKm, serializeJob } from './jobIntelligence.js'
import { recordRlEvent } from './rlService.js'

const STAGE_TO_STATUS = {
  applied: { status: 'pending', label: 'Pending' },
  viewed: { status: 'pending', label: 'Pending' },
  shortlisted: { status: 'shortlisted', label: 'Shortlisted' },
  hired: { status: 'accepted', label: 'Accepted' },
  rejected: { status: 'rejected', label: 'Rejected' },
  withdrawn: { status: 'withdrawn', label: 'Withdrawn' },
}

export function normalizeTargetStage(input) {
  const val = String(input || '').trim().toLowerCase()
  if (val === 'pending' || val === 'applied') return 'applied'
  if (val === 'viewed') return 'viewed'
  if (val === 'shortlisted') return 'shortlisted'
  if (val === 'accepted' || val === 'hired') return 'hired'
  if (val === 'rejected') return 'rejected'
  if (val === 'withdrawn') return 'withdrawn'
  return null
}

export function statusInfoFor(stage) {
  return STAGE_TO_STATUS[stage] ?? { status: 'pending', label: 'Pending' }
}

export function emptyApplicationStats() {
  return { total: 0, pending: 0, shortlisted: 0, accepted: 0, rejected: 0, withdrawn: 0 }
}

export function accumulateStats(rows) {
  const stats = emptyApplicationStats()
  for (const row of rows) {
    const count = row.count ?? 0
    stats.total += count
    if (row._id === 'applied' || row._id === 'viewed') stats.pending += count
    else if (row._id === 'shortlisted') stats.shortlisted += count
    else if (row._id === 'hired') stats.accepted += count
    else if (row._id === 'rejected') stats.rejected += count
    else if (row._id === 'withdrawn') stats.withdrawn += count
  }
  return stats
}

export function serializeWorkerApplicant(userDoc, profileDoc) {
  if (!userDoc) return null
  const coords = coordsToLatLng(profileDoc?.location)
  return {
    id: String(userDoc._id),
    workerId: profileDoc?.workerId || '',
    name: userDoc.name,
    phone: formatDisplayPhone(userDoc.phone),
    email: userDoc.email || '',
    district: profileDoc?.district || userDoc.district || 'Jaipur',
    area: profileDoc?.area || '',
    primarySkill: profileDoc?.primarySkill || 'Mason',
    skills: profileDoc?.skills || [],
    experience: profileDoc?.experience ?? 0,
    expectedWage: profileDoc?.expectedWage ?? 600,
    languages: profileDoc?.languages?.length ? profileDoc.languages : ['Hindi'],
    available: profileDoc ? Boolean(profileDoc.available) : true,
    availability: profileDoc?.availability || { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], shift: 'day', radiusKm: 15 },
    about: profileDoc?.about || '',
    certificates: profileDoc?.certificates || [],
    history: profileDoc?.history || [],
    verification: profileDoc?.verification || {
      phone: Boolean(userDoc.phoneVerified),
      aadhaar: Boolean(userDoc.verified),
      skills: false,
      bank: false,
      police: 'none',
    },
    verified: Boolean(userDoc.verified),
    rating: profileDoc?.rating ?? 0,
    reviews: profileDoc?.reviews ?? 0,
    jobsDone: profileDoc?.jobsDone ?? 0,
    ...(coords ? { location: coords } : {}),
  }
}

export function serializeApplication(app, { job = null, worker = null, employer = null, distanceKm = null } = {}) {
  const { status, label } = statusInfoFor(app.stage)
  return {
    id: String(app._id),
    jobId: String(app.jobId),
    workerId: String(app.workerId),
    employerId: String(app.employerId),
    stage: app.stage,
    status,
    statusLabel: label,
    matchScore: app.matchScore ?? 0,
    remarks: app.remarks || '',
    shortlistedAt: app.shortlistedAt || null,
    acceptedAt: app.acceptedAt || null,
    rejectedAt: app.rejectedAt || null,
    withdrawnAt: app.withdrawnAt || null,
    completedAt: app.completedAt || null,
    appliedAt: app.createdAt,
    updatedAt: app.updatedAt,
    statusHistory: (app.statusHistory || []).map((e) => ({
      stage: e.stage,
      status: statusInfoFor(e.stage).status,
      statusLabel: statusInfoFor(e.stage).label,
      at: e.at,
      byRole: e.byRole || 'system',
      remark: e.remark || '',
    })),
    ...(job !== undefined ? { job } : {}),
    ...(worker !== undefined ? { worker } : {}),
    ...(employer !== undefined ? { employer } : {}),
    ...(distanceKm !== null && distanceKm !== undefined ? { distanceKm } : {}),
  }
}

export async function hydrateApplications(apps, { includeWorker = false, includeEmployer = false } = {}) {
  if (!apps.length) return []

  const jobIds = [...new Set(apps.map((a) => String(a.jobId)))]
  const workerIds = includeWorker ? [...new Set(apps.map((a) => String(a.workerId)))] : []
  const employerIds = includeEmployer ? [...new Set(apps.map((a) => String(a.employerId)))] : []

  const [jobDocs, workerUsers, workerProfiles, employerProfiles] = await Promise.all([
    Job.find({ _id: { $in: jobIds } }),
    workerIds.length ? User.find({ _id: { $in: workerIds } }) : [],
    workerIds.length ? WorkerProfile.find({ userId: { $in: workerIds } }) : [],
    employerIds.length ? EmployerProfile.find({ userId: { $in: employerIds } }) : [],
  ])

  const jobMap = new Map(jobDocs.map((j) => [String(j._id), j]))
  const workerUserMap = new Map(workerUsers.map((u) => [String(u._id), u]))
  const workerProfileMap = new Map(workerProfiles.map((p) => [String(p.userId), p]))
  const employerProfileMap = new Map(employerProfiles.map((p) => [String(p.userId), p]))

  return apps.map((app) => {
    const jobDoc = jobMap.get(String(app.jobId))
    const serializedJob = jobDoc ? serializeJob(jobDoc) : null

    let serializedWorker
    let distanceKm = null
    if (includeWorker) {
      const u = workerUserMap.get(String(app.workerId))
      const p = workerProfileMap.get(String(app.workerId))
      serializedWorker = serializeWorkerApplicant(u, p)
      const wCoords = coordsToLatLng(p?.location)
      const jCoords = coordsToLatLng(jobDoc?.location)
      if (wCoords && jCoords) {
        distanceKm = Math.round(haversineKm(wCoords, jCoords) * 10) / 10
      }
    }

    let serializedEmployer
    if (includeEmployer) {
      const ep = employerProfileMap.get(String(app.employerId))
      if (ep) {
        serializedEmployer = {
          id: String(app.employerId),
          company: ep.company,
          businessType: ep.businessType,
          district: ep.district,
          verified: Boolean(ep.verified),
        }
      }
    }

    return serializeApplication(app, {
      job: serializedJob,
      ...(includeWorker ? { worker: serializedWorker, distanceKm } : {}),
      ...(includeEmployer ? { employer: serializedEmployer ?? null } : {}),
    })
  })
}

export async function transitionApplicationStage({ application, nextStage, actor, remark = '' }) {
  if (application.stage === 'withdrawn') {
    throw new AppError(409, 'APPLICATION_WITHDRAWN', 'This application was withdrawn by the worker and cannot be updated.')
  }

  const job = await Job.findById(application.jobId)
  if (!job) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Associated job listing no longer exists.')
  }

  const prevStage = application.stage
  if (prevStage === nextStage && remark === (application.remarks || '')) {
    return { application, job }
  }

  if (nextStage === 'hired' && prevStage !== 'hired') {
    if (job.hired >= job.workersNeeded) {
      throw new AppError(409, 'JOB_FILLED', 'All openings for this job have already been filled.')
    }
    job.hired += 1
    await job.save()
    application.acceptedAt = application.acceptedAt || new Date()
    application.completedAt = job.status === 'closed' ? new Date() : null
  } else if (prevStage === 'hired' && nextStage !== 'hired') {
    if (job.hired > 0) {
      job.hired -= 1
      await job.save()
    }
    application.completedAt = null
  }

  const now = new Date()
  if (nextStage === 'shortlisted') application.shortlistedAt = application.shortlistedAt || now
  if (nextStage === 'rejected') application.rejectedAt = now

  application.stage = nextStage
  if (remark !== undefined) application.remarks = remark
  application.reviewedBy = actor.id
  application.statusHistory.push({
    stage: nextStage,
    at: now,
    byId: actor.id,
    byRole: actor.role,
    remark: remark || '',
  })

  await application.save()

  if (nextStage === 'hired' || nextStage === 'rejected') {
    await recordRlEvent({
      workerId: application.workerId,
      jobId: job._id,
      eventType: nextStage === 'hired' ? 'accepted' : 'rejected',
      policy: 'employer_review',
      metadata: { category: job.category },
    }).catch(() => {})
  }

  await logActivity({
    type: 'application',
    action: `application.${nextStage}`,
    text: `${actor.role === 'admin' ? 'Admin' : 'Employer'} marked application as ${statusInfoFor(nextStage).label} for "${job.title}"`,
    actor,
    targetType: 'JobApplication',
    targetId: application._id,
  })

  return { application, job }
}

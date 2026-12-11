import { JobApplication } from '../models/JobApplication.js'
import { RL_EVENT_REWARDS, RecommendationEvent } from '../models/RecommendationEvent.js'
import { coordsToLatLng, scoreJobForWorker } from './jobIntelligence.js'

const MUTUALLY_EXCLUSIVE = {
  accepted: ['rejected'],
  rejected: ['accepted', 'completed'],
  completed: ['rejected'],
}

export async function recordRlEvent({
  workerId,
  jobId,
  eventType,
  policy = 'rule_based',
  qValue = null,
  rlScore = null,
  ruleScore = null,
  rankPosition = null,
  metadata = {},
}) {
  if (!workerId || !jobId || !(eventType in RL_EVENT_REWARDS)) return null

  const conflictEvents = MUTUALLY_EXCLUSIVE[eventType]
  if (conflictEvents?.length) {
    const existingConflict = await RecommendationEvent.findOne({
      workerId,
      jobId,
      eventType: { $in: conflictEvents },
    }).lean()
    if (existingConflict) return null
  }

  const reward = RL_EVENT_REWARDS[eventType]
  if (eventType === 'impression') {
    return RecommendationEvent.create({
      workerId,
      jobId,
      eventType,
      policy,
      reward,
      qValue,
      rlScore,
      ruleScore,
      rankPosition,
      isSimulated: false,
      metadata,
    })
  }

  const existing = await RecommendationEvent.findOne({ workerId, jobId, eventType }).lean()
  if (existing) return null

  try {
    const doc = await RecommendationEvent.create({
      workerId,
      jobId,
      eventType,
      policy,
      reward,
      qValue,
      rlScore,
      ruleScore,
      rankPosition,
      isSimulated: false,
      metadata,
    })
    return doc
  } catch (err) {
    // Ignore duplicate key race condition on unique partial index
    if (err?.code === 11000) return null
    throw err
  }
}

export async function buildWorkerRlSession(workerId) {
  const [recentEvents, workerApps] = await Promise.all([
    RecommendationEvent.find({ workerId })
      .sort({ createdAt: -1 })
      .limit(120)
      .populate('jobId', 'category')
      .lean(),
    JobApplication.find({ workerId }).select('stage jobId completedAt').lean(),
  ])

  const appliedJobIds = []
  let acceptedCount = 0
  let rejectedCount = 0
  let completedCount = 0

  for (const app of workerApps) {
    if (app.stage !== 'withdrawn') appliedJobIds.push(String(app.jobId))
    if (app.stage === 'hired') acceptedCount += 1
    if (app.stage === 'rejected') rejectedCount += 1
    if (app.stage === 'hired' && app.completedAt) completedCount += 1
  }

  const viewedJobIds = []
  const dismissedJobIds = []
  const categoryDismissals = {}
  const categoryPositive = {}

  for (const ev of recentEvents) {
    const jid = String(ev.jobId?._id || ev.jobId)
    const cat = ev.jobId?.category || ev.metadata?.category
    if (ev.eventType === 'viewed' || ev.eventType === 'helpful') {
      viewedJobIds.push(jid)
      if (cat) categoryPositive[cat] = (categoryPositive[cat] || 0) + 1
    } else if (ev.eventType === 'dismissed' || ev.eventType === 'rejected') {
      dismissedJobIds.push(jid)
      if (cat) categoryDismissals[cat] = (categoryDismissals[cat] || 0) + 1
    }
  }

  const reviewedTotal = acceptedCount + rejectedCount
  return {
    session: {
      step_index: Math.min(5, recentEvents.length % 5),
      max_steps: 5,
      applied_job_ids: [...new Set(appliedJobIds)],
      viewed_job_ids: [...new Set(viewedJobIds)],
      dismissed_job_ids: [...new Set(dismissedJobIds)],
      category_dismissals: categoryDismissals,
      category_positive: categoryPositive,
    },
    histAcceptRate: reviewedTotal > 0 ? acceptedCount / reviewedTotal : 0.5,
    histCompletionRate: acceptedCount > 0 ? Math.max(0.4, completedCount / acceptedCount) : 0.5,
    dismissedSet: new Set(dismissedJobIds),
  }
}

export async function callRlService(config, path, { method = 'GET', body = null, timeoutMs } = {}) {
  const baseUrl = config?.rlServiceUrl
  if (!baseUrl) {
    const err = new Error('RL service URL is not configured')
    err.code = 'RL_NOT_CONFIGURED'
    throw err
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? config.rlTimeoutMs ?? 1500)
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const err = new Error(`RL service returned ${res.status}: ${text}`)
      err.status = res.status
      throw err
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export async function rankJobsWithRlFallback({
  config,
  workerUserId,
  profile,
  origin,
  eligibleDocs,
  modelName = 'double_dqn',
}) {
  const { session, histAcceptRate, histCompletionRate, dismissedSet } = workerUserId
    ? await buildWorkerRlSession(workerUserId)
    : {
        session: {
          step_index: 0,
          max_steps: 5,
          applied_job_ids: [],
          viewed_job_ids: [],
          dismissed_job_ids: [],
          category_dismissals: {},
          category_positive: {},
        },
        histAcceptRate: 0.5,
        histCompletionRate: 0.5,
        dismissedSet: new Set(),
      }

  const ruleScored = eligibleDocs.map((job) => {
    const match = scoreJobForWorker(profile, job, origin)
    return {
      job,
      match,
      distanceKm: match.distance !== null ? Math.round(match.distance * 10) / 10 : undefined,
    }
  })

  if (!config?.rlServiceUrl || eligibleDocs.length === 0) {
    return {
      ranked: [...ruleScored].sort((a, b) => b.match.score - a.match.score),
      meta: {
        engine: 'rule_based',
        rlUsed: false,
        fallbackReason: config?.rlServiceUrl ? 'no_candidates' : 'rl_service_disabled',
      },
    }
  }

  const workerLat = origin?.lat ?? 26.9124
  const workerLng = origin?.lng ?? 75.7873
  const workerPayload = {
    worker_id: String(workerUserId || profile.workerId || 'worker'),
    primary_skill: profile.primarySkill || 'Mason',
    skills: (profile.skills || []).map((s) => (typeof s === 'string' ? s : s.name)).filter(Boolean),
    experience: Number(profile.experience ?? 0),
    expected_wage: Number(profile.expectedWage ?? 600),
    shift_pref: profile.availability?.shift || 'flexible',
    radius_km: Number(profile.availability?.radiusKm ?? 15),
    lat: workerLat,
    lng: workerLng,
    rating: Number(profile.rating ?? 4.5),
    jobs_done: Number(profile.jobsDone ?? 0),
    hist_accept_rate: histAcceptRate,
    hist_completion_rate: histCompletionRate,
  }

  const candidateMap = new Map()
  const candidatesPayload = ruleScored.map(({ job, distanceKm }) => {
    const jid = String(job._id)
    candidateMap.set(jid, { job, distanceKm })
    const jobCoords = coordsToLatLng(job.location)
    return {
      job_id: jid,
      title: job.title,
      category: job.category || 'Other',
      job_type: job.jobType || 'daily',
      skills: job.skills || [],
      experience_years: Number(job.experienceYears ?? 0),
      wage: Number(job.wage ?? 600),
      shift: job.shift || 'day',
      lat: jobCoords?.lat ?? 26.9124,
      lng: jobCoords?.lng ?? 75.7873,
      employer_verified: Boolean(job.employerVerified),
      employer_rating: Number(job.employerRating ?? 4.5),
      workers_needed: Number(job.workersNeeded ?? 1),
      hired: Number(job.hired ?? 0),
      status: job.status,
      fraud_level: job.fraud?.level || 'low',
      urgent: Boolean(job.urgent),
      ...(distanceKm !== undefined ? { distance_km: distanceKm } : {}),
    }
  })

  try {
    const rlRes = await callRlService(config, '/recommend', {
      method: 'POST',
      body: {
        worker: workerPayload,
        candidates: candidatesPayload,
        session,
        model_name: modelName,
        top_k: eligibleDocs.length,
      },
    })

    if (!rlRes?.rl_ready || !Array.isArray(rlRes?.recommendations) || rlRes.recommendations.length === 0) {
      return {
        ranked: [...ruleScored].sort((a, b) => b.match.score - a.match.score),
        meta: {
          engine: 'rule_based',
          rlUsed: false,
          fallbackReason: rlRes?.rl_ready === false ? 'rl_model_not_trained' : 'empty_rl_output',
        },
      }
    }

    const ruleByJob = new Map(ruleScored.map((item) => [String(item.job._id), item]))
    const ordered = []
    const seen = new Set()

    for (const rec of rlRes.recommendations) {
      const entry = ruleByJob.get(String(rec.job_id))
      // Double-enforce Node eligibility even if RL returned an ID
      if (!entry || seen.has(String(rec.job_id))) continue
      if (entry.job.status !== 'active' || entry.job.fraud?.level === 'high' || entry.job.hired >= entry.job.workersNeeded) {
        continue
      }
      seen.add(String(rec.job_id))
      ordered.push({
        job: entry.job,
        distanceKm: entry.distanceKm,
        match: {
          ...entry.match,
          score: rec.rl_score ?? entry.match.score,
          ruleScore: entry.match.score,
          qValue: rec.q_value,
          policy: rlRes.policy || modelName,
          reasons: Array.isArray(rec.explanations) && rec.explanations.length ? rec.explanations : entry.match.reasons,
          dismissed: dismissedSet.has(String(entry.job._id)),
        },
      })
    }

    // Append any eligible job omitted by RL in rule-based order (unless dismissed)
    for (const item of [...ruleScored].sort((a, b) => b.match.score - a.match.score)) {
      const jid = String(item.job._id)
      if (!seen.has(jid) && !dismissedSet.has(jid)) {
        ordered.push(item)
      }
    }

    return {
      ranked: ordered,
      meta: {
        engine: rlRes.policy || modelName,
        rlUsed: true,
        fallbackReason: null,
        filteredOutByMask: rlRes.filtered_out_count ?? 0,
      },
    }
  } catch (err) {
    return {
      ranked: [...ruleScored].sort((a, b) => b.match.score - a.match.score),
      meta: {
        engine: 'rule_based',
        rlUsed: false,
        fallbackReason: err?.name === 'AbortError' ? 'rl_timeout' : 'rl_service_unavailable',
      },
    }
  }
}

export async function aggregateRealFeedbackSummary() {
  const [eventCounts, rewardSumRows] = await Promise.all([
    RecommendationEvent.aggregate([{ $group: { _id: '$eventType', count: { $sum: 1 } } }]),
    RecommendationEvent.aggregate([
      {
        $group: {
          _id: '$policy',
          events: { $sum: 1 },
          totalReward: { $sum: '$reward' },
        },
      },
    ]),
  ])

  const counts = {
    impression: 0,
    viewed: 0,
    applied: 0,
    accepted: 0,
    completed: 0,
    dismissed: 0,
    rejected: 0,
    helpful: 0,
  }
  for (const row of eventCounts) {
    if (row._id in counts) counts[row._id] = row.count
  }

  return {
    dataSource: 'real_production_interactions',
    isSimulated: false,
    counts,
    ctr: counts.impression > 0 ? Number((counts.viewed / counts.impression).toFixed(4)) : 0,
    applyRate: counts.impression > 0 ? Number((counts.applied / counts.impression).toFixed(4)) : 0,
    byPolicy: rewardSumRows.map((r) => ({
      policy: r._id || 'unknown',
      events: r.events,
      totalReward: r.totalReward,
    })),
  }
}

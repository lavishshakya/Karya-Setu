import { Router } from 'express'
import { z } from 'zod'
import { logActivity } from '../models/ActivityLog.js'
import { Job } from '../models/Job.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { aggregateRealFeedbackSummary, callRlService, recordRlEvent } from '../services/rlService.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { assertObjectId } from '../utils/query.js'

const eventSchema = z
  .object({
    jobId: z.string().trim().min(1),
    eventType: z.enum(['impression', 'viewed', 'dismissed', 'helpful']),
    policy: z.string().trim().max(40).optional().default('double_dqn'),
    qValue: z.number().nullable().optional(),
    rlScore: z.number().nullable().optional(),
    ruleScore: z.number().nullable().optional(),
    rankPosition: z.number().int().min(1).max(100).nullable().optional(),
  })
  .strict()

const trainSchema = z
  .object({
    seed: z.number().int().min(1).max(99999).optional().default(42),
    trainEpisodes: z.number().int().min(100).max(1000).optional().default(450),
    valEpisodes: z.number().int().min(50).max(500).optional().default(100),
    testEpisodes: z.number().int().min(50).max(500).optional().default(150),
  })
  .strict()

const demoCompareSchema = z
  .object({
    worker: z.record(z.string(), z.any()).optional(),
    candidates: z.array(z.record(z.string(), z.any())).max(50).optional(),
    top_k: z.number().int().min(1).max(20).optional().default(6),
  })
  .strict()

export function createRlRouter(config, { authenticate, requireRole, requireActiveAccount }) {
  const router = Router()
  router.use(authenticate)

  // POST /api/rl/events — Worker records view / dismissal / helpful feedback on a recommended job
  router.post(
    '/events',
    requireRole('worker'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      const data = eventSchema.parse(req.body)
      const jobId = assertObjectId(data.jobId, 'JOB_NOT_FOUND', 'Job not found.')
      const job = await Job.findById(jobId).select('_id category status').lean()
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.')

      const saved = await recordRlEvent({
        workerId: req.user.id,
        jobId: job._id,
        eventType: data.eventType,
        policy: data.policy,
        qValue: data.qValue ?? null,
        rlScore: data.rlScore ?? null,
        ruleScore: data.ruleScore ?? null,
        rankPosition: data.rankPosition ?? null,
        metadata: { category: job.category },
      })

      res.status(200).json({
        recorded: Boolean(saved),
        deduplicated: !saved && data.eventType !== 'impression',
        eventType: data.eventType,
        reward: saved?.reward ?? 0,
      })
    }),
  )

  // GET /api/rl/metrics — Admin inspection of Python RL metrics, MDP definition & real interaction stats
  router.get(
    '/metrics',
    requireRole('admin'),
    asyncHandler(async (_req, res) => {
      const realProductionMetrics = await aggregateRealFeedbackSummary()

      let rlEngineMetrics = null
      let rlEngineOnline = false
      let rlError = null
      if (config.rlServiceUrl) {
        try {
          rlEngineMetrics = await callRlService(config, '/metrics', { timeoutMs: 2500 })
          rlEngineOnline = true
        } catch (err) {
          rlError = err?.message || 'Python RL engine unreachable'
        }
      } else {
        rlError = 'RL_SERVICE_URL is not configured'
      }

      res.status(200).json({
        rlEngineOnline,
        rlError,
        rlEngineMetrics,
        realProductionMetrics,
      })
    }),
  )

  // POST /api/rl/demo/compare — Admin interactive demonstration comparing Rule-Based vs Bandit vs RL algorithms
  router.post(
    '/demo/compare',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      if (!config.rlServiceUrl) {
        throw new AppError(503, 'RL_UNAVAILABLE', 'Python RL inference service is not configured.')
      }

      const parsedBody = demoCompareSchema.parse(req.body ?? {})
      let payload = parsedBody
      // Allow quick demo using live database worker + active jobs when custom payload omitted
      if (!parsedBody.worker || !Array.isArray(parsedBody.candidates) || parsedBody.candidates.length === 0) {
        const [workerProfile, jobs] = await Promise.all([
          WorkerProfile.findOne({}).lean(),
          Job.find({ status: 'active' }).limit(10).lean(),
        ])
        payload = {
          worker: {
            worker_id: String(workerProfile?.userId || 'demo-worker'),
            primary_skill: workerProfile?.primarySkill || 'Mason',
            skills: (workerProfile?.skills || ['brickwork', 'plastering']).map((s) =>
              typeof s === 'string' ? s : s.name,
            ),
            experience: Number(workerProfile?.experience ?? 3),
            expected_wage: Number(workerProfile?.expectedWage ?? 650),
            shift_pref: workerProfile?.availability?.shift || 'day',
            radius_km: Number(workerProfile?.availability?.radiusKm ?? 15),
          },
          candidates: jobs.map((j) => ({
            job_id: String(j._id),
            title: j.title,
            category: j.category,
            job_type: j.jobType,
            skills: j.skills || [],
            experience_years: Number(j.experienceYears ?? 0),
            wage: Number(j.wage ?? 600),
            shift: j.shift || 'day',
            employer_verified: Boolean(j.employerVerified),
            employer_rating: Number(j.employerRating ?? 4.5),
            workers_needed: Number(j.workersNeeded ?? 1),
            hired: Number(j.hired ?? 0),
            status: j.status,
            fraud_level: j.fraud?.level || 'low',
            urgent: Boolean(j.urgent),
          })),
          top_k: 6,
        }
      }

      try {
        const result = await callRlService(config, '/demo/compare', {
          method: 'POST',
          body: payload,
          timeoutMs: 3000,
        })
        res.status(200).json(result)
      } catch (err) {
        throw new AppError(502, 'RL_ENGINE_ERROR', `Failed to query RL engine: ${err?.message || 'Unavailable'}`)
      }
    }),
  )

  // POST /api/rl/train — Admin-only endpoint to trigger offline simulated RL retraining
  router.post(
    '/train',
    requireRole('admin'),
    requireActiveAccount,
    asyncHandler(async (req, res) => {
      if (!config.rlServiceUrl) {
        throw new AppError(503, 'RL_UNAVAILABLE', 'Python RL inference service is not configured.')
      }
      const data = trainSchema.parse(req.body ?? {})
      try {
        const result = await callRlService(config, '/train', {
          method: 'POST',
          body: {
            seed: data.seed,
            train_episodes: data.trainEpisodes,
            val_episodes: data.valEpisodes,
            test_episodes: data.testEpisodes,
          },
          timeoutMs: 60000,
        })

        await logActivity({
          type: 'job',
          action: 'rl.retrain',
          text: `Triggered offline RL model retraining (seed=${data.seed}, episodes=${data.trainEpisodes})`,
          actor: req.user,
          targetType: 'RLModel',
        })

        res.status(200).json(result)
      } catch (err) {
        throw new AppError(502, 'RL_TRAIN_FAILED', `RL training call failed: ${err?.message || 'Unavailable'}`)
      }
    }),
  )

  return router
}

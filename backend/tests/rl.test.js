import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
import { Job } from '../src/models/Job.js'
import { JobApplication } from '../src/models/JobApplication.js'
import { RecommendationEvent } from '../src/models/RecommendationEvent.js'
import { WorkerProfile } from '../src/models/WorkerProfile.js'
import { buildWorkerRlSession, recordRlEvent } from '../src/services/rlService.js'
import {
  clearDatabase,
  createEmployerAccount,
  createProvisionedUser,
  createTestHarness,
  createWorkerAccount,
  tokenFor,
} from './helpers.js'

let harness
let app
let tokens
let users

before(async () => {
  harness = await createTestHarness()
  app = harness.app
})

after(async () => {
  await harness.cleanup()
})

beforeEach(async () => {
  await clearDatabase()
  harness.config.rlServiceUrl = ''
  const { config } = harness

  const worker = await createWorkerAccount({
    name: 'Ramesh Kumar',
    phone: '+919829041212',
    workerId: 'KS-RJ-2026-004512',
    config,
  })
  await WorkerProfile.updateOne(
    { userId: worker.user._id },
    {
      $set: {
        primarySkill: 'Mason',
        skills: [
          { name: 'Mason', level: 90 },
          { name: 'Plastering', level: 80 },
        ],
        experience: 4,
        expectedWage: 650,
      },
    },
  )

  const employer = await createEmployerAccount({
    name: 'Suresh Meena',
    phone: '+919829041299',
    company: 'Meena Constructions',
    config,
  })

  const admin = await createProvisionedUser({
    name: 'Admin User',
    phone: '+919829041200',
    password: 'AdminPass@123',
    role: 'admin',
    config,
  })

  users = { worker: worker.user, employer: employer.user, admin }
  tokens = {
    worker: await tokenFor(app, '+919829041212', 'worker strong passphrase'),
    employer: await tokenFor(app, '+919829041299', 'employer strong passphrase'),
    admin: await tokenFor(app, '+919829041200', 'AdminPass@123'),
  }
})

describe('RL Integration, Fallback, Events & RBAC', () => {
  it('falls back gracefully to rule_based when RL service is unavailable and filters ineligible jobs', async () => {
    const activeRes = await request(app)
      .post('/api/jobs')
      .set('Authorization', `Bearer ${tokens.employer}`)
      .send({
        title: 'Mason Plastering Work',
        description: 'Residential brickwork and plastering contract.',
        category: 'Mason',
        jobType: 'daily',
        area: 'Vaishali Nagar',
        district: 'Jaipur',
        location: { lat: 26.9124, lng: 75.7873 },
        wage: 700,
        skills: ['Mason', 'Plastering'],
      })
    assert.equal(activeRes.status, 201)

    await Job.create({
      employerId: users.employer._id,
      employerName: 'Suresh Meena',
      employerVerified: true,
      title: 'Closed Fraud Trap',
      description: 'High wage test closed listing.',
      category: 'Mason',
      jobType: 'daily',
      area: 'Jaipur',
      district: 'Jaipur',
      location: { type: 'Point', coordinates: [75.78, 26.91] },
      wage: 1500,
      workersNeeded: 1,
      hired: 0,
      status: 'closed',
      fraud: { risk: 85, level: 'high', reasons: ['Suspicious wage'] },
    })

    // Point to closed local port to verify non-blocking timeout/connection fallback
    harness.config.rlServiceUrl = 'http://127.0.0.1:59999'
    harness.config.rlTimeoutMs = 300

    const recRes = await request(app)
      .get('/api/jobs/recommended?excludeApplied=true')
      .set('Authorization', `Bearer ${tokens.worker}`)
    assert.equal(recRes.status, 200)
    assert.equal(recRes.body.recommendationMeta.engine, 'rule_based')
    assert.equal(recRes.body.recommendationMeta.rlUsed, false)
    assert.equal(recRes.body.jobs.length, 1)
    assert.equal(recRes.body.jobs[0].title, 'Mason Plastering Work')
  })

  it('uses RL service rankings when healthy and strips out any invalid/ineligible IDs', async () => {
    const j1 = await Job.create({
      employerId: users.employer._id,
      employerName: 'Suresh Meena',
      title: 'Helper Job A',
      description: 'Site loading and support.',
      category: 'Helper',
      wage: 500,
      area: 'Jaipur',
      district: 'Jaipur',
      location: { type: 'Point', coordinates: [75.78, 26.91] },
      status: 'active',
    })
    const j2 = await Job.create({
      employerId: users.employer._id,
      employerName: 'Suresh Meena',
      title: 'Mason Job B',
      description: 'Wall brickwork and masonry.',
      category: 'Mason',
      wage: 720,
      area: 'Jaipur',
      district: 'Jaipur',
      location: { type: 'Point', coordinates: [75.78, 26.91] },
      status: 'active',
    })
    const closedJob = await Job.create({
      employerId: users.employer._id,
      employerName: 'Suresh Meena',
      title: 'Closed Job C',
      description: 'Already completed site.',
      category: 'Mason',
      wage: 900,
      area: 'Jaipur',
      district: 'Jaipur',
      location: { type: 'Point', coordinates: [75.78, 26.91] },
      status: 'closed',
    })

    const mockServer = http.createServer((req, res) => {
      if (req.url === '/recommend') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            policy: 'double_dqn',
            rl_ready: true,
            filtered_out_count: 1,
            recommendations: [
              { job_id: String(closedJob._id), rl_score: 99, q_value: 25, explanations: ['Invalid'] },
              { job_id: String(j1._id), rl_score: 91, q_value: 14.2, explanations: ['Expected completion reward'] },
              { job_id: String(j2._id), rl_score: 84, q_value: 11.1, explanations: ['Primary trade match'] },
            ],
          }),
        )
        return
      }
      res.writeHead(404).end()
    })

    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
    const { port } = mockServer.address()
    harness.config.rlServiceUrl = `http://127.0.0.1:${port}`
    harness.config.rlTimeoutMs = 1000

    try {
      const recRes = await request(app)
        .get('/api/jobs/recommended')
        .set('Authorization', `Bearer ${tokens.worker}`)
      assert.equal(recRes.status, 200)
      assert.equal(recRes.body.recommendationMeta.rlUsed, true)
      assert.equal(recRes.body.recommendationMeta.engine, 'double_dqn')
      const returnedIds = recRes.body.jobs.map((j) => j.id)
      assert.ok(!returnedIds.includes(String(closedJob._id)))
      assert.deepEqual(returnedIds, [String(j1._id), String(j2._id)])
      assert.equal(recRes.body.jobs[0].match.qValue, 14.2)
    } finally {
      mockServer.close()
    }
  })

  it('deduplicates worker RL feedback events and prevents double-counting accepted/rejected', async () => {
    const job = await Job.create({
      employerId: users.employer._id,
      employerName: 'Suresh Meena',
      title: 'Brickwork Site',
      description: 'Residential masonry job.',
      category: 'Mason',
      wage: 700,
      area: 'Jaipur',
      district: 'Jaipur',
      location: { type: 'Point', coordinates: [75.78, 26.91] },
      status: 'active',
    })

    const v1 = await request(app)
      .post('/api/rl/events')
      .set('Authorization', `Bearer ${tokens.worker}`)
      .send({ jobId: String(job._id), eventType: 'viewed', policy: 'double_dqn' })
    assert.equal(v1.status, 200)
    assert.equal(v1.body.recorded, true)
    assert.equal(v1.body.reward, 1)

    const v2 = await request(app)
      .post('/api/rl/events')
      .set('Authorization', `Bearer ${tokens.worker}`)
      .send({ jobId: String(job._id), eventType: 'viewed', policy: 'double_dqn' })
    assert.equal(v2.status, 200)
    assert.equal(v2.body.deduplicated, true)

    await recordRlEvent({ workerId: users.worker._id, jobId: job._id, eventType: 'applied', policy: 'double_dqn' })
    const acc = await recordRlEvent({ workerId: users.worker._id, jobId: job._id, eventType: 'accepted', policy: 'employer_review' })
    const comp = await recordRlEvent({ workerId: users.worker._id, jobId: job._id, eventType: 'completed', policy: 'job_completion' })
    assert.equal(acc.reward, 10)
    assert.equal(comp.reward, 20)

    const conflict = await recordRlEvent({ workerId: users.worker._id, jobId: job._id, eventType: 'rejected', policy: 'employer_review' })
    assert.equal(conflict, null)

    const eventsCount = await RecommendationEvent.countDocuments({ workerId: users.worker._id, jobId: job._id })
    assert.equal(eventsCount, 4)

    await JobApplication.create({
      jobId: job._id,
      workerId: users.worker._id,
      employerId: users.employer._id,
      stage: 'hired',
      completedAt: new Date(),
    })
    const sessSummary = await buildWorkerRlSession(users.worker._id)
    assert.equal(sessSummary.histCompletionRate, 1)
  })

  it('restricts RL metrics, demo compare, and training controls to admin users', async () => {
    const wMetrics = await request(app)
      .get('/api/rl/metrics')
      .set('Authorization', `Bearer ${tokens.worker}`)
    assert.equal(wMetrics.status, 403)

    const eTrain = await request(app)
      .post('/api/rl/train')
      .set('Authorization', `Bearer ${tokens.employer}`)
      .send({ trainEpisodes: 200 })
    assert.equal(eTrain.status, 403)

    const aMetrics = await request(app)
      .get('/api/rl/metrics')
      .set('Authorization', `Bearer ${tokens.admin}`)
    assert.equal(aMetrics.status, 200)
    assert.equal(aMetrics.body.realProductionMetrics.isSimulated, false)
    assert.equal(aMetrics.body.realProductionMetrics.dataSource, 'real_production_interactions')
  })
})

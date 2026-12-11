import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
import { WorkerProfile } from '../src/models/WorkerProfile.js'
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
        experience: 8,
        expectedWage: 750,
        area: 'Mansarovar',
        district: 'Jaipur',
        availability: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], shift: 'day', radiusKm: 15 },
        location: { type: 'Point', coordinates: [75.7568, 26.8701] },
      },
    },
  )

  const workerNoLocation = await createWorkerAccount({
    name: 'Kavita Sharma',
    phone: '+919829041213',
    workerId: 'KS-RJ-2026-004513',
    config,
  })
  await WorkerProfile.updateOne(
    { userId: workerNoLocation.user._id },
    {
      $set: {
        primarySkill: 'Cook',
        skills: [{ name: 'Cook', level: 90 }],
        experience: 5,
        expectedWage: 600,
        availability: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], shift: 'night', radiusKm: 20 },
      },
    },
  )

  const employer = await createEmployerAccount({
    name: 'Anil Sharma',
    phone: '+919414022871',
    company: 'Sharma Constructions',
    config,
  })
  employer.user.verified = true
  await employer.user.save()
  employer.profile.verified = true
  await employer.profile.save()

  const employer2 = await createEmployerAccount({
    name: 'Vikas Jain',
    phone: '+919414022872',
    company: 'Balaji Builders',
    config,
  })

  const admin = await createProvisionedUser({
    name: 'Priya Nair',
    phone: '+919000000001',
    password: 'admin strong passphrase 1',
    role: 'admin',
    config,
  })

  users = {
    worker: worker.user,
    workerNoLocation: workerNoLocation.user,
    employer: employer.user,
    employer2: employer2.user,
    admin,
  }
  tokens = {
    worker: await tokenFor(app, '9829041212', 'worker strong passphrase'),
    workerNoLocation: await tokenFor(app, '9829041213', 'worker strong passphrase'),
    employer: await tokenFor(app, '9414022871', 'employer strong passphrase'),
    employer2: await tokenFor(app, '9414022872', 'employer strong passphrase'),
    admin: await tokenFor(app, '9000000001', 'admin strong passphrase 1'),
  }
})

const as = (role) => ({ Authorization: `Bearer ${tokens[role]}` })

async function postJob(overrides = {}, role = 'employer') {
  return request(app)
    .post('/api/jobs')
    .set(as(role))
    .send({
      title: 'Mason for G+3 residential building',
      category: 'Mason',
      jobType: 'contract',
      description: 'Brickwork, plastering and finishing for a residential building with weekly UPI payment and safety gear.',
      area: 'Malviya Nagar',
      district: 'Jaipur',
      location: { lat: 26.8549, lng: 75.8243 },
      wage: 800,
      duration: '1 month',
      shift: '8 AM – 6 PM',
      workersNeeded: 5,
      skills: ['Mason', 'Plastering'],
      experience: '3+ years',
      perks: ['Weekly payment', 'Safety gear'],
      urgent: false,
      status: 'active',
      ...overrides,
    })
}

describe('Jobs: CRUD, authz, search/filter, nearby geolocation & recommendations', () => {
  it('enforces authentication, role checks, ownership, and input validation on job CRUD', async () => {
    const unauth = await request(app).get('/api/jobs')
    assert.equal(unauth.status, 401)

    const workerCreate = await postJob({}, 'worker')
    assert.equal(workerCreate.status, 403)

    const invalid = await postJob({ title: 'Hi', wage: 50, unknownField: true })
    assert.equal(invalid.status, 422)

    const created = await postJob()
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const job = created.body.job
    assert.equal(job.title, 'Mason for G+3 residential building')
    assert.equal(job.employer.name, 'Sharma Constructions')
    assert.equal(job.employer.verified, true)
    assert.equal(job.fraud.level, 'low')

    // Other employer cannot edit or delete
    const otherPatch = await request(app)
      .patch(`/api/jobs/${job.id}`)
      .set(as('employer2'))
      .send({ wage: 900 })
    assert.equal(otherPatch.status, 404)

    const otherDelete = await request(app).delete(`/api/jobs/${job.id}`).set(as('employer2'))
    assert.equal(otherDelete.status, 404)

    // Owner can update
    const updated = await request(app)
      .patch(`/api/jobs/${job.id}`)
      .set(as('employer'))
      .send({ wage: 850, urgent: true, status: 'closed' })
    assert.equal(updated.status, 200)
    assert.equal(updated.body.job.wage, 850)
    assert.equal(updated.body.job.urgent, true)
    assert.equal(updated.body.job.status, 'closed')
    assert.equal(updated.body.job.jobType, 'contract')
    assert.equal(updated.body.job.workersNeeded, 5)
    assert.deepEqual(updated.body.job.perks, ['Weekly payment', 'Safety gear'])

    // Closed job hidden from workers on GET /api/jobs/:id
    const workerViewClosed = await request(app).get(`/api/jobs/${job.id}`).set(as('worker'))
    assert.equal(workerViewClosed.status, 404)

    // Owner sees it in /api/jobs/mine with status counts
    const mine = await request(app).get('/api/jobs/mine?status=closed').set(as('employer'))
    assert.equal(mine.status, 200)
    assert.equal(mine.body.jobs.length, 1)
    assert.equal(mine.body.counts.closed, 1)

    // Owner can delete
    const del = await request(app).delete(`/api/jobs/${job.id}`).set(as('employer'))
    assert.equal(del.status, 200)
    assert.equal(del.body.deleted, true)

    const afterDel = await request(app).get(`/api/jobs/${job.id}`).set(as('employer'))
    assert.equal(afterDel.status, 404)
  })

  it('supports search and multi-attribute filtering (category, location, wage range, jobType, skills, shift, Hindi query)', async () => {
    await postJob({
      title: 'Plastering for Mansarovar villas',
      category: 'Mason',
      jobType: 'daily',
      area: 'Mansarovar',
      wage: 780,
      shift: '8 AM – 6 PM',
      skills: ['Mason', 'Plastering'],
    })
    await postJob({
      title: 'Electrician for C-Scheme office',
      category: 'Electrician',
      jobType: 'contract',
      area: 'C-Scheme',
      wage: 950,
      shift: '9 AM – 6 PM',
      skills: ['Electrician', 'Panel wiring'],
    })
    await postJob(
      {
        title: 'Security guard night shift',
        category: 'Security guard',
        jobType: 'monthly',
        area: 'Jhotwara',
        wage: 520,
        shift: 'Night (8 PM – 8 AM)',
        skills: ['Security guard'],
      },
      'employer2',
    )
    await postJob(
      {
        title: 'Dubai mason pay registration fee of ₹5000',
        category: 'Mason',
        jobType: 'contract',
        area: 'Murlipura',
        wage: 2200,
        description: 'Pay registration fee and security deposit via whatsapp only to confirm.',
      },
      'employer2',
    )

    // Default hides high-risk fraudulent job
    const all = await request(app).get('/api/jobs').set(as('worker'))
    assert.equal(all.status, 200)
    assert.equal(all.body.jobs.length, 3)
    assert.equal(all.body.flaggedCount, 1)

    // includeFlagged=true reveals it
    const withFlagged = await request(app).get('/api/jobs?includeFlagged=true').set(as('worker'))
    assert.equal(withFlagged.body.jobs.length, 4)

    // Hindi search query ("मिस्त्री" -> mason)
    const hindiRes = await request(app)
      .get(`/api/jobs?q=${encodeURIComponent('मिस्त्री')}`)
      .set(as('worker'))
    assert.equal(hindiRes.status, 200)
    assert.equal(hindiRes.body.jobs.length, 1)
    assert.equal(hindiRes.body.jobs[0].category, 'Mason')

    // Wage range + jobType + verifiedOnly
    const filtered = await request(app)
      .get('/api/jobs?minWage=800&maxWage=1000&jobType=contract&verifiedOnly=true')
      .set(as('worker'))
    assert.equal(filtered.status, 200)
    assert.equal(filtered.body.jobs.length, 1)
    assert.equal(filtered.body.jobs[0].category, 'Electrician')

    // Skills + location + shift
    const nightRes = await request(app).get('/api/jobs?shift=night&location=Jhotwara').set(as('worker'))
    assert.equal(nightRes.status, 200)
    assert.equal(nightRes.body.jobs.length, 1)
    assert.equal(nightRes.body.jobs[0].category, 'Security guard')

    const skillRes = await request(app).get('/api/jobs?skills=Panel%20wiring').set(as('worker'))
    assert.equal(skillRes.status, 200)
    assert.equal(skillRes.body.jobs.length, 1)
    assert.equal(skillRes.body.jobs[0].category, 'Electrician')
  })

  it('finds nearby jobs using 2dsphere $geoNear and falls back to saved worker location', async () => {
    // Near Mansarovar (~0.9 km from worker [26.8701, 75.7568])
    await postJob({
      title: 'Nearby Mansarovar Mason',
      category: 'Mason',
      area: 'Mansarovar',
      location: { lat: 26.8648, lng: 75.7652 },
      wage: 780,
    })
    // Sitapura (~13 km from Mansarovar)
    await postJob({
      title: 'Sitapura Welder Unit',
      category: 'Welder',
      area: 'Sitapura',
      location: { lat: 26.7785, lng: 75.8394 },
      wage: 850,
    })
    // Bassi (~29 km from Mansarovar)
    await postJob({
      title: 'Bassi Farm Helper',
      category: 'Helper',
      area: 'Bassi',
      location: { lat: 26.838, lng: 76.045 },
      wage: 480,
    })

    // Worker with saved profile location omits lat/lng -> uses saved location within 15 km
    const nearbySaved = await request(app).get('/api/jobs/nearby?radiusKm=15').set(as('worker'))
    assert.equal(nearbySaved.status, 200)
    assert.equal(nearbySaved.body.jobs.length, 2)
    assert.equal(nearbySaved.body.jobs[0].title, 'Nearby Mansarovar Mason')
    assert.ok(nearbySaved.body.jobs[0].distanceKm < nearbySaved.body.jobs[1].distanceKm)

    // Explicit coordinates + smaller radius (5 km)
    const nearby5 = await request(app)
      .get('/api/jobs/nearby?lat=26.8701&lng=75.7568&radiusKm=5')
      .set(as('worker'))
    assert.equal(nearby5.status, 200)
    assert.equal(nearby5.body.jobs.length, 1)

    // Worker with no saved location and no query coords gets 422 LOCATION_REQUIRED
    const noLoc = await request(app).get('/api/jobs/nearby').set(as('workerNoLocation'))
    assert.equal(noLoc.status, 422)
    assert.equal(noLoc.body.code, 'LOCATION_REQUIRED')
  })

  it('computes personalized job recommendations from worker profile and supports apply/withdraw', async () => {
    const masonJob = await postJob({
      title: 'Senior Mason for Mansarovar site',
      category: 'Mason',
      area: 'Mansarovar',
      location: { lat: 26.8648, lng: 75.7652 },
      wage: 820,
      shift: '8 AM – 6 PM',
      skills: ['Mason', 'Plastering'],
      experience: '5+ years',
    })
    await postJob({
      title: 'Night Cook for factory canteen',
      category: 'Cook',
      area: 'Vidhyadhar Nagar',
      location: { lat: 26.958, lng: 75.781 },
      wage: 620,
      shift: 'Night (8 PM – 8 AM)',
      skills: ['Cook'],
      experience: '2+ years',
    })

    // Ramesh (Mason, day shift, Mansarovar, expectedWage 750) ranks Mason job #1
    const rameshRecs = await request(app).get('/api/jobs/recommended').set(as('worker'))
    assert.equal(rameshRecs.status, 200)
    assert.equal(rameshRecs.body.jobs[0].title, 'Senior Mason for Mansarovar site')
    assert.ok(rameshRecs.body.jobs[0].match.score > rameshRecs.body.jobs[1].match.score)
    assert.ok(rameshRecs.body.jobs[0].match.reasons.length > 0)

    // Kavita (Cook, night shift, expectedWage 600) ranks Cook job #1
    const kavitaRecs = await request(app).get('/api/jobs/recommended').set(as('workerNoLocation'))
    assert.equal(kavitaRecs.status, 200)
    assert.equal(kavitaRecs.body.jobs[0].title, 'Night Cook for factory canteen')

    // Employer cannot call worker recommendations endpoint
    const empRecs = await request(app).get('/api/jobs/recommended').set(as('employer'))
    assert.equal(empRecs.status, 403)

    // Apply & withdraw flow
    const jobId = masonJob.body.job.id
    const applyRes = await request(app).post(`/api/jobs/${jobId}/apply`).set(as('worker'))
    assert.equal(applyRes.status, 201)

    // Duplicate apply -> 409
    const dupApply = await request(app).post(`/api/jobs/${jobId}/apply`).set(as('worker'))
    assert.equal(dupApply.status, 409)

    // excludeApplied=true removes applied job from recommendations
    const recsExcluded = await request(app).get('/api/jobs/recommended?excludeApplied=true').set(as('worker'))
    assert.equal(recsExcluded.body.jobs.some((j) => j.id === jobId), false)

    // My applications lists it with populated job
    const myApps = await request(app).get('/api/jobs/applications/mine').set(as('worker'))
    assert.equal(myApps.status, 200)
    assert.equal(myApps.body.appliedJobIds.length, 1)
    assert.equal(myApps.body.applications[0].job.id, jobId)

    // Withdraw application
    const withdraw = await request(app).delete(`/api/jobs/${jobId}/apply`).set(as('worker'))
    assert.equal(withdraw.status, 200)
    assert.equal(withdraw.body.withdrawn, true)
  })
})

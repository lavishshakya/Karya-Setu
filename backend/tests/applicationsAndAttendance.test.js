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

const DAY = 24 * 3600 * 1000
const ymdDaysAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10)
const ymdFuture = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10)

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
        experience: 9,
        expectedWage: 750,
        area: 'Mansarovar',
        district: 'Jaipur',
      },
    },
  )

  const worker2 = await createWorkerAccount({
    name: 'Suresh Bairwa',
    phone: '+919829041213',
    workerId: 'KS-RJ-2026-004513',
    config,
  })
  await WorkerProfile.updateOne(
    { userId: worker2.user._id },
    {
      $set: {
        primarySkill: 'Helper',
        skills: [{ name: 'Helper', level: 75 }],
        experience: 3,
        expectedWage: 500,
      },
    },
  )

  const employer = await createEmployerAccount({
    name: 'Anil Sharma',
    phone: '+919414022871',
    company: 'Sharma Constructions',
    config,
  })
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
    worker2: worker2.user,
    employer: employer.user,
    employer2: employer2.user,
    admin,
  }
  tokens = {
    worker: await tokenFor(app, '9829041212', 'worker strong passphrase'),
    worker2: await tokenFor(app, '9829041213', 'worker strong passphrase'),
    employer: await tokenFor(app, '9414022871', 'employer strong passphrase'),
    employer2: await tokenFor(app, '9414022872', 'employer strong passphrase'),
    admin: await tokenFor(app, '9000000001', 'admin strong passphrase 1'),
  }
})

const as = (role) => ({ Authorization: `Bearer ${tokens[role]}` })

async function createJob(overrides = {}, role = 'employer') {
  const res = await request(app)
    .post('/api/jobs')
    .set(as(role))
    .send({
      title: 'Mason for residential villa',
      category: 'Mason',
      jobType: 'contract',
      description: 'Brickwork, plastering and finishing for a residential villa in Jaipur with weekly payments.',
      area: 'Malviya Nagar',
      district: 'Jaipur',
      location: { lat: 26.8549, lng: 75.8243 },
      wage: 800,
      duration: '1 month',
      shift: '8 AM – 6 PM',
      workersNeeded: 2,
      skills: ['Mason', 'Plastering'],
      experience: '2+ years',
      status: 'active',
      ...overrides,
    })
  assert.equal(res.status, 201, JSON.stringify(res.body))
  return res.body.job
}

describe('Applications, Employer Management, Attendance & Work History', () => {
  it('supports applying, preventing duplicates, withdrawing, re-applying, and full worker history', async () => {
    const job = await createJob()

    // Apply once -> 201
    const applyRes = await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker'))
    assert.equal(applyRes.status, 201)
    assert.equal(applyRes.body.application.status, 'pending')
    assert.equal(applyRes.body.application.statusLabel, 'Pending')
    const appId = applyRes.body.application.id

    // Duplicate apply -> 409
    const dupRes = await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker'))
    assert.equal(dupRes.status, 409)
    assert.equal(dupRes.body.code, 'ALREADY_APPLIED')

    // Withdraw via PATCH /api/applications/:id/withdraw -> preserves withdrawn record in history
    const withdrawRes = await request(app).patch(`/api/applications/${appId}/withdraw`).set(as('worker'))
    assert.equal(withdrawRes.status, 200)
    assert.equal(withdrawRes.body.withdrawn, true)
    assert.equal(withdrawRes.body.application.status, 'withdrawn')

    // History still includes the withdrawn record
    const histRes = await request(app).get('/api/applications').set(as('worker'))
    assert.equal(histRes.status, 200)
    assert.equal(histRes.body.applications.length, 1)
    assert.equal(histRes.body.applications[0].status, 'withdrawn')

    // Worker can re-apply after withdrawing
    const reapply = await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker'))
    assert.equal(reapply.status, 201)
    assert.equal(reapply.body.application.status, 'pending')

    // Other worker cannot withdraw someone else's application
    const otherWithdraw = await request(app).patch(`/api/applications/${appId}/withdraw`).set(as('worker2'))
    assert.equal(otherWithdraw.status, 404)
  })

  it('lets employers manage applicants (shortlist, accept, reject, stats) and blocks unauthorized access', async () => {
    const job = await createJob({ workersNeeded: 1 })
    const job2 = await createJob({ title: 'Plastering team helper', category: 'Helper', workersNeeded: 2 }, 'employer2')

    const app1 = (await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker'))).body.application
    const app2 = (await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker2'))).body.application
    await request(app).post(`/api/jobs/${job2.id}/apply`).set(as('worker'))

    // Worker cannot access employer applicants or stats
    assert.equal((await request(app).get('/api/applications/stats').set(as('worker'))).status, 403)
    assert.equal((await request(app).get(`/api/applications/job/${job.id}`).set(as('worker'))).status, 403)
    assert.equal((await request(app).post(`/api/applications/${app1.id}/shortlist`).set(as('worker'))).status, 403)

    // Employer2 cannot view or manage Employer1's applicants
    assert.equal((await request(app).get(`/api/applications/job/${job.id}`).set(as('employer2'))).status, 404)
    assert.equal((await request(app).get(`/api/applications/${app1.id}`).set(as('employer2'))).status, 404)
    assert.equal((await request(app).post(`/api/applications/${app1.id}/accept`).set(as('employer2'))).status, 404)

    // Employer1 sees only their own applicants with full worker profile details
    const empList = await request(app).get('/api/applications').set(as('employer'))
    assert.equal(empList.status, 200)
    assert.equal(empList.body.applications.length, 2)
    const rameshApp = empList.body.applications.find((a) => a.id === app1.id)
    assert.equal(rameshApp.worker.name, 'Ramesh Kumar')
    assert.equal(rameshApp.worker.skills.length, 2)
    assert.equal(rameshApp.worker.experience, 9)

    // Shortlist worker1
    const shortlist = await request(app)
      .post(`/api/applications/${app1.id}/shortlist`)
      .set(as('employer'))
      .send({ remark: 'Strong masonry experience' })
    assert.equal(shortlist.status, 200)
    assert.equal(shortlist.body.application.status, 'shortlisted')
    assert.equal(shortlist.body.application.remarks, 'Strong masonry experience')
    assert.ok(shortlist.body.application.shortlistedAt)

    // Accept worker1 (fills workersNeeded: 1)
    const accept = await request(app)
      .post(`/api/applications/${app1.id}/accept`)
      .set(as('employer'))
      .send({ remark: 'Join Monday 8 AM' })
    assert.equal(accept.status, 200)
    assert.equal(accept.body.application.status, 'accepted')
    assert.equal(accept.body.application.stage, 'hired')
    assert.ok(accept.body.application.acceptedAt)

    // Worker cannot withdraw once accepted
    const withdrawAccepted = await request(app).patch(`/api/applications/${app1.id}/withdraw`).set(as('worker'))
    assert.equal(withdrawAccepted.status, 409)

    // Accepting second worker exceeds workersNeeded=1 -> 409 JOB_FILLED
    const acceptSecond = await request(app).post(`/api/applications/${app2.id}/accept`).set(as('employer')).send({})
    assert.equal(acceptSecond.status, 409)
    assert.equal(acceptSecond.body.code, 'JOB_FILLED')

    // Reject worker2
    const reject = await request(app)
      .post(`/api/applications/${app2.id}/reject`)
      .set(as('employer'))
      .send({ remark: 'Position filled' })
    assert.equal(reject.status, 200)
    assert.equal(reject.body.application.status, 'rejected')

    // Stats match exact counts
    const statsRes = await request(app).get('/api/applications/stats').set(as('employer'))
    assert.equal(statsRes.status, 200)
    assert.equal(statsRes.body.stats.total, 2)
    assert.equal(statsRes.body.stats.accepted, 1)
    assert.equal(statsRes.body.stats.rejected, 1)
    assert.equal(statsRes.body.stats.shortlisted, 0)
    assert.equal(statsRes.body.stats.pending, 0)
    assert.equal(statsRes.body.byJob[job.id].accepted, 1)
  })

  it('enforces attendance business rules (accepted-only, no duplicates, corrections, access control, summaries)', async () => {
    const job = await createJob({ workersNeeded: 2 })
    const app1 = (await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker'))).body.application
    const app2 = (await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker2'))).body.application

    // Accept worker1, keep worker2 pending
    await request(app).post(`/api/applications/${app1.id}/accept`).set(as('employer')).send({})

    const d1 = ymdDaysAgo(2)
    const d2 = ymdDaysAgo(1)

    // Reject marking attendance for non-accepted worker2 -> 403 WORKER_NOT_ACCEPTED
    const unaccepted = await request(app)
      .post('/api/attendance')
      .set(as('employer'))
      .send({ jobId: job.id, workerId: String(users.worker2._id), date: d1, status: 'present' })
    assert.equal(unaccepted.status, 403)
    assert.equal(unaccepted.body.code, 'WORKER_NOT_ACCEPTED')

    // Reject future date -> 422
    const future = await request(app)
      .post('/api/attendance')
      .set(as('employer'))
      .send({ jobId: job.id, workerId: String(users.worker._id), date: ymdFuture(3), status: 'present' })
    assert.equal(future.status, 422)

    // Worker cannot mark attendance -> 403
    const workerTry = await request(app)
      .post('/api/attendance')
      .set(as('worker'))
      .send({ jobId: job.id, workerId: String(users.worker._id), date: d1, status: 'present' })
    assert.equal(workerTry.status, 403)

    // Employer2 cannot mark attendance on Employer1's job -> 404
    const emp2Try = await request(app)
      .post('/api/attendance')
      .set(as('employer2'))
      .send({ jobId: job.id, workerId: String(users.worker._id), date: d1, status: 'present' })
    assert.equal(emp2Try.status, 404)

    // Mark present on d1 -> 201
    const mark1 = await request(app)
      .post('/api/attendance')
      .set(as('employer'))
      .send({
        jobId: job.id,
        workerId: String(users.worker._id),
        date: d1,
        status: 'present',
        checkIn: '08:05',
      })
    assert.equal(mark1.status, 201)
    const attId = mark1.body.attendance.id
    assert.equal(mark1.body.attendance.status, 'present')
    assert.equal(mark1.body.attendance.hoursWorked, 8)
    assert.equal(mark1.body.attendance.markedBy, String(users.employer._id))

    // Duplicate attendance for same job + worker + date -> 409 DUPLICATE_ATTENDANCE
    const dupAtt = await request(app)
      .post('/api/attendance')
      .set(as('employer'))
      .send({ jobId: job.id, workerId: String(users.worker._id), date: d1, status: 'absent' })
    assert.equal(dupAtt.status, 409)
    assert.equal(dupAtt.body.code, 'DUPLICATE_ATTENDANCE')

    // Employer2 cannot update Employer1's attendance -> 404
    assert.equal(
      (await request(app).patch(`/api/attendance/${attId}`).set(as('employer2')).send({ status: 'absent' })).status,
      404,
    )

    // Employer1 corrects attendance on d1 -> updates record & appends audit history
    const corrected = await request(app)
      .patch(`/api/attendance/${attId}`)
      .set(as('employer'))
      .send({ status: 'absent', note: 'Worker called in sick' })
    assert.equal(corrected.status, 200)
    assert.equal(corrected.body.attendance.status, 'absent')
    assert.equal(corrected.body.attendance.hoursWorked, 0)
    assert.equal(corrected.body.attendance.modifiedBy, String(users.employer._id))
    assert.equal(corrected.body.attendance.history.length, 2)

    // Bulk mark d2 as present
    const bulk = await request(app)
      .post('/api/attendance/bulk')
      .set(as('employer'))
      .send({
        jobId: job.id,
        date: d2,
        records: [{ workerId: String(users.worker._id), status: 'present', checkIn: '08:00' }],
      })
    assert.equal(bulk.status, 200)
    assert.equal(bulk.body.count, 1)

    // Job attendance endpoint returns acceptedWorkers + summary
    const jobAtt = await request(app).get(`/api/attendance/job/${job.id}`).set(as('employer'))
    assert.equal(jobAtt.status, 200)
    assert.equal(jobAtt.body.acceptedWorkers.length, 1)
    assert.equal(jobAtt.body.summary.totalDays, 2)
    assert.equal(jobAtt.body.summary.presentDays, 1)
    assert.equal(jobAtt.body.summary.absentDays, 1)
    assert.equal(jobAtt.body.summary.attendanceRate, 50)

    // Worker attendance endpoint returns personal history and job-wise summary
    const workerAtt = await request(app).get('/api/attendance/worker').set(as('worker'))
    assert.equal(workerAtt.status, 200)
    assert.equal(workerAtt.body.records.length, 2)
    assert.equal(workerAtt.body.summary.presentDays, 1)
    assert.equal(workerAtt.body.summary.absentDays, 1)
    assert.equal(workerAtt.body.byJob.length, 1)

    // Worker2 sees 0 records (cannot see worker1's attendance)
    const worker2Att = await request(app).get('/api/attendance/worker').set(as('worker2'))
    assert.equal(worker2Att.status, 200)
    assert.equal(worker2Att.body.records.length, 0)
    assert.ok(app2) // keep lint clean
  })

  it('maintains worker work history with attendance summaries even after a job is closed', async () => {
    const job = await createJob({ title: 'Boundary wall masonry', workersNeeded: 1 })
    const app1 = (await request(app).post(`/api/jobs/${job.id}/apply`).set(as('worker'))).body.application
    await request(app).post(`/api/applications/${app1.id}/accept`).set(as('employer')).send({ remark: 'Site lead' })

    // Mark 2 present, 1 absent
    for (const [daysBack, status] of [
      [3, 'present'],
      [2, 'present'],
      [1, 'absent'],
    ]) {
      const res = await request(app)
        .post('/api/attendance')
        .set(as('employer'))
        .send({ jobId: job.id, workerId: String(users.worker._id), date: ymdDaysAgo(daysBack), status })
      assert.equal(res.status, 201)
    }

    // Close the job
    const closeRes = await request(app).patch(`/api/jobs/${job.id}`).set(as('employer')).send({ status: 'closed' })
    assert.equal(closeRes.status, 200)
    assert.equal(closeRes.body.job.status, 'closed')

    // Worker work history still shows completed job, employer details, dates, and attendance summary
    const wh = await request(app).get('/api/work-history').set(as('worker'))
    assert.equal(wh.status, 200)
    assert.equal(wh.body.records.length, 1)
    const rec = wh.body.records[0]
    assert.equal(rec.jobTitle, 'Boundary wall masonry')
    assert.equal(rec.employer.name, 'Sharma Constructions')
    assert.equal(rec.isCompleted, true)
    assert.ok(rec.joiningDate)
    assert.ok(rec.completionDate)
    assert.equal(rec.attendanceSummary.totalWorkingDays, 3)
    assert.equal(rec.attendanceSummary.presentDays, 2)
    assert.equal(rec.attendanceSummary.absentDays, 1)
    assert.equal(rec.attendanceSummary.attendanceRate, 67)

    // Detail endpoint includes date-wise attendance log
    const detail = await request(app).get(`/api/work-history/${rec.applicationId}`).set(as('worker'))
    assert.equal(detail.status, 200)
    assert.equal(detail.body.attendance.length, 3)

    // Other worker cannot view someone else's work history record
    const otherDetail = await request(app).get(`/api/work-history/${rec.applicationId}`).set(as('worker2'))
    assert.equal(otherDetail.status, 404)
  })
})

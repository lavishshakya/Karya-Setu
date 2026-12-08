import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
import { EmployerProfile } from '../src/models/EmployerProfile.js'
import { User } from '../src/models/User.js'
import { VerificationDocument } from '../src/models/VerificationDocument.js'
import { WorkerProfile } from '../src/models/WorkerProfile.js'
import {
  clearDatabase,
  createEmployerAccount,
  createProvisionedUser,
  createTestHarness,
  createWorkerAccount,
  tokenFor,
} from './helpers.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
const DAY = 24 * 3600 * 1000
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10)

let harness
let app
let tokens
let users

before(async () => {
  harness = await createTestHarness({ maxUploadBytes: 64 * 1024 })
  app = harness.app
})

after(async () => {
  await harness.cleanup()
})

beforeEach(async () => {
  await clearDatabase()
  const { config } = harness
  const worker = await createWorkerAccount({ name: 'Ramesh Kumar', phone: '+919829041212', workerId: 'KS-RJ-2026-004512', config })
  const outsider = await createWorkerAccount({
    name: 'Kishan Lal',
    phone: '+919829041299',
    workerId: 'KS-RJ-2026-004599',
    district: 'Jodhpur',
    config,
  })
  const employer = await createEmployerAccount({ name: 'Anil Sharma', phone: '+919414022871', company: 'Sharma Constructions', config })
  const admin = await createProvisionedUser({
    name: 'Priya Nair',
    phone: '+919000000001',
    password: 'admin strong passphrase 1',
    role: 'admin',
    config,
  })
  const admin2 = await createProvisionedUser({
    name: 'Second Admin',
    phone: '+919000000003',
    password: 'admin strong passphrase 2',
    role: 'admin',
    config,
  })
  const panchayat = await createProvisionedUser({
    name: 'Mohan Lal Meena',
    phone: '+919000000002',
    password: 'panchayat strong passphrase',
    role: 'panchayat',
    extra: { panchayat: 'Rampura Gram Panchayat', district: 'Jaipur', title: 'Sarpanch' },
    config,
  })
  const otherPanchayat = await createProvisionedUser({
    name: 'Other Sarpanch',
    phone: '+919000000004',
    password: 'panchayat strong passphrase',
    role: 'panchayat',
    extra: { panchayat: 'Bassi Gram Panchayat', district: 'Jaipur' },
    config,
  })
  users = { worker: worker.user, outsider: outsider.user, employer: employer.user, admin, admin2, panchayat, otherPanchayat }
  tokens = {
    worker: await tokenFor(app, '9829041212', 'worker strong passphrase'),
    employer: await tokenFor(app, '9414022871', 'employer strong passphrase'),
    admin: await tokenFor(app, '9000000001', 'admin strong passphrase 1'),
    panchayat: await tokenFor(app, '9000000002', 'panchayat strong passphrase'),
    otherPanchayat: await tokenFor(app, '9000000004', 'panchayat strong passphrase'),
  }
})

const as = (role) => ({ Authorization: `Bearer ${tokens[role]}` })

describe('Admin: dashboard, users and verification', () => {
  it('restricts the admin API to admins and returns platform statistics', async () => {
    for (const role of ['worker', 'employer', 'panchayat']) {
      assert.equal((await request(app).get('/api/admin/stats').set(as(role))).status, 403)
    }
    assert.equal((await request(app).get('/api/admin/stats')).status, 401)

    const res = await request(app).get('/api/admin/stats').set(as('admin'))
    assert.equal(res.status, 200)
    const { stats } = res.body
    assert.equal(stats.users.worker, 2)
    assert.equal(stats.users.employer, 1)
    assert.equal(stats.registrations.length, 12)
    assert.equal(stats.registrations.at(-1).workers, 2)
    assert.ok(stats.districts.some((d) => d.district === 'Jodhpur' && d.workers === 1))
    assert.equal(stats.verificationQueue.pending, 0)
    assert.ok(stats.complaints.byStatus)
    assert.ok(stats.payments.byStatus)
  })

  it('lists, filters and searches users with an explainable risk score', async () => {
    const all = await request(app).get('/api/admin/users').set(as('admin'))
    assert.equal(all.status, 200)
    assert.equal(all.body.counts.all, 7)
    assert.ok(all.body.users.every((u) => typeof u.risk === 'number' && Array.isArray(u.riskReasons)))
    assert.ok(all.body.users.every((u) => u.passwordHash === undefined && u.tokenVersion === undefined))

    const workers = await request(app).get('/api/admin/users?role=worker').set(as('admin'))
    assert.equal(workers.body.users.length, 2)
    const byWorkerId = await request(app).get('/api/admin/users?q=KS-RJ-2026-004599').set(as('admin'))
    assert.equal(byWorkerId.body.users.length, 1)
    assert.equal(byWorkerId.body.users[0].name, 'Kishan Lal')
    const byCompany = await request(app).get('/api/admin/users?q=sharma constr').set(as('admin'))
    assert.equal(byCompany.body.users[0].company, 'Sharma Constructions')
    const jodhpur = await request(app).get('/api/admin/users?district=Jodhpur').set(as('admin'))
    assert.equal(jodhpur.body.users.length, 1)

    // A complaint against the worker raises their risk and puts them in the flagged tab
    await request(app)
      .post('/api/complaints')
      .set(as('employer'))
      .send({ category: 'Worker no-show', against: 'KS-RJ-2026-004512', description: 'Did not come to site after taking an advance.' })
    const flagged = await request(app).get('/api/admin/users?filter=flagged').set(as('admin'))
    assert.equal(flagged.body.users.length, 1)
    assert.equal(flagged.body.users[0].openComplaints, 1)
    assert.ok(flagged.body.users[0].risk >= 25)

    const detail = await request(app).get(`/api/admin/users/${users.worker._id}`).set(as('admin'))
    assert.equal(detail.status, 200)
    assert.equal(detail.body.profile.workerId, 'KS-RJ-2026-004512')
    assert.equal(detail.body.complaints.against.length, 1)
  })

  it('suspends and reinstates accounts, revoking sessions, but never admins or self', async () => {
    const noReason = await request(app)
      .patch(`/api/admin/users/${users.worker._id}/status`)
      .set(as('admin'))
      .send({ status: 'suspended' })
    assert.equal(noReason.status, 422)

    const suspended = await request(app)
      .patch(`/api/admin/users/${users.worker._id}/status`)
      .set(as('admin'))
      .send({ status: 'suspended', reason: 'Duplicate profile under review' })
    assert.equal(suspended.status, 200)
    assert.equal(suspended.body.user.status, 'suspended')

    // The worker's existing token stops working immediately
    const blocked = await request(app).get('/api/payments').set(as('worker'))
    assert.equal(blocked.status, 401)

    const self = await request(app).patch(`/api/admin/users/${users.admin._id}/status`).set(as('admin')).send({ status: 'suspended', reason: 'testing self' })
    assert.equal(self.status, 403)
    const otherAdmin = await request(app)
      .patch(`/api/admin/users/${users.admin2._id}/status`)
      .set(as('admin'))
      .send({ status: 'suspended', reason: 'testing admin' })
    assert.equal(otherAdmin.status, 403)

    const reinstated = await request(app)
      .patch(`/api/admin/users/${users.worker._id}/status`)
      .set(as('admin'))
      .send({ status: 'active' })
    assert.equal(reinstated.status, 200)
    const relogin = await request(app).post('/api/auth/login').send({ identifier: '9829041212', password: 'worker strong passphrase' })
    assert.equal(relogin.status, 200)

    const bulk = await request(app)
      .post('/api/admin/users/bulk')
      .set(as('admin'))
      .send({ ids: [String(users.worker._id), String(users.employer._id), String(users.admin2._id)], action: 'verify' })
    assert.equal(bulk.status, 200)
    assert.equal(bulk.body.updated.length, 2)
    assert.equal(bulk.body.skipped.length, 1)
    assert.equal((await EmployerProfile.findOne({ userId: users.employer._id })).verified, true)

    const activity = await request(app).get('/api/admin/activity').set(as('admin'))
    assert.ok(activity.body.activity.some((a) => a.action === 'user.suspended'))
  })

  it('reviews verification documents and updates profile flags and badges', async () => {
    const upload = (role, docType) =>
      request(app)
        .post('/api/users/me/documents')
        .set(as(role))
        .field('docType', docType)
        .attach('file', PNG, { filename: `${docType}.png`, contentType: 'image/png' })

    const aadhaar = (await upload('worker', 'aadhaar_kyc')).body.document
    const police = (await upload('worker', 'police_verification')).body.document
    const gstin = (await upload('employer', 'gstin')).body.document
    const licence = (await upload('employer', 'labour_licence')).body.document

    const queue = await request(app).get('/api/admin/documents').set(as('admin'))
    assert.equal(queue.status, 200)
    assert.equal(queue.body.documents.length, 4)
    assert.equal(queue.body.documents[0].owner.name, 'Ramesh Kumar')
    assert.equal(queue.body.documents[0].storageKey, undefined)

    const rejectNoReason = await request(app).patch(`/api/admin/documents/${police.id}`).set(as('admin')).send({ status: 'rejected' })
    assert.equal(rejectNoReason.status, 422)
    const rejected = await request(app)
      .patch(`/api/admin/documents/${police.id}`)
      .set(as('admin'))
      .send({ status: 'rejected', reason: 'Certificate is blurred' })
    assert.equal(rejected.status, 200)
    const twice = await request(app).patch(`/api/admin/documents/${police.id}`).set(as('admin')).send({ status: 'approved' })
    assert.equal(twice.status, 409)

    await request(app).patch(`/api/admin/documents/${aadhaar.id}`).set(as('admin')).send({ status: 'approved' })
    const worker = await WorkerProfile.findOne({ userId: users.worker._id })
    assert.equal(worker.verification.aadhaar, true)
    assert.equal(worker.verification.police, 'none')
    assert.equal((await User.findById(users.worker._id)).verified, true)

    await request(app).patch(`/api/admin/documents/${gstin.id}`).set(as('admin')).send({ status: 'approved' })
    await request(app).patch(`/api/admin/documents/${licence.id}`).set(as('admin')).send({ status: 'approved' })
    const employer = await EmployerProfile.findOne({ userId: users.employer._id })
    assert.equal(employer.verification.gstin, true)
    assert.equal(employer.verification.licence, 'verified')
    assert.equal(employer.verified, true)
    assert.equal(employer.verifiedPlus, true)

    const ownerView = await request(app).get('/api/users/me/documents').set(as('worker'))
    const reviewed = ownerView.body.documents.find((d) => d.id === police.id)
    assert.equal(reviewed.status, 'rejected')
    assert.equal(reviewed.reviewReason, 'Certificate is blurred')
    assert.equal((await VerificationDocument.countDocuments({ status: 'pending' })), 0)
  })
})

describe('Panchayat: village registry, schemes and jurisdiction', () => {
  const member = (overrides = {}) => ({
    name: 'Kamla Devi',
    age: 46,
    gender: 'Female',
    ward: 4,
    skill: 'Farm worker',
    income: 6000,
    status: 'seeking',
    lastWorkedAt: isoDay(-41),
    ...overrides,
  })

  it('manages the registry within its own jurisdiction only', async () => {
    assert.equal((await request(app).get('/api/panchayat/overview').set(as('worker'))).status, 403)
    assert.equal((await request(app).get('/api/panchayat/overview').set(as('admin'))).status, 403)

    const created = await request(app).post('/api/panchayat/members').set(as('panchayat')).send(member())
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal(created.body.member.daysIdle, 41)
    const id = created.body.member.id

    const bad = await request(app).post('/api/panchayat/members').set(as('panchayat')).send(member({ age: 9 }))
    assert.equal(bad.status, 422)
    const badPhone = await request(app).post('/api/panchayat/members').set(as('panchayat')).send(member({ phone: '12345' }))
    assert.equal(badPhone.status, 422)

    // Another panchayat cannot see or edit it
    assert.equal((await request(app).get(`/api/panchayat/members/${id}`).set(as('otherPanchayat'))).status, 404)
    assert.equal(
      (await request(app).patch(`/api/panchayat/members/${id}`).set(as('otherPanchayat')).send({ ward: 2 })).status,
      404,
    )
    const otherList = await request(app).get('/api/panchayat/members').set(as('otherPanchayat'))
    assert.equal(otherList.body.members.length, 0)

    const employed = await request(app).patch(`/api/panchayat/members/${id}`).set(as('panchayat')).send({ status: 'employed' })
    assert.equal(employed.body.member.daysIdle, 0)
    const seeking = await request(app).patch(`/api/panchayat/members/${id}`).set(as('panchayat')).send({ status: 'seeking' })
    assert.equal(seeking.body.member.daysIdle, 0)

    const filtered = await request(app).get('/api/panchayat/members?ward=4&noEShram=true').set(as('panchayat'))
    assert.equal(filtered.body.members.length, 1)

    assert.equal((await request(app).delete(`/api/panchayat/members/${id}`).set(as('panchayat'))).status, 204)
    assert.equal((await request(app).get('/api/panchayat/members').set(as('panchayat'))).body.members.length, 0)
  })

  it('links platform workers by Worker ID and derives work days from payments', async () => {
    const outside = await request(app)
      .post('/api/panchayat/members')
      .set(as('panchayat'))
      .send(member({ name: 'Kishan Lal', workerCode: 'KS-RJ-2026-004599' }))
    assert.equal(outside.status, 422) // Jodhpur worker, Jaipur panchayat

    const linked = await request(app)
      .post('/api/panchayat/members')
      .set(as('panchayat'))
      .send(member({ name: 'Ramesh Kumar', age: 34, gender: 'Male', skill: 'Mason', workerCode: 'ks-rj-2026-004512' }))
    assert.equal(linked.status, 201)
    assert.equal(linked.body.member.linked, true)
    assert.equal(linked.body.member.workerCode, 'KS-RJ-2026-004512')

    const dup = await request(app)
      .post('/api/panchayat/members')
      .set(as('otherPanchayat'))
      .send(member({ name: 'Ramesh again', workerCode: 'KS-RJ-2026-004512' }))
    assert.equal(dup.status, 409)

    // A recent wage record resets idle days and counts towards person-days
    const pay = await request(app)
      .post('/api/payments')
      .set(as('employer'))
      .send({ workerCode: 'KS-RJ-2026-004512', periodStart: isoDay(-6), periodEnd: isoDay(-1), days: 5, rate: 750 })
    assert.equal(pay.status, 201)

    const overview = await request(app).get('/api/panchayat/overview').set(as('panchayat'))
    assert.equal(overview.status, 200)
    const o = overview.body.overview
    assert.equal(o.info.name, 'Rampura Gram Panchayat')
    assert.equal(o.stats.registered, 1)
    assert.equal(o.stats.linked, 1)
    assert.equal(o.idle.length, 0)
    assert.equal(o.personDays.reduce((s, m) => s + m.days, 0), 5)

    // Complaints from linked village workers are visible to the panchayat, read-only for status
    const c = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .send({ category: 'Unsafe working conditions', against: 'Local contractor', description: 'No helmets or harness on the site.' })
    const visible = await request(app).get('/api/complaints').set(as('panchayat'))
    assert.equal(visible.body.complaints.length, 1)
    assert.equal(visible.body.complaints[0].relation, 'panchayat')
    assert.equal((await request(app).get('/api/complaints').set(as('otherPanchayat'))).body.complaints.length, 0)
    const note = await request(app)
      .post(`/api/complaints/${c.body.complaint.id}/comments`)
      .set(as('panchayat'))
      .send({ message: 'Site inspection scheduled for Monday.' })
    assert.equal(note.status, 201)
    const statusTry = await request(app)
      .patch(`/api/complaints/${c.body.complaint.id}`)
      .set(as('panchayat'))
      .send({ status: 'resolved', outcome: 'Paid in full' })
    assert.equal(statusTry.status, 403)
  })

  it('checks scheme eligibility server-side and enrols eligible workers only', async () => {
    const m = (await request(app).post('/api/panchayat/members').set(as('panchayat')).send(member())).body.member

    const elig = await request(app).get(`/api/panchayat/members/${m.id}/eligibility`).set(as('panchayat'))
    const byId = Object.fromEntries(elig.body.schemes.map((s) => [s.id, s]))
    assert.equal(byId.eshram.eligible, true)
    assert.equal(byId.pmsym.eligible, false) // age 46 > 40
    assert.ok(byId.pmsym.reasons.length > 0)
    assert.equal(byId.bocw.eligible, false) // farm worker, not construction

    const notEligible = await request(app).post(`/api/panchayat/members/${m.id}/enrolments`).set(as('panchayat')).send({ schemeId: 'pmsym' })
    assert.equal(notEligible.status, 422)
    const unknown = await request(app).post(`/api/panchayat/members/${m.id}/enrolments`).set(as('panchayat')).send({ schemeId: 'nope' })
    assert.equal(unknown.status, 404)

    const enrolled = await request(app).post(`/api/panchayat/members/${m.id}/enrolments`).set(as('panchayat')).send({ schemeId: 'eshram' })
    assert.equal(enrolled.status, 201)
    assert.equal(enrolled.body.member.eShram, true)
    assert.deepEqual(enrolled.body.member.schemes, ['eshram'])
    const again = await request(app).post(`/api/panchayat/members/${m.id}/enrolments`).set(as('panchayat')).send({ schemeId: 'eshram' })
    assert.equal(again.status, 409)

    const schemes = await request(app).get('/api/panchayat/schemes').set(as('panchayat'))
    const eshram = schemes.body.schemes.find((s) => s.id === 'eshram')
    assert.equal(eshram.enrolled, 1)
    assert.equal(eshram.eligible, 1)

    const check = await request(app).post('/api/panchayat/eligibility').set(as('panchayat')).send({ age: 30, skill: 'Mason', income: 9000 })
    assert.ok(check.body.schemes.find((s) => s.id === 'bocw').eligible)

    const removed = await request(app).delete(`/api/panchayat/members/${m.id}/enrolments/eshram`).set(as('panchayat'))
    assert.equal(removed.status, 200)
    assert.equal(removed.body.member.eShram, false)
  })

  it('schedules and cancels village events', async () => {
    const past = await request(app)
      .post('/api/panchayat/events')
      .set(as('panchayat'))
      .send({ title: 'Old camp', kind: 'Camp', date: isoDay(-3), place: 'Panchayat Bhawan' })
    assert.equal(past.status, 422)

    const created = await request(app)
      .post('/api/panchayat/events')
      .set(as('panchayat'))
      .send({ title: 'e-Shram registration camp', kind: 'Camp', date: isoDay(6), place: 'Panchayat Bhawan, Rampura' })
    assert.equal(created.status, 201)

    const list = await request(app).get('/api/panchayat/events').set(as('panchayat'))
    assert.equal(list.body.events.length, 1)
    assert.equal((await request(app).get('/api/panchayat/events').set(as('otherPanchayat'))).body.events.length, 0)
    assert.equal(
      (await request(app).delete(`/api/panchayat/events/${created.body.event.id}`).set(as('otherPanchayat'))).status,
      404,
    )
    assert.equal((await request(app).delete(`/api/panchayat/events/${created.body.event.id}`).set(as('panchayat'))).status, 204)
  })
})

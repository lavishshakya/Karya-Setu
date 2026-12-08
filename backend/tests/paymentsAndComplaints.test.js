import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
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
let ids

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
  const worker = await createWorkerAccount({ name: 'Ramesh Kumar', phone: '+919829041212', workerId: 'KS-RJ-2026-004512', config })
  const worker2 = await createWorkerAccount({ name: 'Sunita Devi', phone: '+919829041213', workerId: 'KS-RJ-2026-004513', config })
  const employer = await createEmployerAccount({ name: 'Anil Sharma', phone: '+919414022871', company: 'Sharma Constructions', config })
  const employer2 = await createEmployerAccount({ name: 'Vikas Jain', phone: '+919414022872', company: 'Balaji Builders', config })
  const admin = await createProvisionedUser({
    name: 'Priya Nair',
    phone: '+919000000001',
    password: 'admin strong passphrase 1',
    role: 'admin',
    config,
  })
  ids = { worker: worker.user, worker2: worker2.user, employer: employer.user, employer2: employer2.user, admin }
  tokens = {
    worker: await tokenFor(app, '9829041212', 'worker strong passphrase'),
    worker2: await tokenFor(app, '9829041213', 'worker strong passphrase'),
    employer: await tokenFor(app, '9414022871', 'employer strong passphrase'),
    employer2: await tokenFor(app, '9414022872', 'employer strong passphrase'),
    admin: await tokenFor(app, '9000000001', 'admin strong passphrase 1'),
  }
})

const as = (role) => ({ Authorization: `Bearer ${tokens[role]}` })

async function createPayment(overrides = {}, role = 'employer') {
  return request(app)
    .post('/api/payments')
    .set(as(role))
    .send({
      workerCode: 'KS-RJ-2026-004512',
      periodStart: isoDay(-13),
      periodEnd: isoDay(-8),
      days: 6,
      rate: 800,
      deductions: 300,
      method: 'UPI',
      jobTitle: 'Mason, Sanganer site',
      ...overrides,
    })
}

describe('Payments: records, status and history', () => {
  it('creates wage records with computed amounts and scopes them to the two parties', async () => {
    const created = await createPayment()
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const p = created.body.payment
    assert.match(p.ref, /^PAY-\d+$/)
    assert.equal(p.gross, 4800)
    assert.equal(p.net, 4500)
    assert.equal(p.status, 'pending')
    assert.equal(p.employerName, 'Sharma Constructions')
    assert.equal(p.workerName, 'Ramesh Kumar')
    assert.equal(p.statusHistory.length, 1)
    // Due 7 days after the period ends, which is in the past here → overdue
    assert.equal(p.overdue, true)

    const workerList = await request(app).get('/api/payments').set(as('worker'))
    assert.equal(workerList.status, 200)
    assert.equal(workerList.body.payments.length, 1)

    const otherWorker = await request(app).get('/api/payments').set(as('worker2'))
    assert.equal(otherWorker.body.payments.length, 0)
    const otherEmployer = await request(app).get(`/api/payments/${p.id}`).set(as('employer2'))
    assert.equal(otherEmployer.status, 404)

    const adminView = await request(app).get(`/api/payments/${p.id}`).set(as('admin'))
    assert.equal(adminView.status, 200)
  })

  it('validates payment input and blocks duplicates and non-employers', async () => {
    assert.equal((await createPayment({ workerCode: 'KS-RJ-2026-999999' })).status, 404)
    assert.equal((await createPayment({ days: 9 })).status, 422) // 6-day period
    assert.equal((await createPayment({ days: 2.3 })).status, 422)
    assert.equal((await createPayment({ deductions: 99999 })).status, 422)
    assert.equal((await createPayment({ periodEnd: isoDay(-20) })).status, 422)
    assert.equal((await createPayment({ periodStart: isoDay(5), periodEnd: isoDay(6), days: 1 })).status, 422)
    assert.equal((await createPayment({ status: 'paid' })).status, 422) // strict schema
    assert.equal((await createPayment({}, 'worker')).status, 403)
    assert.equal((await createPayment({}, 'admin')).status, 403)

    assert.equal((await createPayment()).status, 201)
    assert.equal((await createPayment()).status, 409)
    // Overlapping (not identical) periods for the same worker would double-pay days
    const overlapping = await createPayment({ periodStart: isoDay(-10), periodEnd: isoDay(-5), days: 4 })
    assert.equal(overlapping.status, 409)
    assert.equal(overlapping.body.code, 'OVERLAPPING_PAYMENT')
    // The next, non-overlapping period is fine
    assert.equal((await createPayment({ periodStart: isoDay(-7), periodEnd: isoDay(-2), days: 5 })).status, 201)
  })

  it('enforces employer status transitions, records history, and supports bulk payouts', async () => {
    const a = (await createPayment()).body.payment
    const b = (await createPayment({ workerCode: 'KS-RJ-2026-004513' })).body.payment

    const workerTry = await request(app).patch(`/api/payments/${a.id}/status`).set(as('worker')).send({ status: 'paid' })
    assert.equal(workerTry.status, 403)

    const processing = await request(app)
      .patch(`/api/payments/${a.id}/status`)
      .set(as('employer'))
      .send({ status: 'processing' })
    assert.equal(processing.status, 200)
    const backwards = await request(app)
      .patch(`/api/payments/${a.id}/status`)
      .set(as('employer'))
      .send({ status: 'pending' })
    assert.equal(backwards.status, 409)

    // Only pending payments can be edited
    const edit = await request(app).patch(`/api/payments/${a.id}`).set(as('employer')).send({ rate: 900 })
    assert.equal(edit.status, 409)
    const editB = await request(app).patch(`/api/payments/${b.id}`).set(as('employer')).send({ rate: 900 })
    assert.equal(editB.status, 200)
    assert.equal(editB.body.payment.net, 6 * 900 - 300)

    const bulk = await request(app)
      .post('/api/payments/bulk-status')
      .set(as('employer'))
      .send({ ids: [a.id, b.id], status: 'paid', method: 'UPI', reference: 'UTR123456' })
    assert.equal(bulk.status, 200)
    assert.equal(bulk.body.updated.length, 2)
    assert.equal(bulk.body.total, 4500 + 5100)
    for (const p of bulk.body.updated) {
      assert.equal(p.status, 'paid')
      assert.ok(p.paidAt)
      assert.equal(p.reference, 'UTR123456')
    }

    const again = await request(app)
      .post('/api/payments/bulk-status')
      .set(as('employer'))
      .send({ ids: [a.id], status: 'paid' })
    assert.equal(again.body.updated.length, 0)
    assert.equal(again.body.skipped.length, 1)

    const history = (await request(app).get(`/api/payments/${a.id}`).set(as('worker'))).body.payment.statusHistory
    assert.deepEqual(
      history.map((h) => h.status),
      ['pending', 'processing', 'paid'],
    )

    // Admin override requires a note
    const noNote = await request(app).patch(`/api/payments/${a.id}/status`).set(as('admin')).send({ status: 'failed' })
    assert.equal(noNote.status, 422)
    const override = await request(app)
      .patch(`/api/payments/${a.id}/status`)
      .set(as('admin'))
      .send({ status: 'failed', note: 'Bank returned the transfer' })
    assert.equal(override.status, 200)
    assert.equal(override.body.payment.paidAt, null)
  })

  it('summarises payment history for workers and employers', async () => {
    const a = (await createPayment()).body.payment
    await createPayment({ workerCode: 'KS-RJ-2026-004513', rate: 600, deductions: 0 })
    await request(app).patch(`/api/payments/${a.id}/status`).set(as('employer')).send({ status: 'paid' })

    const worker = await request(app).get('/api/payments/summary').set(as('worker'))
    assert.equal(worker.status, 200)
    const ws = worker.body.summary
    assert.equal(ws.byStatus.paid.amount, 4500)
    assert.equal(ws.paidInPeriod, 4500)
    assert.equal(ws.monthly.length, 6)
    assert.equal(ws.monthly.at(-1).amount, 4500)
    assert.equal(ws.employers, 1)
    assert.equal(ws.onTimeRate, 0) // paid after the due date

    const employer = await request(app).get('/api/payments/summary').set(as('employer'))
    const es = employer.body.summary
    assert.equal(es.byStatus.pending.amount, 3600)
    assert.equal(es.outstanding.count, 1)
    assert.equal(es.workers, 2)

    const filtered = await request(app).get('/api/payments?status=paid').set(as('employer'))
    assert.equal(filtered.body.payments.length, 1)
    const searched = await request(app).get('/api/payments?q=sunita').set(as('employer'))
    assert.equal(searched.body.payments.length, 1)
  })
})

describe('Complaints: registration and management', () => {
  it('files a payment complaint with evidence, disputes the payment, and hides anonymous identity', async () => {
    const payment = (await createPayment()).body.payment

    const filed = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .field('category', 'Payment not received')
      .field('description', 'Six days of work at the Sanganer site have not been paid yet.')
      .field('paymentId', payment.id)
      .field('anonymous', 'true')
      .attach('evidence', PNG, { filename: 'site-photo.png', contentType: 'image/png' })
    assert.equal(filed.status, 201, JSON.stringify(filed.body))
    const c = filed.body.complaint
    assert.match(c.ref, /^KS-C-\d+$/)
    assert.equal(c.against, 'Sharma Constructions')
    assert.equal(c.amount, 4500)
    assert.equal(c.paymentRef, payment.ref)
    assert.equal(c.evidence.length, 1)
    assert.equal(c.evidence[0].storageKey, undefined)
    assert.equal(c.sla.state, 'running')

    const disputed = await request(app).get(`/api/payments/${payment.id}`).set(as('employer'))
    assert.equal(disputed.body.payment.status, 'disputed')
    assert.equal(disputed.body.payment.complaintId, c.id)

    const duplicate = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .send({ category: 'Payment not received', description: 'Filing a second time for the same payment.', paymentId: payment.id })
    assert.equal(duplicate.status, 409)

    // The employer sees it as a respondent, without the worker's identity or evidence
    const against = await request(app).get('/api/complaints?scope=against').set(as('employer'))
    assert.equal(against.body.complaints.length, 1)
    assert.equal(against.body.complaints[0].complainant.name, 'Anonymous')
    assert.equal(against.body.complaints[0].evidence.length, 0)
    const evidenceAsRespondent = await request(app)
      .get(`/api/complaints/${c.id}/evidence/${c.evidence[0].id}`)
      .set(as('employer'))
    assert.equal(evidenceAsRespondent.status, 404)

    // Strangers cannot see it at all
    assert.equal((await request(app).get(`/api/complaints/${c.id}`).set(as('worker2'))).status, 404)
    assert.equal((await request(app).get(`/api/complaints/${c.id}`).set(as('employer2'))).status, 404)

    const download = await request(app).get(`/api/complaints/${c.id}/evidence/${c.evidence[0].id}`).set(as('worker'))
    assert.equal(download.status, 200)
    assert.equal(download.headers['content-type'], 'image/png')

    // Respondent replies, admin sees the full identity
    const reply = await request(app)
      .post(`/api/complaints/${c.id}/comments`)
      .set(as('employer'))
      .send({ message: 'Payment was delayed by the bank; transferring today.' })
    assert.equal(reply.status, 201)
    assert.equal(reply.body.complaint.timeline.at(-1).type, 'response')
    const adminView = await request(app).get(`/api/complaints/${c.id}`).set(as('admin'))
    assert.equal(adminView.body.complaint.complainant.name, 'Ramesh Kumar')
  })

  it('validates input, rejects bad evidence, and links complaints against a Worker ID', async () => {
    const short = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .send({ category: 'Other', against: 'Someone', description: 'Too short' })
    assert.equal(short.status, 422)

    const noAgainst = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .send({ category: 'Other', description: 'Something happened that needs attention.' })
    assert.equal(noAgainst.status, 422)

    const fakeImage = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .field('category', 'Other')
      .field('against', 'Some contractor')
      .field('description', 'Attaching a file that is not really an image.')
      .attach('evidence', Buffer.from('not an image at all'), { filename: 'x.png', contentType: 'image/png' })
    assert.equal(fakeImage.status, 422)

    const adminFiling = await request(app)
      .post('/api/complaints')
      .set(as('admin'))
      .send({ category: 'Other', against: 'X', description: 'Admins do not file complaints here.' })
    assert.equal(adminFiling.status, 403)

    const noShow = await request(app)
      .post('/api/complaints')
      .set(as('employer'))
      .send({
        category: 'Worker no-show',
        against: 'KS-RJ-2026-004513',
        amount: 1000,
        description: 'Worker took a ₹1,000 advance and did not come to the site.',
      })
    assert.equal(noShow.status, 201)
    assert.equal(noShow.body.complaint.against, 'Sunita Devi (KS-RJ-2026-004513)')
    assert.equal(noShow.body.complaint.againstLinked, true)
    assert.equal(noShow.body.complaint.priority, 'medium')

    const harassment = await request(app)
      .post('/api/complaints')
      .set(as('worker'))
      .send({ category: 'Harassment or abuse', against: 'Site supervisor', description: 'Verbal abuse every morning at roll call.' })
    assert.equal(harassment.body.complaint.priority, 'critical')

    const seenByWorker2 = await request(app).get('/api/complaints?scope=against').set(as('worker2'))
    assert.equal(seenByWorker2.body.complaints.length, 1)
  })

  it('lets admins review, escalate, resolve and reopen cases, settling the linked payment', async () => {
    const payment = (await createPayment()).body.payment
    const c = (
      await request(app)
        .post('/api/complaints')
        .set(as('worker'))
        .send({ category: 'Payment not received', description: 'Wages for last week are still unpaid.', paymentId: payment.id })
    ).body.complaint

    const workerPatch = await request(app).patch(`/api/complaints/${c.id}`).set(as('worker')).send({ status: 'resolved' })
    assert.equal(workerPatch.status, 403)

    const review = await request(app).patch(`/api/complaints/${c.id}`).set(as('admin')).send({ status: 'in-review' })
    assert.equal(review.status, 200)
    assert.equal(review.body.complaint.assigned, true)

    const internal = await request(app)
      .post(`/api/complaints/${c.id}/comments`)
      .set(as('admin'))
      .send({ message: 'Called the employer, awaiting bank proof.', internal: true })
    assert.equal(internal.status, 201)
    const workerView = await request(app).get(`/api/complaints/${c.id}`).set(as('worker'))
    assert.ok(!workerView.body.complaint.timeline.some((e) => e.internal))
    const workerInternal = await request(app)
      .post(`/api/complaints/${c.id}/comments`)
      .set(as('worker'))
      .send({ message: 'trying internal', internal: true })
    assert.equal(workerInternal.status, 403)

    const noOutcome = await request(app).patch(`/api/complaints/${c.id}`).set(as('admin')).send({ status: 'resolved' })
    assert.equal(noOutcome.status, 422)

    const resolved = await request(app)
      .patch(`/api/complaints/${c.id}`)
      .set(as('admin'))
      .send({ status: 'resolved', outcome: 'Paid in full', note: 'Employer paid ₹4,500 via UPI; worker confirmed.' })
    assert.equal(resolved.status, 200)
    assert.equal(resolved.body.complaint.resolution.outcome, 'Paid in full')
    assert.equal(resolved.body.complaint.sla.state, 'closed')

    const settled = await request(app).get(`/api/payments/${payment.id}`).set(as('worker'))
    assert.equal(settled.body.payment.status, 'paid')

    const closedComment = await request(app)
      .post(`/api/complaints/${c.id}/comments`)
      .set(as('worker'))
      .send({ message: 'Thank you!' })
    assert.equal(closedComment.status, 409)

    const stats = await request(app).get('/api/complaints/stats').set(as('admin'))
    assert.equal(stats.status, 200)
    assert.equal(stats.body.stats.byStatus.resolved, 1)
    assert.equal(stats.body.stats.wagesRecovered, 4500)
    assert.equal((await request(app).get('/api/complaints/stats').set(as('worker'))).status, 403)

    const reopened = await request(app)
      .patch(`/api/complaints/${c.id}`)
      .set(as('admin'))
      .send({ status: 'in-review', note: 'Worker reports only part was paid.' })
    assert.equal(reopened.status, 200)
    assert.equal(reopened.body.complaint.resolution, null)
  })

  it('returns a disputed payment to its earlier status when the complaint is not upheld', async () => {
    const payment = (await createPayment()).body.payment
    await request(app).patch(`/api/payments/${payment.id}/status`).set(as('employer')).send({ status: 'processing' })
    const c = (
      await request(app)
        .post('/api/complaints')
        .set(as('worker'))
        .send({ category: 'Wage lower than agreed', description: 'Rate should have been ₹900 a day.', paymentId: payment.id })
    ).body.complaint

    await request(app)
      .patch(`/api/complaints/${c.id}`)
      .set(as('admin'))
      .send({ status: 'resolved', outcome: 'Complaint not upheld', note: 'Job post shows ₹800/day.' })
    const after = await request(app).get(`/api/payments/${payment.id}`).set(as('worker'))
    assert.equal(after.body.payment.status, 'processing')
  })
})

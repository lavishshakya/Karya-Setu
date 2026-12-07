import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
import {
  clearDatabase,
  createProvisionedUser,
  createTestHarness,
  obtainOtpProof,
} from './helpers.js'

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

let harness

before(async () => {
  harness = await createTestHarness({ maxUploadBytes: 1024 * 64 })
})

after(async () => {
  await harness.cleanup()
})

beforeEach(async () => {
  await clearDatabase()
})

async function signupWorker(phone = '9829041212') {
  const otpProof = await obtainOtpProof(harness.app, phone)
  const res = await request(harness.app).post('/api/auth/register').send({
    role: 'worker',
    name: 'Ramesh Kumar',
    phone,
    password: 'worker strong passphrase',
    district: 'Jaipur',
    skill: 'Mason',
    experience: 6,
    otpProof,
  })
  return res.body
}

async function signupEmployer(phone = '9414022871') {
  const otpProof = await obtainOtpProof(harness.app, phone)
  const res = await request(harness.app).post('/api/auth/register').send({
    role: 'employer',
    contractor: false,
    name: 'Anil Sharma',
    phone,
    password: 'employer strong passphrase',
    district: 'Jaipur',
    company: 'Sharma Constructions',
    otpProof,
  })
  return res.body
}

describe('Profiles, mass assignment & RBAC', () => {
  it('persists worker and employer profiles and blocks mass-assignment and cross-role access', async () => {
    const worker = await signupWorker()
    const employer = await signupEmployer()
    await createProvisionedUser({
      name: 'Priya Nair',
      phone: '+919000000001',
      password: 'admin strong passphrase 1',
      role: 'admin',
      config: harness.config,
    })
    const adminLogin = await request(harness.app).post('/api/auth/login').send({
      identifier: '9000000001',
      password: 'admin strong passphrase 1',
    })

    // Admin cannot call worker/employer profile endpoint
    const adminProf = await request(harness.app)
      .get('/api/users/me/profile')
      .set('Authorization', `Bearer ${adminLogin.body.token}`)
    assert.equal(adminProf.status, 403)

    // Worker updates allowlisted fields
    const patched = await request(harness.app)
      .patch('/api/users/me/profile')
      .set('Authorization', `Bearer ${worker.token}`)
      .send({
        about: 'Experienced mason in Jaipur.',
        expectedWage: 800,
        skills: [
          { name: 'Mason', level: 90 },
          { name: 'Plastering', level: 75 },
        ],
        requestPoliceVerification: true,
      })
    assert.equal(patched.status, 200)
    assert.equal(patched.body.profile.about, 'Experienced mason in Jaipur.')
    assert.equal(patched.body.profile.expectedWage, 800)
    assert.equal(patched.body.profile.verification.police, 'requested')

    // Reload profile verifies persistence
    const reloaded = await request(harness.app)
      .get('/api/users/me/profile')
      .set('Authorization', `Bearer ${worker.token}`)
    assert.equal(reloaded.status, 200)
    assert.equal(reloaded.body.profile.about, 'Experienced mason in Jaipur.')
    assert.equal(reloaded.body.profile.skills.length, 2)

    // Mass-assignment attempts blocked
    for (const badPayload of [
      { verified: true },
      { role: 'admin' },
      { status: 'suspended' },
      { rating: 5 },
      { workerId: 'KS-FAKE-999' },
    ]) {
      const attempt = await request(harness.app)
        .patch('/api/users/me/profile')
        .set('Authorization', `Bearer ${worker.token}`)
        .send(badPayload)
      assert.equal(attempt.status, 403)
    }

    // Employer profile persists
    const empPatch = await request(harness.app)
      .patch('/api/users/me/profile')
      .set('Authorization', `Bearer ${employer.token}`)
      .send({
        company: 'Sharma Builders Pvt Ltd',
        gstin: '08abcde1234f1z5',
        about: 'Weekly UPI payouts.',
      })
    assert.equal(empPatch.status, 200)
    assert.equal(empPatch.body.profile.company, 'Sharma Builders Pvt Ltd')
    assert.equal(empPatch.body.profile.gstin, '08ABCDE1234F1Z5')
    assert.equal(empPatch.body.profile.verified, false)
  })
})

describe('Private document uploads & public QR verification', () => {
  it('validates file magic bytes, enforces private download authorization, and never exposes internal keys', async () => {
    const worker = await signupWorker('9829041212')
    const otherWorker = await signupWorker('9829041213')
    await createProvisionedUser({
      name: 'Priya Nair',
      phone: '+919000000001',
      password: 'admin strong passphrase 1',
      role: 'admin',
      config: harness.config,
    })
    const adminLogin = await request(harness.app).post('/api/auth/login').send({
      identifier: '9000000001',
      password: 'admin strong passphrase 1',
    })

    // Fake PNG (text content disguised as image/png) rejected
    const fakePng = await request(harness.app)
      .post('/api/users/me/documents')
      .set('Authorization', `Bearer ${worker.token}`)
      .field('docType', 'aadhaar_kyc')
      .attach('file', Buffer.from('not actually a png file'), {
        filename: 'fake.png',
        contentType: 'image/png',
      })
    assert.equal(fakePng.status, 422)

    // Wrong docType for worker rejected
    const wrongDocType = await request(harness.app)
      .post('/api/users/me/documents')
      .set('Authorization', `Bearer ${worker.token}`)
      .field('docType', 'labour_licence')
      .attach('file', VALID_PNG_BYTES, { filename: 'id.png', contentType: 'image/png' })
    assert.equal(wrongDocType.status, 403)

    // Oversized file rejected (> 64KB in test harness)
    const tooBig = await request(harness.app)
      .post('/api/users/me/documents')
      .set('Authorization', `Bearer ${worker.token}`)
      .field('docType', 'aadhaar_kyc')
      .attach('file', Buffer.concat([VALID_PNG_BYTES, Buffer.alloc(70 * 1024)]), {
        filename: 'big.png',
        contentType: 'image/png',
      })
    assert.equal(tooBig.status, 400)

    // Valid upload succeeds as pending and omits storageKey
    const okUpload = await request(harness.app)
      .post('/api/users/me/documents')
      .set('Authorization', `Bearer ${worker.token}`)
      .field('docType', 'aadhaar_kyc')
      .attach('file', VALID_PNG_BYTES, { filename: 'aadhaar-masked.png', contentType: 'image/png' })
    assert.equal(okUpload.status, 201)
    assert.equal(okUpload.body.document.status, 'pending')
    assert.equal(okUpload.body.document.storageKey, undefined)
    assert.equal(okUpload.body.document.sha256, undefined)

    const docId = okUpload.body.document.id

    // Owner can retrieve
    const ownerGet = await request(harness.app)
      .get(`/api/users/me/documents/${docId}`)
      .set('Authorization', `Bearer ${worker.token}`)
    assert.equal(ownerGet.status, 200)
    assert.equal(ownerGet.headers['content-type'], 'image/png')

    // Other user forbidden
    const otherGet = await request(harness.app)
      .get(`/api/users/me/documents/${docId}`)
      .set('Authorization', `Bearer ${otherWorker.token}`)
    assert.equal(otherGet.status, 403)

    // Admin reviewer authorized
    const adminGet = await request(harness.app)
      .get(`/api/users/me/documents/${docId}`)
      .set('Authorization', `Bearer ${adminLogin.body.token}`)
    assert.equal(adminGet.status, 200)

    // Public QR verification returns non-PII summary
    const qrRes = await request(harness.app).get(`/api/verify/${worker.user.workerId}`)
    assert.equal(qrRes.status, 200)
    assert.equal(qrRes.body.worker.workerId, worker.user.workerId)
    assert.equal(qrRes.body.worker.phone, undefined)
    assert.equal(qrRes.body.worker.email, undefined)
    assert.equal(qrRes.body.worker.address, undefined)

    const missingQr = await request(harness.app).get('/api/verify/KS-RJ-2026-000000')
    assert.equal(missingQr.status, 404)
  })
})

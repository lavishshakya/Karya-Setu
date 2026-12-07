import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config/env.js'
import { User } from '../src/models/User.js'
import { getTestCapturedOtp } from '../src/services/otpService.js'
import {
  clearDatabase,
  createProvisionedUser,
  createTestHarness,
  obtainOtpProof,
  OtpChallenge,
  signTestJwt,
} from './helpers.js'

let harness

before(async () => {
  harness = await createTestHarness()
})

after(async () => {
  await harness.cleanup()
})

beforeEach(async () => {
  await clearDatabase()
})

describe('Health & Auth foundation', () => {
  it('returns 200 on /health and /api/health when DB is connected', async () => {
    const res1 = await request(harness.app).get('/health')
    assert.equal(res1.status, 200)
    assert.equal(res1.body.status, 'ok')
    assert.equal(res1.body.dbConnected, true)

    const res2 = await request(harness.app).get('/api/health')
    assert.equal(res2.status, 200)
    assert.equal(res2.body.status, 'ok')
  })

  it('fails closed when OTP_PROVIDER=disabled', async () => {
    const disabledConfig = loadConfig({
      nodeEnv: 'test',
      mongodbUri: harness.config.mongodbUri,
      jwtAccessSecret: harness.config.jwt.accessSecret,
      otpPepper: harness.config.otp.pepper,
      otpProvider: 'disabled',
    })
    const disabledApp = createApp(disabledConfig)
    const res = await request(disabledApp).post('/api/auth/otp/request').send({ phone: '9829041212' })
    assert.equal(res.status, 503)
    assert.equal(res.body.code, 'OTP_PROVIDER_UNCONFIGURED')
  })
})

describe('OTP verification & Registration security', () => {
  it('enforces OTP cooldown, attempt limits, expiry, and proof binding', async () => {
    const req1 = await request(harness.app).post('/api/auth/otp/request').send({ phone: '9829041212' })
    assert.equal(req1.status, 200)
    assert.equal(req1.body.sent, true)
    assert.equal(req1.body.code, undefined)

    // Immediate resend hits cooldown
    const req2 = await request(harness.app).post('/api/auth/otp/request').send({ phone: '9829041212' })
    assert.equal(req2.status, 429)

    // Wrong OTP rejected
    const bad = await request(harness.app)
      .post('/api/auth/otp/verify')
      .send({ phone: '9829041212', code: '000000' })
    assert.equal(bad.status, 400)

    // Exhaust attempts (max 5 total)
    for (let i = 0; i < 4; i++) {
      await request(harness.app).post('/api/auth/otp/verify').send({ phone: '9829041212', code: '000000' })
    }
    const locked = await request(harness.app)
      .post('/api/auth/otp/verify')
      .send({ phone: '9829041212', code: getTestCapturedOtp('9829041212') })
    assert.equal(locked.status, 429)

    // Expired OTP rejected
    await clearDatabase()
    await request(harness.app).post('/api/auth/otp/request').send({ phone: '9829041213' })
    await OtpChallenge.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    const expired = await request(harness.app)
      .post('/api/auth/otp/verify')
      .send({ phone: '9829041213', code: getTestCapturedOtp('9829041213') })
    assert.equal(expired.status, 400)
  })

  it('registers worker, employer, and contractor while blocking privileged roles, weak passwords, duplicates, and proof replay', async () => {
    const proofWorker = await obtainOtpProof(harness.app, '9829041212')

    // Reject privileged role signup
    const adminAttempt = await request(harness.app).post('/api/auth/register').send({
      role: 'admin',
      name: 'Fake Admin',
      phone: '9829041212',
      password: 'correct horse battery staple',
      otpProof: proofWorker,
    })
    assert.equal(adminAttempt.status, 403)

    const panchayatAttempt = await request(harness.app).post('/api/auth/register').send({
      role: 'panchayat',
      name: 'Fake Sarpanch',
      phone: '9829041212',
      password: 'correct horse battery staple',
      otpProof: proofWorker,
    })
    assert.equal(panchayatAttempt.status, 403)

    // Reject weak password (<12 chars) and >72 byte password
    const weakRes = await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Kumar',
      phone: '9829041212',
      password: 'short',
      skill: 'Mason',
      otpProof: proofWorker,
    })
    assert.equal(weakRes.status, 422)

    const longRes = await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Kumar',
      phone: '9829041212',
      password: 'a'.repeat(73),
      skill: 'Mason',
      otpProof: proofWorker,
    })
    assert.equal(longRes.status, 422)

    // Proof bound to different phone cannot register
    const wrongPhoneRes = await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Kumar',
      phone: '9829049999',
      password: 'rural bridge passphrase 2026',
      skill: 'Mason',
      otpProof: proofWorker,
    })
    assert.equal(wrongPhoneRes.status, 400)

    // Valid worker signup with passphrase
    const okWorker = await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Kumar',
      phone: '98290 41212',
      email: 'Ramesh@Example.IN',
      password: 'rural bridge passphrase 2026',
      district: 'Jaipur',
      skill: 'Mason',
      experience: 5,
      otpProof: proofWorker,
    })
    assert.equal(okWorker.status, 201)
    assert.ok(okWorker.body.token)
    assert.equal(okWorker.body.user.role, 'worker')
    assert.equal(okWorker.body.user.verified, false)
    assert.equal(okWorker.body.user.passwordHash, undefined)
    assert.match(okWorker.body.user.workerId, /^KS-RJ-\d{4}-\d{6}$/)
    assert.ok(okWorker.headers['set-cookie']?.[0]?.includes('ks_refresh='))

    // Replay same proof rejected
    const replayRes = await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Clone',
      phone: '9829041212',
      password: 'rural bridge passphrase 2026',
      skill: 'Mason',
      otpProof: proofWorker,
    })
    assert.equal(replayRes.status, 409)

    // Duplicate normalized email rejected
    const proof2 = await obtainOtpProof(harness.app, '9829041219')
    const dupEmail = await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Another Worker',
      phone: '9829041219',
      email: 'ramesh@example.in',
      password: 'another valid passphrase',
      skill: 'Painter',
      otpProof: proof2,
    })
    assert.equal(dupEmail.status, 409)

    // Contractor registration (employer + contractor=true)
    const proofEmployer = await obtainOtpProof(harness.app, '9414022871')
    const okEmployer = await request(harness.app).post('/api/auth/register').send({
      role: 'employer',
      contractor: true,
      name: 'Anil Sharma',
      phone: '9414022871',
      password: 'sharma constructions pass',
      district: 'Jaipur',
      company: 'Sharma Constructions',
      gstin: '08ABCDE1234F1Z5',
      otpProof: proofEmployer,
    })
    assert.equal(okEmployer.status, 201)
    assert.equal(okEmployer.body.user.role, 'employer')
    assert.equal(okEmployer.body.user.contractor, true)
    assert.equal(okEmployer.body.user.company, 'Sharma Constructions')
  })
})

describe('Login, JWT validation, refresh rotation, logout & password change', () => {
  it('authenticates valid users, rejects wrong credentials/role hints/suspended users, and validates JWT', async () => {
    const proof = await obtainOtpProof(harness.app, '9829041212')
    await request(harness.app).post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Kumar',
      phone: '9829041212',
      email: 'ramesh@example.in',
      password: 'correct worker passphrase',
      skill: 'Mason',
      otpProof: proof,
    })

    // Login by email
    const loginEmail = await request(harness.app).post('/api/auth/login').send({
      identifier: 'RAMESH@EXAMPLE.IN',
      password: 'correct worker passphrase',
      role: 'worker',
    })
    assert.equal(loginEmail.status, 200)
    assert.equal(loginEmail.body.user.role, 'worker')

    // Wrong password
    const badPass = await request(harness.app).post('/api/auth/login').send({
      identifier: '9829041212',
      password: 'wrong password here',
      role: 'worker',
    })
    assert.equal(badPass.status, 401)

    // Role hint mismatch rejected generically
    const roleMismatch = await request(harness.app).post('/api/auth/login').send({
      identifier: '9829041212',
      password: 'correct worker passphrase',
      role: 'admin',
    })
    assert.equal(roleMismatch.status, 401)

    // Provisioned admin & panchayat login
    await createProvisionedUser({
      name: 'Priya Nair',
      phone: '+919000000001',
      email: 'priya@karyasetu.in',
      password: 'admin strong passphrase 1',
      role: 'admin',
      config: harness.config,
    })
    const adminLogin = await request(harness.app).post('/api/auth/login').send({
      identifier: '9000000001',
      password: 'admin strong passphrase 1',
      role: 'admin',
    })
    assert.equal(adminLogin.status, 200)
    assert.equal(adminLogin.body.user.role, 'admin')

    // Missing / tampered / expired JWT rejected
    const noAuth = await request(harness.app).get('/api/auth/me')
    assert.equal(noAuth.status, 401)

    const tampered = await request(harness.app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginEmail.body.token}tamper`)
    assert.equal(tampered.status, 401)

    const expiredJwt = signTestJwt(
      { role: 'worker', tv: 0 },
      harness.config.jwt.accessSecret,
      {
        algorithm: 'HS256',
        subject: loginEmail.body.user.id,
        issuer: harness.config.jwt.issuer,
        audience: harness.config.jwt.audience,
        expiresIn: -10,
      },
    )
    const expRes = await request(harness.app).get('/api/auth/me').set('Authorization', `Bearer ${expiredJwt}`)
    assert.equal(expRes.status, 401)

    // Suspended user blocked from login and existing JWT
    await User.updateOne({ _id: loginEmail.body.user.id }, { $set: { status: 'suspended' } })
    const suspendedMe = await request(harness.app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginEmail.body.token}`)
    assert.equal(suspendedMe.status, 403)

    const suspendedLogin = await request(harness.app).post('/api/auth/login').send({
      identifier: '9829041212',
      password: 'correct worker passphrase',
    })
    assert.equal(suspendedLogin.status, 403)
  })

  it('rotates refresh tokens, detects refresh replay, revokes on logout, and invalidates sessions on password change', async () => {
    const proof = await obtainOtpProof(harness.app, '9829041212')
    const agent = harness.agent()
    const reg = await agent.post('/api/auth/register').send({
      role: 'worker',
      name: 'Ramesh Kumar',
      phone: '9829041212',
      password: 'initial strong passphrase',
      skill: 'Mason',
      otpProof: proof,
    })
    const initialCookie = reg.headers['set-cookie'][0]
    const initialAccess = reg.body.token

    // Cross-origin refresh rejected
    const badOrigin = await agent.post('/api/auth/refresh').set('Origin', 'https://evil.example')
    assert.equal(badOrigin.status, 403)

    // Valid refresh rotates cookie
    const ref1 = await agent.post('/api/auth/refresh').set('Origin', 'http://localhost:5173')
    assert.equal(ref1.status, 200)
    assert.ok(ref1.body.token)

    // Replay old initial cookie -> 401 AND revokes entire family (so agent's new cookie also fails)
    const replay = await request(harness.app).post('/api/auth/refresh').set('Cookie', initialCookie)
    assert.equal(replay.status, 401)
    assert.equal(replay.body.code, 'REFRESH_REUSE_DETECTED')

    const afterReplay = await agent.post('/api/auth/refresh')
    assert.equal(afterReplay.status, 401)

    // Fresh login -> password change invalidates access token + refresh session
    const loginRes = await agent.post('/api/auth/login').send({
      identifier: '9829041212',
      password: 'initial strong passphrase',
    })
    const tokenBeforeChange = loginRes.body.token

    const wrongCur = await agent
      .patch('/api/auth/password')
      .set('Authorization', `Bearer ${tokenBeforeChange}`)
      .send({ currentPassword: 'wrong current password', newPassword: 'updated strong passphrase' })
    assert.equal(wrongCur.status, 401)

    const changed = await agent
      .patch('/api/auth/password')
      .set('Authorization', `Bearer ${tokenBeforeChange}`)
      .send({ currentPassword: 'initial strong passphrase', newPassword: 'updated strong passphrase' })
    assert.equal(changed.status, 200)

    // Prior access token immediately rejected due to tokenVersion increment
    const oldTokenMe = await request(harness.app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tokenBeforeChange}`)
    assert.equal(oldTokenMe.status, 401)

    // Prior refresh revoked
    const refreshAfterPass = await agent.post('/api/auth/refresh')
    assert.equal(refreshAfterPass.status, 401)

    // New password works and logout revokes
    const newLogin = await agent.post('/api/auth/login').send({
      identifier: '9829041212',
      password: 'updated strong passphrase',
    })
    assert.equal(newLogin.status, 200)

    const out = await agent.post('/api/auth/logout')
    assert.equal(out.status, 204)

    const afterLogout = await agent.post('/api/auth/refresh')
    assert.equal(afterLogout.status, 401)
  })
})

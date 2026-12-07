import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { MongoMemoryServer } from 'mongodb-memory-server'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { connectDb, disconnectDb } from '../src/config/db.js'
import { loadConfig } from '../src/config/env.js'
import { OtpChallenge } from '../src/models/OtpChallenge.js'
import { User } from '../src/models/User.js'
import { clearTestCapturedOtps, getTestCapturedOtp } from '../src/services/otpService.js'

export async function createTestHarness(configOverrides = {}) {
  const mongo = await MongoMemoryServer.create()
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ks-test-uploads-'))

  process.env.NODE_ENV = 'test'
  const config = loadConfig({
    nodeEnv: 'test',
    mongodbUri: mongo.getUri(),
    jwtAccessSecret: 'test-access-secret-minimum-32-characters-long',
    otpPepper: 'test-otp-pepper-minimum-32-characters-long',
    otpProvider: 'test',
    otpResendCooldownSeconds: 30,
    bcryptCost: 4,
    uploadDir,
    ...configOverrides,
  })

  await connectDb(config.mongodbUri)
  const app = createApp(config)

  return {
    app,
    config,
    agent: () => request.agent(app),
    async cleanup() {
      clearTestCapturedOtps()
      await disconnectDb()
      await mongo.stop()
      await fs.rm(uploadDir, { recursive: true, force: true })
    },
  }
}

export async function clearDatabase() {
  clearTestCapturedOtps()
  const collections = Object.values((await import('mongoose')).default.connection.collections)
  await Promise.all(collections.map((c) => c.deleteMany({})))
}

export async function obtainOtpProof(app, phone, purpose = 'register') {
  const reqRes = await request(app).post('/api/auth/otp/request').send({ phone, purpose })
  if (reqRes.status !== 200) {
    throw new Error(`OTP request failed (${reqRes.status}): ${JSON.stringify(reqRes.body)}`)
  }
  const code = getTestCapturedOtp(phone, purpose)
  const verifyRes = await request(app).post('/api/auth/otp/verify').send({ phone, purpose, code })
  if (verifyRes.status !== 200) {
    throw new Error(`OTP verify failed (${verifyRes.status}): ${JSON.stringify(verifyRes.body)}`)
  }
  return verifyRes.body.otpProof
}

export async function createProvisionedUser({ name, phone, email, password, role, extra = {}, config }) {
  const passwordHash = await bcrypt.hash(password, config.bcryptCost)
  return User.create({
    name,
    phone,
    ...(email ? { email } : {}),
    passwordHash,
    role,
    status: 'active',
    phoneVerified: true,
    verified: true,
    ...extra,
  })
}

export function signTestJwt(payload, secret, options = {}) {
  return jwt.sign(payload, secret, options)
}

export { OtpChallenge }

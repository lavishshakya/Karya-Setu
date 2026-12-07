import crypto from 'node:crypto'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { AppError } from '../utils/errors.js'
import { normalizePhone } from '../utils/normalize.js'

const testCapturedOtps = new Map()

export function getTestCapturedOtp(phone, purpose = 'register') {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('getTestCapturedOtp may only be called in NODE_ENV=test.')
  }
  const normalized = normalizePhone(phone)
  return testCapturedOtps.get(`${normalized}:${purpose}`) || null
}

export function clearTestCapturedOtps() {
  testCapturedOtps.clear()
}

function hmacDigest(pepper, ...parts) {
  return crypto.createHmac('sha256', pepper).update(parts.join('|')).digest('hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

async function dispatchOtp({ phone, purpose, code, config }) {
  const provider = config.otp.provider
  if (provider === 'disabled') {
    throw new AppError(
      503,
      'OTP_PROVIDER_UNCONFIGURED',
      'Phone OTP verification is not configured on this server.',
    )
  }
  if (provider === 'test') {
    testCapturedOtps.set(`${phone}:${purpose}`, code)
    return
  }
  if (provider === 'console') {
    // Dev-only convenience log; never sent to HTTP clients.
    console.info(`[dev-otp] purpose=${purpose} phone=${phone} code=${code}`)
    return
  }
  throw new AppError(503, 'OTP_PROVIDER_UNSUPPORTED', 'Configured OTP provider is not supported.')
}

export async function requestOtp({ phone: rawPhone, purpose = 'register', config }) {
  if (config.otp.provider === 'disabled') {
    throw new AppError(
      503,
      'OTP_PROVIDER_UNCONFIGURED',
      'Phone OTP verification is not configured on this server.',
    )
  }

  const phone = normalizePhone(rawPhone)
  const now = new Date()

  const latest = await OtpChallenge.findOne({ phone, purpose, consumedAt: null }).sort({ createdAt: -1 })
  if (latest && latest.lastSentAt) {
    const elapsedSec = (now.getTime() - latest.lastSentAt.getTime()) / 1000
    if (elapsedSec < config.otp.resendCooldownSeconds && latest.expiresAt > now) {
      const waitSec = Math.ceil(config.otp.resendCooldownSeconds - elapsedSec)
      throw new AppError(429, 'OTP_COOLDOWN', `Please wait ${waitSec}s before requesting another OTP.`)
    }
  }

  const code = String(crypto.randomInt(100000, 1000000))
  const codeHash = hmacDigest(config.otp.pepper, phone, purpose, code)
  const expiresAt = new Date(now.getTime() + config.otp.ttlSeconds * 1000)

  await OtpChallenge.updateMany(
    { phone, purpose, consumedAt: null },
    { $set: { consumedAt: now } },
  )

  await OtpChallenge.create({
    phone,
    purpose,
    codeHash,
    expiresAt,
    resendCount: (latest?.resendCount ?? -1) + 1,
    lastSentAt: now,
  })

  await dispatchOtp({ phone, purpose, code, config })

  return {
    sent: true,
    expiresInSeconds: config.otp.ttlSeconds,
    resendAfterSeconds: config.otp.resendCooldownSeconds,
  }
}

export async function verifyOtp({ phone: rawPhone, purpose = 'register', code, config }) {
  const phone = normalizePhone(rawPhone)
  const trimmedCode = typeof code === 'string' ? code.trim() : ''
  if (!/^\d{6}$/.test(trimmedCode)) {
    throw new AppError(422, 'INVALID_OTP_FORMAT', 'Enter a valid 6-digit OTP.')
  }

  const now = new Date()
  const challenge = await OtpChallenge.findOne({
    phone,
    purpose,
    consumedAt: null,
    verifiedAt: null,
  }).sort({ createdAt: -1 })

  if (!challenge || challenge.expiresAt <= now) {
    throw new AppError(400, 'OTP_EXPIRED', 'OTP has expired or is invalid. Please request a new code.')
  }

  if (challenge.attempts >= config.otp.maxAttempts) {
    throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Too many incorrect OTP attempts. Request a new code.')
  }

  const updated = await OtpChallenge.findOneAndUpdate(
    {
      _id: challenge._id,
      consumedAt: null,
      verifiedAt: null,
      attempts: { $lt: config.otp.maxAttempts },
    },
    { $inc: { attempts: 1 } },
    { new: true },
  )

  if (!updated) {
    throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Too many incorrect OTP attempts. Request a new code.')
  }

  const candidateHash = hmacDigest(config.otp.pepper, phone, purpose, trimmedCode)
  if (!safeEqualHex(candidateHash, updated.codeHash)) {
    throw new AppError(400, 'INVALID_OTP', 'Incorrect OTP code.')
  }

  const otpProof = crypto.randomBytes(32).toString('base64url')
  const proofHash = hmacDigest(config.otp.pepper, 'proof', phone, purpose, otpProof)
  const proofExpiresAt = new Date(now.getTime() + config.otp.proofTtlSeconds * 1000)

  const finalized = await OtpChallenge.findOneAndUpdate(
    { _id: updated._id, consumedAt: null, verifiedAt: null },
    {
      $set: {
        verifiedAt: now,
        proofHash,
        expiresAt: proofExpiresAt,
      },
    },
    { new: true },
  )

  if (!finalized) {
    throw new AppError(400, 'OTP_ALREADY_USED', 'This OTP has already been verified. Request a new code.')
  }

  return {
    verified: true,
    otpProof,
    expiresInSeconds: config.otp.proofTtlSeconds,
  }
}

export async function consumeOtpProof({ phone: rawPhone, purpose = 'register', otpProof, config }) {
  const phone = normalizePhone(rawPhone)
  if (!otpProof || typeof otpProof !== 'string') {
    throw new AppError(400, 'OTP_PROOF_REQUIRED', 'Complete phone OTP verification before registering.')
  }

  const now = new Date()
  const proofHash = hmacDigest(config.otp.pepper, 'proof', phone, purpose, otpProof)
  const consumed = await OtpChallenge.findOneAndUpdate(
    {
      phone,
      purpose,
      proofHash,
      verifiedAt: { $ne: null },
      consumedAt: null,
      expiresAt: { $gt: now },
    },
    { $set: { consumedAt: now } },
    { new: true },
  )

  if (!consumed) {
    throw new AppError(
      400,
      'INVALID_OTP_PROOF',
      'Phone verification expired or invalid. Please verify your mobile number again.',
    )
  }

  return consumed
}

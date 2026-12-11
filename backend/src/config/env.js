import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const backendRoot = path.resolve(__dirname, '../..')

if (process.env.NODE_ENV !== 'test') {
  dotenv.config({ path: path.join(backendRoot, '.env') })
}

function toInt(value, fallback) {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function loadConfig(overrides = {}) {
  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development'
  const isProd = nodeEnv === 'production'
  const isTest = nodeEnv === 'test'

  const clientOriginsRaw = overrides.clientOrigin ?? process.env.CLIENT_ORIGIN ?? 'http://localhost:5173'
  const clientOrigins = clientOriginsRaw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)

  const jwtAccessSecret = overrides.jwtAccessSecret ?? process.env.JWT_ACCESS_SECRET ?? ''
  if (!jwtAccessSecret || jwtAccessSecret.length < 32) {
    throw new Error('JWT_ACCESS_SECRET must be set and at least 32 characters long.')
  }

  const otpPepper = overrides.otpPepper ?? process.env.OTP_PEPPER ?? ''
  if (!otpPepper || otpPepper.length < 32) {
    throw new Error('OTP_PEPPER must be set and at least 32 characters long.')
  }

  const otpProvider = (overrides.otpProvider ?? process.env.OTP_PROVIDER ?? (isTest ? 'test' : 'disabled')).toLowerCase()
  if (isProd && (otpProvider === 'test' || otpProvider === 'console')) {
    throw new Error(`OTP_PROVIDER="${otpProvider}" is not permitted in production.`)
  }

  const uploadDirRaw = overrides.uploadDir ?? process.env.UPLOAD_DIR ?? './storage/verification-docs'
  const uploadDir = path.isAbsolute(uploadDirRaw) ? uploadDirRaw : path.resolve(backendRoot, uploadDirRaw)

  const complaintDirRaw =
    overrides.complaintUploadDir ?? process.env.COMPLAINT_UPLOAD_DIR ?? './storage/complaint-evidence'
  const complaintUploadDir = path.isAbsolute(complaintDirRaw)
    ? complaintDirRaw
    : path.resolve(backendRoot, complaintDirRaw)

  return {
    nodeEnv,
    isProd,
    isTest,
    port: toInt(overrides.port ?? process.env.PORT, 5000),
    clientOrigins,
    mongodbUri: overrides.mongodbUri ?? process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/karya_setu',
    jwt: {
      accessSecret: jwtAccessSecret,
      accessExpiresIn: overrides.jwtAccessExpiresIn ?? process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
      issuer: overrides.jwtIssuer ?? process.env.JWT_ISSUER ?? 'karya-setu-api',
      audience: overrides.jwtAudience ?? process.env.JWT_AUDIENCE ?? 'karya-setu-client',
      refreshTtlDays: toInt(overrides.refreshTtlDays ?? process.env.REFRESH_TOKEN_TTL_DAYS, 7),
      refreshCookieName: 'ks_refresh',
    },
    otp: {
      provider: otpProvider,
      pepper: otpPepper,
      ttlSeconds: toInt(overrides.otpTtlSeconds ?? process.env.OTP_TTL_SECONDS, 300),
      maxAttempts: toInt(overrides.otpMaxAttempts ?? process.env.OTP_MAX_ATTEMPTS, 5),
      resendCooldownSeconds: toInt(overrides.otpResendCooldownSeconds ?? process.env.OTP_RESEND_COOLDOWN_SECONDS, 30),
      proofTtlSeconds: toInt(overrides.otpProofTtlSeconds ?? process.env.OTP_PROOF_TTL_SECONDS, 600),
    },
    bcryptCost: toInt(overrides.bcryptCost ?? process.env.BCRYPT_COST, isTest ? 4 : 12),
    uploadDir,
    complaintUploadDir,
    maxUploadBytes: toInt(overrides.maxUploadBytes ?? process.env.MAX_UPLOAD_BYTES, 5 * 1024 * 1024),
    rlServiceUrl: (overrides.rlServiceUrl ?? process.env.RL_SERVICE_URL ?? (isTest ? '' : 'http://127.0.0.1:8001')).trim(),
    rlTimeoutMs: toInt(overrides.rlTimeoutMs ?? process.env.RL_TIMEOUT_MS, 1500),
  }
}

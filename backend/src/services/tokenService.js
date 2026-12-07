import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import { RefreshSession } from '../models/RefreshSession.js'
import { User } from '../models/User.js'
import { AppError } from '../utils/errors.js'

export function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex')
}

export function signAccessToken(userDoc, config) {
  return jwt.sign(
    {
      role: userDoc.role,
      tv: userDoc.tokenVersion ?? 0,
    },
    config.jwt.accessSecret,
    {
      algorithm: 'HS256',
      subject: String(userDoc._id),
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
      expiresIn: config.jwt.accessExpiresIn,
    },
  )
}

export function verifyAccessToken(token, config) {
  return jwt.verify(token, config.jwt.accessSecret, {
    algorithms: ['HS256'],
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
  })
}

export async function createRefreshSession({ user, userAgent = '', ip = '', config }) {
  const rawToken = crypto.randomBytes(48).toString('base64url')
  const tokenHash = hashToken(rawToken)
  const familyId = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000)

  const session = await RefreshSession.create({
    userId: user._id,
    tokenHash,
    familyId,
    expiresAt,
    userAgent: String(userAgent).slice(0, 240),
    ip: String(ip).slice(0, 64),
  })

  return { rawToken, session }
}

export async function rotateRefreshSession({ rawToken, userAgent = '', ip = '', config }) {
  if (!rawToken || typeof rawToken !== 'string') {
    throw new AppError(401, 'INVALID_REFRESH', 'Session expired. Please log in again.')
  }

  const incomingHash = hashToken(rawToken)
  const existing = await RefreshSession.findOne({ tokenHash: incomingHash })
  if (!existing) {
    throw new AppError(401, 'INVALID_REFRESH', 'Session expired. Please log in again.')
  }

  if (existing.revokedAt) {
    await RefreshSession.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    )
    throw new AppError(401, 'REFRESH_REUSE_DETECTED', 'Session invalidated due to token reuse. Please log in again.')
  }

  const now = new Date()
  if (existing.expiresAt <= now) {
    throw new AppError(401, 'REFRESH_EXPIRED', 'Session expired. Please log in again.')
  }

  const nextRawToken = crypto.randomBytes(48).toString('base64url')
  const nextHash = hashToken(nextRawToken)

  const consumed = await RefreshSession.findOneAndUpdate(
    { _id: existing._id, revokedAt: null },
    { $set: { revokedAt: now, replacedByHash: nextHash } },
    { new: true },
  )

  if (!consumed) {
    await RefreshSession.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { $set: { revokedAt: now } },
    )
    throw new AppError(401, 'REFRESH_REUSE_DETECTED', 'Session invalidated due to concurrent refresh.')
  }

  const user = await User.findById(existing.userId)
  if (!user || user.status === 'suspended') {
    throw new AppError(401, 'ACCOUNT_UNAVAILABLE', 'Account is unavailable. Please log in again.')
  }

  const expiresAt = new Date(Date.now() + config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000)
  await RefreshSession.create({
    userId: user._id,
    tokenHash: nextHash,
    familyId: existing.familyId,
    expiresAt,
    userAgent: String(userAgent).slice(0, 240),
    ip: String(ip).slice(0, 64),
  })

  return { rawToken: nextRawToken, user }
}

export async function revokeRefreshTokenFamily(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return
  const tokenHash = hashToken(rawToken)
  const session = await RefreshSession.findOne({ tokenHash })
  if (!session) return
  await RefreshSession.updateMany(
    { familyId: session.familyId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  )
}

export async function revokeAllUserSessions(userId) {
  await RefreshSession.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } })
}

export function setRefreshCookie(res, rawToken, config) {
  res.cookie(config.jwt.refreshCookieName, rawToken, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000,
  })
}

export function clearRefreshCookie(res, config) {
  res.clearCookie(config.jwt.refreshCookieName, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/api/auth',
  })
}

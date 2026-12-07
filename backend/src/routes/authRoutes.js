import crypto from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { User, USER_ROLES } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { consumeOtpProof, requestOtp, verifyOtp } from '../services/otpService.js'
import { serializeUser } from '../services/serializers.js'
import {
  clearRefreshCookie,
  createRefreshSession,
  revokeAllUserSessions,
  revokeRefreshTokenFamily,
  rotateRefreshSession,
  setRefreshCookie,
  signAccessToken,
} from '../services/tokenService.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import {
  normalizeEmail,
  normalizePhone,
  tryNormalizePhone,
  validatePasswordStrength,
} from '../utils/normalize.js'

const DUMMY_BCRYPT_HASH = '$2b$04$CwTycUXWue0Thq9StjUM0uJ8u1uC8z4u9d6oK9L8c7kQ3nM9G7q2G'

const otpRequestSchema = z.object({
  phone: z.string().trim().min(10, 'Enter a valid mobile number.').max(24),
  purpose: z.enum(['register']).default('register'),
})

const otpVerifySchema = z.object({
  phone: z.string().trim().min(10, 'Enter a valid mobile number.').max(24),
  purpose: z.enum(['register']).default('register'),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter a valid 6-digit OTP.'),
})

const registerSchema = z.object({
  role: z.enum(['worker', 'employer']),
  contractor: z.boolean().optional().default(false),
  name: z.string().trim().min(3, 'Full name must be at least 3 characters.').max(120),
  phone: z.string().trim().min(10).max(24),
  email: z.string().trim().max(160).optional(),
  password: z.string(),
  district: z.string().trim().min(2).max(80).default('Jaipur'),
  skill: z.string().trim().min(2).max(80).optional(),
  primarySkill: z.string().trim().min(2).max(80).optional(),
  experience: z.coerce.number().min(0).max(70).optional(),
  company: z.string().trim().max(160).optional(),
  gstin: z.string().trim().max(20).optional(),
  otpProof: z.string().min(10, 'Complete phone OTP verification before registering.'),
})

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter your phone number or email.').max(160),
  password: z.string().min(1, 'Enter your password.').max(200),
  role: z.enum(USER_ROLES).optional(),
})

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(200),
  newPassword: z.string(),
})

async function generateUniqueWorkerId(district = 'Jaipur') {
  const year = new Date().getFullYear()
  const prefix = district === 'Jaipur' || district === 'Jodhpur' || district === 'Udaipur' ? 'RJ' : 'IN'
  for (let i = 0; i < 6; i++) {
    const seq = String(crypto.randomInt(100000, 999999))
    const candidate = `KS-${prefix}-${year}-${seq}`
    const exists = await WorkerProfile.exists({ workerId: candidate })
    if (!exists) return candidate
  }
  return `KS-${prefix}-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
}

async function loadRoleProfile(user) {
  if (user.role === 'worker') return WorkerProfile.findOne({ userId: user._id })
  if (user.role === 'employer') return EmployerProfile.findOne({ userId: user._id })
  return null
}

export function createAuthRouter(config, { authenticate, requireCookieOrigin }) {
  const router = Router()

  const otpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.isTest ? 200 : 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', message: 'Too many OTP requests. Please try again later.' },
  })

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.isTest ? 200 : 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', message: 'Too many login attempts. Please try again later.' },
  })

  router.post(
    '/otp/request',
    otpLimiter,
    asyncHandler(async (req, res) => {
      const parsed = otpRequestSchema.parse(req.body)
      const result = await requestOtp({ ...parsed, config })
      res.status(200).json(result)
    }),
  )

  router.post(
    '/otp/verify',
    otpLimiter,
    asyncHandler(async (req, res) => {
      const parsed = otpVerifySchema.parse(req.body)
      const result = await verifyOtp({ ...parsed, config })
      res.status(200).json(result)
    }),
  )

  router.post(
    '/register',
    otpLimiter,
    asyncHandler(async (req, res) => {
      if (req.body?.role && !['worker', 'employer'].includes(req.body.role)) {
        throw new AppError(403, 'FORBIDDEN_ROLE', 'Public registration is only available for workers and employers.')
      }
      if (req.body?.status !== undefined || req.body?.verified !== undefined) {
        throw new AppError(403, 'FORBIDDEN_FIELD', 'Account status and verification cannot be set during registration.')
      }

      const data = registerSchema.parse(req.body)
      const passwordIssue = validatePasswordStrength(data.password)
      if (passwordIssue) {
        throw new AppError(422, 'WEAK_PASSWORD', passwordIssue, { password: passwordIssue })
      }

      const phone = normalizePhone(data.phone)
      const email = normalizeEmail(data.email)

      if (data.role === 'employer' && (!data.company || data.company.trim().length < 2)) {
        throw new AppError(422, 'COMPANY_REQUIRED', 'Enter your company or firm name.', {
          company: 'Enter your company or firm name.',
        })
      }

      const existingPhone = await User.exists({ phone })
      if (existingPhone) {
        throw new AppError(409, 'PHONE_EXISTS', 'An account with this mobile number already exists.')
      }
      if (email) {
        const existingEmail = await User.exists({ email })
        if (existingEmail) {
          throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.')
        }
      }

      await consumeOtpProof({ phone, purpose: 'register', otpProof: data.otpProof, config })

      const passwordHash = await bcrypt.hash(data.password, config.bcryptCost)
      const isEmployer = data.role === 'employer'

      const user = await User.create({
        name: data.name,
        phone,
        ...(email ? { email } : {}),
        passwordHash,
        role: data.role,
        contractor: isEmployer ? Boolean(data.contractor) : false,
        status: 'active',
        phoneVerified: true,
        verified: false,
        district: data.district,
      })

      let profile = null
      try {
        if (data.role === 'worker') {
          const primarySkill = data.primarySkill || data.skill || 'Mason'
          const workerId = await generateUniqueWorkerId(data.district)
          profile = await WorkerProfile.create({
            userId: user._id,
            workerId,
            primarySkill,
            skills: [{ name: primarySkill, level: 50 }],
            experience: data.experience ?? 0,
            district: data.district,
            verification: { phone: true, aadhaar: false, skills: false, bank: false, police: 'none' },
          })
        } else {
          profile = await EmployerProfile.create({
            userId: user._id,
            company: data.company.trim(),
            contractor: Boolean(data.contractor),
            gstin: (data.gstin || '').trim().toUpperCase(),
            contactPerson: data.name,
            district: data.district,
            verification: { phone: true, gstin: false, udyam: false, address: false, licence: 'none' },
            verified: false,
            verifiedPlus: false,
          })
        }
      } catch (err) {
        await User.deleteOne({ _id: user._id })
        throw err
      }

      const { rawToken } = await createRefreshSession({
        user,
        userAgent: req.get('user-agent'),
        ip: req.ip,
        config,
      })
      setRefreshCookie(res, rawToken, config)

      const accessToken = signAccessToken(user, config)
      res.status(201).json({
        token: accessToken,
        user: serializeUser(user, profile),
      })
    }),
  )

  router.post(
    '/login',
    loginLimiter,
    asyncHandler(async (req, res) => {
      const { identifier, password, role } = loginSchema.parse(req.body)

      const phone = tryNormalizePhone(identifier)
      let query = null
      if (phone) {
        query = { phone }
      } else {
        let email
        try {
          email = normalizeEmail(identifier)
        } catch {
          email = null
        }
        if (email) query = { email }
      }

      if (!query) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH)
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.')
      }

      const user = await User.findOne(query).select('+passwordHash')
      if (!user) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH)
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.')
      }

      const validPassword = await bcrypt.compare(password, user.passwordHash)
      if (!validPassword) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.')
      }

      if (role && user.role !== role) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.')
      }

      if (user.status === 'suspended') {
        throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended. Contact support.')
      }

      const profile = await loadRoleProfile(user)
      const { rawToken } = await createRefreshSession({
        user,
        userAgent: req.get('user-agent'),
        ip: req.ip,
        config,
      })
      setRefreshCookie(res, rawToken, config)

      const accessToken = signAccessToken(user, config)
      res.status(200).json({
        token: accessToken,
        user: serializeUser(user, profile),
      })
    }),
  )

  router.get(
    '/me',
    authenticate,
    asyncHandler(async (req, res) => {
      const user = await User.findById(req.user.id)
      if (!user) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Account no longer exists.')
      }
      const profile = await loadRoleProfile(user)
      res.status(200).json({ user: serializeUser(user, profile) })
    }),
  )

  router.post(
    '/refresh',
    requireCookieOrigin,
    asyncHandler(async (req, res) => {
      const incoming = req.cookies?.[config.jwt.refreshCookieName]
      try {
        const { rawToken, user } = await rotateRefreshSession({
          rawToken: incoming,
          userAgent: req.get('user-agent'),
          ip: req.ip,
          config,
        })
        setRefreshCookie(res, rawToken, config)
        const profile = await loadRoleProfile(user)
        const accessToken = signAccessToken(user, config)
        res.status(200).json({
          token: accessToken,
          user: serializeUser(user, profile),
        })
      } catch (err) {
        clearRefreshCookie(res, config)
        throw err
      }
    }),
  )

  router.post(
    '/logout',
    requireCookieOrigin,
    asyncHandler(async (req, res) => {
      const incoming = req.cookies?.[config.jwt.refreshCookieName]
      if (incoming) {
        await revokeRefreshTokenFamily(incoming)
      }
      clearRefreshCookie(res, config)
      res.status(204).end()
    }),
  )

  router.patch(
    '/password',
    authenticate,
    asyncHandler(async (req, res) => {
      const { currentPassword, newPassword } = changePasswordSchema.parse(req.body)
      const user = await User.findById(req.user.id).select('+passwordHash')
      if (!user) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Account not found.')
      }

      const matches = await bcrypt.compare(currentPassword, user.passwordHash)
      if (!matches) {
        throw new AppError(401, 'INVALID_PASSWORD', 'Current password is incorrect.')
      }

      const issue = validatePasswordStrength(newPassword)
      if (issue) {
        throw new AppError(422, 'WEAK_PASSWORD', issue, { newPassword: issue })
      }
      if (currentPassword === newPassword) {
        throw new AppError(422, 'PASSWORD_UNCHANGED', 'Choose a new password different from your current one.')
      }

      const passwordHash = await bcrypt.hash(newPassword, config.bcryptCost)
      await User.updateOne(
        { _id: user._id },
        { $set: { passwordHash }, $inc: { tokenVersion: 1 } },
      )
      await revokeAllUserSessions(user._id)
      clearRefreshCookie(res, config)

      res.status(200).json({ message: 'Password updated. Please log in again.' })
    }),
  )

  return router
}

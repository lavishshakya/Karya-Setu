import { User } from '../models/User.js'
import { verifyAccessToken } from '../services/tokenService.js'
import { AppError, asyncHandler } from '../utils/errors.js'

export function createAuthMiddleware(config) {
  const authenticate = asyncHandler(async (req, _res, next) => {
    const authHeader = req.headers.authorization || ''
    if (!authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required.')
    }

    const token = authHeader.slice(7).trim()
    if (!token) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required.')
    }

    let payload
    try {
      payload = verifyAccessToken(token, config)
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired access token.')
    }

    if (!payload?.sub) {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid access token.')
    }

    const user = await User.findById(payload.sub)
    if (!user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Account no longer exists.')
    }

    if ((payload.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      throw new AppError(401, 'TOKEN_REVOKED', 'Session has been revoked. Please log in again.')
    }

    if (user.status === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended. Contact support.')
    }

    req.user = {
      id: String(user._id),
      role: user.role,
      status: user.status,
      contractor: Boolean(user.contractor),
      district: user.district,
      panchayat: user.panchayat,
      verified: Boolean(user.verified),
      phoneVerified: Boolean(user.phoneVerified),
    }

    next()
  })

  const requireRole = (...allowedRoles) => (req, _res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'))
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to access this resource.'))
    }
    return next()
  }

  const requireActiveAccount = (req, _res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'))
    }
    if (req.user.status !== 'active') {
      return next(new AppError(403, 'ACCOUNT_INACTIVE', 'Your account is not active.'))
    }
    return next()
  }

  const requireCookieOrigin = (req, _res, next) => {
    const origin = req.headers.origin
    if (!origin) return next()
    if (!config.clientOrigins.includes(origin)) {
      return next(new AppError(403, 'ORIGIN_FORBIDDEN', 'Cross-origin request rejected.'))
    }
    return next()
  }

  return {
    authenticate,
    requireRole,
    requireActiveAccount,
    requireCookieOrigin,
  }
}

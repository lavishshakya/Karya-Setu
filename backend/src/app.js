import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import mongoose from 'mongoose'
import { createAuthMiddleware } from './middleware/auth.js'
import { createAdminRouter } from './routes/adminRoutes.js'
import { createApplicationRouter } from './routes/applicationRoutes.js'
import { createAttendanceRouter } from './routes/attendanceRoutes.js'
import { createAuthRouter } from './routes/authRoutes.js'
import { createComplaintRouter } from './routes/complaintRoutes.js'
import { createJobRouter } from './routes/jobRoutes.js'
import { createPanchayatRouter } from './routes/panchayatRoutes.js'
import { createRlRouter } from './routes/rlRoutes.js'
import { createPaymentRouter } from './routes/paymentRoutes.js'
import { createUserRouter } from './routes/userRoutes.js'
import { createVerifyRouter } from './routes/verifyRoutes.js'
import { createWorkHistoryRouter } from './routes/workHistoryRoutes.js'
import { AppError, errorHandler } from './utils/errors.js'

export function createApp(config) {
  const app = express()
  app.disable('x-powered-by')

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  )

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true)
        if (config.clientOrigins.includes(origin)) return callback(null, true)
        return callback(new Error('Origin not allowed by CORS'))
      },
      credentials: true,
    }),
  )

  app.use(express.json({ limit: '100kb' }))
  app.use(cookieParser())

  const auth = createAuthMiddleware(config)
  app.locals.auth = auth
  app.locals.config = config

  const healthHandler = (_req, res) => {
    const dbReady = mongoose.connection.readyState === 1
    res.status(dbReady ? 200 : 503).json({
      status: dbReady ? 'ok' : 'degraded',
      service: 'karya-setu-api',
      dbConnected: dbReady,
    })
  }

  app.get('/health', healthHandler)
  app.get('/api/health', healthHandler)

  app.use('/api/auth', createAuthRouter(config, auth))
  app.use('/api/users', createUserRouter(config, auth))
  app.use('/api/verify', createVerifyRouter())
  app.use('/api/jobs', createJobRouter(config, auth))
  app.use('/api/applications', createApplicationRouter(config, auth))
  app.use('/api/attendance', createAttendanceRouter(config, auth))
  app.use('/api/work-history', createWorkHistoryRouter(config, auth))
  app.use('/api/payments', createPaymentRouter(config, auth))
  app.use('/api/complaints', createComplaintRouter(config, auth))
  app.use('/api/admin', createAdminRouter(config, auth))
  app.use('/api/panchayat', createPanchayatRouter(config, auth))
  app.use('/api/rl', createRlRouter(config, auth))

  app.use((_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Requested endpoint was not found.'))
  })

  app.use(errorHandler)

  return app
}

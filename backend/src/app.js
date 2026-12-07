import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import mongoose from 'mongoose'
import { createAuthMiddleware } from './middleware/auth.js'
import { createAuthRouter } from './routes/authRoutes.js'
import { createUserRouter } from './routes/userRoutes.js'
import { createVerifyRouter } from './routes/verifyRoutes.js'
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

  app.use((_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Requested endpoint was not found.'))
  })

  app.use(errorHandler)

  return app
}

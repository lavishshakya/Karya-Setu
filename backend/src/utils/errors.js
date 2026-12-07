import multer from 'multer'
import { ZodError } from 'zod'

export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message)
    this.name = 'AppError'
    this.status = status
    this.code = code
    if (details !== undefined) this.details = details
  }
}

export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next)
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({
      code: err.code,
      message: err.message,
      ...(err.details ? { errors: err.details } : {}),
    })
  }

  if (err instanceof ZodError) {
    const fieldErrors = {}
    for (const issue of err.issues) {
      const key = issue.path.join('.') || 'form'
      if (!fieldErrors[key]) fieldErrors[key] = issue.message
    }
    const firstMessage = err.issues[0]?.message || 'Validation failed.'
    return res.status(422).json({
      code: 'VALIDATION_ERROR',
      message: firstMessage,
      errors: fieldErrors,
    })
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded file exceeds the maximum allowed size.'
        : 'Invalid file upload request.'
    return res.status(400).json({ code: err.code || 'UPLOAD_ERROR', message })
  }

  if (err?.code === 11000) {
    const field = Object.keys(err.keyPattern || {})[0]
    const message =
      field === 'email'
        ? 'An account with this email already exists.'
        : field === 'phone'
          ? 'An account with this mobile number already exists.'
          : 'An account with these details already exists.'
    return res.status(409).json({ code: 'DUPLICATE_KEY', message })
  }

  if (err?.name === 'ValidationError' || err?.name === 'CastError') {
    return res.status(400).json({ code: 'INVALID_INPUT', message: 'Invalid input provided.' })
  }

  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request payload is too large.' })
  }

  if (err?.message === 'Origin not allowed by CORS') {
    return res.status(403).json({ code: 'CORS_FORBIDDEN', message: 'Origin not allowed.' })
  }

  if (process.env.NODE_ENV !== 'test') {
    console.error('[api-error]', err?.name || 'Error', err?.message || '')
  }

  return res.status(500).json({
    code: 'INTERNAL_ERROR',
    message: 'Something went wrong. Please try again.',
  })
}

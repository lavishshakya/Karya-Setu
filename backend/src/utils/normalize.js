import { AppError } from './errors.js'

export const MIN_PASSWORD_LENGTH = 12
export const MAX_PASSWORD_BYTES = 72

export function normalizePhone(raw) {
  if (typeof raw !== 'string') {
    throw new AppError(422, 'INVALID_PHONE', 'Enter a valid 10-digit Indian mobile number.')
  }
  const compact = raw.replace(/[\s\-().]/g, '')
  let digits = compact
  if (digits.startsWith('+91')) digits = digits.slice(3)
  else if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2)
  else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1)

  if (!/^[6-9]\d{9}$/.test(digits)) {
    throw new AppError(422, 'INVALID_PHONE', 'Enter a valid 10-digit Indian mobile number.')
  }
  return `+91${digits}`
}

export function tryNormalizePhone(raw) {
  try {
    return normalizePhone(raw)
  } catch {
    return null
  }
}

export function normalizeEmail(raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new AppError(422, 'INVALID_EMAIL', 'Enter a valid email address.')
  }
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return undefined
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new AppError(422, 'INVALID_EMAIL', 'Enter a valid email address.')
  }
  return trimmed
}

export function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
  }
  if (!password.trim()) {
    return 'Password cannot be only whitespace.'
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return `Password must not exceed ${MAX_PASSWORD_BYTES} bytes.`
  }
  if (/^(.)\1+$/.test(password)) {
    return 'Choose a less predictable password or passphrase.'
  }
  return null
}

export function formatDisplayPhone(e164Phone) {
  if (typeof e164Phone === 'string' && e164Phone.startsWith('+91') && e164Phone.length === 13) {
    return `+91 ${e164Phone.slice(3, 8)} ${e164Phone.slice(8)}`
  }
  return e164Phone
}

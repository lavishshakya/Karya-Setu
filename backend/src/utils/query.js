import mongoose from 'mongoose'
import { AppError } from './errors.js'

const TIME_ZONE = 'Asia/Kolkata'

/** Escape user input before using it inside a RegExp. */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Case-insensitive "contains" regex for search boxes, or null when the query is empty. */
export function searchRegex(q) {
  const trimmed = typeof q === 'string' ? q.trim().slice(0, 80) : ''
  return trimmed ? new RegExp(escapeRegex(trimmed), 'i') : null
}

/** page/limit from the query string, clamped to sane bounds. */
export function parsePagination(query, { defaultLimit = 20, maxLimit = 100 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1)
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit))
  return { page, limit, skip: (page - 1) * limit }
}

export function paginated(items, total, { page, limit }) {
  return { total, page, pages: Math.max(1, Math.ceil(total / limit)), limit, items }
}

export function assertObjectId(id, code = 'NOT_FOUND', message = 'Resource not found.') {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, code, message)
  return new mongoose.Types.ObjectId(String(id))
}

/** 'YYYY-MM' of a date in India time. */
export function monthKey(date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(date))
    .reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {})
  return `${parts.year}-${parts.month}`
}

/** The last `count` months, oldest first: [{ key: '2026-07', month: 'Jul' }, …]. */
export function lastMonths(count, now = new Date()) {
  const [year, month] = monthKey(now).split('-').map(Number)
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 1 - (count - 1 - i), 15))
    return {
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
      month: new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(d),
    }
  })
}

/** Start of the month `monthsBack` months ago (UTC midnight, a safe lower bound for IST months). */
export function monthsAgoStart(monthsBack, now = new Date()) {
  const [year, month] = monthKey(now).split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 - monthsBack, 1) - 6 * 3600 * 1000)
}

/** Mongo $dateToString expression that buckets a date field by IST month. */
export const monthBucket = (field) => ({ $dateToString: { format: '%Y-%m', date: field, timezone: TIME_ZONE } })

export const HOUR = 3600 * 1000
export const DAY = 24 * HOUR

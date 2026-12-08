// Thin fetch client for the Express API.
//
// The UI runs on mock data from src/data until VITE_API_URL is set (see .env.example).

export const AUTH_STORAGE_KEY = 'ks_auth'

const BASE_URL = import.meta.env.VITE_API_URL
export const isMockMode = !BASE_URL

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message)
    this.status = status
    this.data = data
  }
}

let accessToken = null
let refreshInFlight = null
let onAuthFailure = null

export function setAccessToken(token) {
  accessToken = token || null
}

export function getAccessToken() {
  if (accessToken) return accessToken
  if (!isMockMode) return null
  try {
    return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY))?.token ?? null
  } catch {
    return null
  }
}

export function setAuthFailureHandler(handler) {
  onAuthFailure = typeof handler === 'function' ? handler : null
}

async function rawFetch(path, { method = 'GET', body, headers, skipAuth = false, ...init } = {}) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  const token = skipAuth ? null : getAccessToken()

  const requestHeaders = {
    ...(body !== undefined && !isFormData && { 'Content-Type': 'application/json' }),
    ...(token && { Authorization: `Bearer ${token}` }),
    ...headers,
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    credentials: 'include',
    headers: requestHeaders,
    body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
    ...init,
  })

  const data = res.status === 204 ? null : await res.json().catch(() => null)
  return { res, data }
}

export async function refreshAccessSession() {
  if (isMockMode) return null
  if (!refreshInFlight) {
    refreshInFlight = rawFetch('/auth/refresh', { method: 'POST', skipAuth: true })
      .then(({ res, data }) => {
        if (!res.ok || !data?.token) {
          setAccessToken(null)
          throw new ApiError(data?.message ?? res.statusText, res.status, data)
        }
        setAccessToken(data.token)
        return data
      })
      .finally(() => {
        refreshInFlight = null
      })
  }
  return refreshInFlight
}

const NO_REFRESH_PREFIXES = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/otp/']

export async function api(path, options = {}) {
  const { allowRefresh = true, ...fetchOptions } = options
  const { res, data } = await rawFetch(path, fetchOptions)

  if (
    res.status === 401 &&
    !isMockMode &&
    allowRefresh &&
    !NO_REFRESH_PREFIXES.some((prefix) => path.startsWith(prefix))
  ) {
    try {
      await refreshAccessSession()
      const retry = await rawFetch(path, fetchOptions)
      if (!retry.res.ok) {
        if (retry.res.status === 401) {
          setAccessToken(null)
          onAuthFailure?.()
        }
        throw new ApiError(retry.data?.message ?? retry.res.statusText, retry.res.status, retry.data)
      }
      return retry.data
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAccessToken(null)
        onAuthFailure?.()
      }
      throw err
    }
  }

  if (!res.ok) {
    throw new ApiError(data?.message ?? res.statusText, res.status, data)
  }
  return data
}

/** Appends defined, non-empty params as a query string: withQuery('/x', { a: 1, b: '' }) → '/x?a=1'. */
export function withQuery(path, params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '' && value !== 'all') query.set(key, String(value))
  }
  const qs = query.toString()
  return qs ? `${path}?${qs}` : path
}

/** Authenticated download of a private file (documents, complaint evidence) as a Blob. */
export async function apiBlob(path) {
  const load = () => {
    const token = getAccessToken()
    return fetch(`${BASE_URL}${path}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
  }
  let res = await load()
  if (res.status === 401 && !isMockMode) {
    await refreshAccessSession()
    res = await load()
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new ApiError(data?.message ?? res.statusText, res.status, data)
  }
  return res.blob()
}

/** Opens a private file in a new tab (the object URL is revoked once the tab has loaded it). */
export async function openPrivateFile(path) {
  const blob = await apiBlob(path)
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Field-level messages from an API validation error: { fieldName: message }. */
export const fieldErrors = (err) => err?.data?.errors ?? {}

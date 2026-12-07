import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  AUTH_STORAGE_KEY,
  ApiError,
  api,
  isMockMode,
  refreshAccessSession,
  setAccessToken,
  setAuthFailureHandler,
} from '@/lib/api'
import { sleep } from '@/lib/utils'
import { demoUsers } from '@/data/users'

const AuthContext = createContext(null)

export const homeFor = (role) => `/${role}`

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY))
  } catch {
    return null
  }
}

function writeSession(session) {
  try {
    if (session) localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session))
    else localStorage.removeItem(AUTH_STORAGE_KEY)
  } catch {
    // Private mode / blocked storage: the session simply won't survive a reload.
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readSession)
  const [authLoading, setAuthLoading] = useState(!isMockMode)

  useEffect(() => {
    writeSession(session)
  }, [session])

  useEffect(() => {
    if (isMockMode) return undefined
    setAuthFailureHandler(() => {
      setAccessToken(null)
      setSession(null)
    })
    return () => setAuthFailureHandler(null)
  }, [])

  useEffect(() => {
    if (isMockMode) return undefined
    let cancelled = false

    async function bootstrap() {
      try {
        const refreshed = await refreshAccessSession()
        if (!cancelled && refreshed?.user) {
          setSession({ user: refreshed.user })
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            setAccessToken(null)
            setSession(null)
          }
        }
      } finally {
        if (!cancelled) setAuthLoading(false)
      }
    }

    bootstrap()
    return () => {
      cancelled = true
    }
  }, [])

  const login = useCallback(async ({ role, identifier, password }) => {
    if (isMockMode) {
      await sleep(450)
      const user = { ...demoUsers[role] }
      setSession({ token: 'demo-token', user })
      return user
    }
    const { token, user } = await api('/auth/login', {
      method: 'POST',
      body: { identifier, password, ...(role ? { role } : {}) },
      allowRefresh: false,
    })
    setAccessToken(token)
    setSession({ user })
    return user
  }, [])

  const register = useCallback(async (payload) => {
    if (isMockMode) {
      await sleep(600)
      const base = demoUsers[payload.role]
      const { password: _password, otpProof: _otpProof, ...safePayload } = payload
      const user = { ...base, ...Object.fromEntries(Object.entries(safePayload).filter(([, v]) => v)) }
      setSession({ token: 'demo-token', user })
      return user
    }
    const { token, user } = await api('/auth/register', {
      method: 'POST',
      body: payload,
      allowRefresh: false,
    })
    setAccessToken(token)
    setSession({ user })
    return user
  }, [])

  const logout = useCallback(async () => {
    if (!isMockMode) {
      try {
        await api('/auth/logout', { method: 'POST', allowRefresh: false })
      } catch {
        // Always clear client auth state even if server/network fails during logout.
      } finally {
        setAccessToken(null)
      }
    }
    setSession(null)
  }, [])

  const updateUser = useCallback((patch) => {
    setSession((current) => {
      if (!current) return current
      return { ...current, user: { ...current.user, ...patch } }
    })
  }, [])

  const refreshUser = useCallback(async () => {
    if (isMockMode) return session?.user ?? null
    const data = await api('/auth/me')
    if (data?.user) {
      setSession({ user: data.user })
      return data.user
    }
    return null
  }, [session?.user])

  const value = useMemo(
    () => ({
      user: session?.user ?? null,
      authLoading,
      login,
      register,
      logout,
      updateUser,
      refreshUser,
    }),
    [session, authLoading, login, register, logout, updateUser, refreshUser],
  )

  return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth() {
  return useContext(AuthContext)
}

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Loads async data and keeps it in state. `loader` receives nothing and returns a promise;
 * the request re-runs whenever `deps` change. Stale responses are ignored.
 */
export function useResource(loader, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true })
  const requestId = useRef(0)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(loader, deps)

  const reload = useCallback(async () => {
    const id = ++requestId.current
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const data = await run()
      if (id === requestId.current) setState({ data, error: null, loading: false })
      return data
    } catch (error) {
      if (id === requestId.current) setState((s) => ({ ...s, error, loading: false }))
      return null
    }
  }, [run])

  useEffect(() => {
    reload()
  }, [reload])

  const setData = useCallback((update) => {
    setState((s) => ({ ...s, data: typeof update === 'function' ? update(s.data) : update }))
  }, [])

  return { ...state, reload, setData }
}

/** `value`, updated only after it has stopped changing for `delay` ms (for search boxes). */
export function useDebouncedValue(value, delay = 300) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(id)
  }, [value, delay])
  return debounced
}

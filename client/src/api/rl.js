// Reinforcement Learning recommendations, feedback events, and Admin demo APIs.
import { api } from '@/lib/api'

export const rlApi = {
  recordEvent: (body) => api('/rl/events', { method: 'POST', body }),
  metrics: () => api('/rl/metrics'),
  demoCompare: (body = {}) => api('/rl/demo/compare', { method: 'POST', body }),
  train: (body = {}) => api('/rl/train', { method: 'POST', body }),
}

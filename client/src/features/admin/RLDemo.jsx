import { useMemo, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  Activity,
  BrainCircuit,
  Cpu,
  Database,
  FlaskConical,
  Layers,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { rlApi } from '@/api/rl'
import ChartCard, { ChartTooltip } from '@/components/charts/ChartCard'
import { SERIES, barCursor, barProps, gridProps, lineCursor, lineProps, xAxisProps, yAxisProps } from '@/components/charts/chartTheme'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { PageHeader } from '@/components/ui/Misc'
import StatTile from '@/components/ui/StatTile'
import Tabs from '@/components/ui/Tabs'
import { useToast } from '@/context/ToastContext'
import { isMockMode } from '@/lib/api'
import { useResource } from '@/lib/useResource'

const MODEL_LABELS = {
  rule_based: 'Rule-Based',
  contextual_bandit: 'Contextual Bandit (LinUCB)',
  q_learning: 'Tabular Q-Learning',
  dqn: 'Standard DQN',
  double_dqn: 'Double DQN',
  dqn_per: 'DQN + PER',
}

const DEFAULT_DEMO_PROFILE = {
  primary_skill: 'Mason',
  skills: 'brickwork, plastering, cement mixing',
  experience: 4,
  expected_wage: 650,
  shift_pref: 'day',
  radius_km: 15,
}

const DEFAULT_DEMO_CANDIDATES = [
  {
    job_id: 'demo-j1',
    title: 'Senior Brickwork & Plastering Site',
    category: 'Mason',
    job_type: 'daily',
    skills: ['brickwork', 'plastering'],
    experience_years: 2,
    wage: 750,
    shift: 'day',
    employer_verified: true,
    employer_rating: 4.8,
    workers_needed: 3,
    hired: 1,
    status: 'active',
    fraud_level: 'low',
    urgent: true,
    distance_km: 3.5,
  },
  {
    job_id: 'demo-j2',
    title: 'Night Security Guard Shift',
    category: 'Security',
    job_type: 'monthly',
    skills: ['night patrol', 'gate log'],
    experience_years: 1,
    wage: 620,
    shift: 'night',
    employer_verified: true,
    employer_rating: 4.4,
    workers_needed: 2,
    hired: 0,
    status: 'active',
    fraud_level: 'low',
    urgent: false,
    distance_km: 5.0,
  },
  {
    job_id: 'demo-j3',
    title: 'Site Material Helper (Urgent)',
    category: 'Helper',
    job_type: 'daily',
    skills: ['loading', 'cement mixing'],
    experience_years: 0,
    wage: 580,
    shift: 'day',
    employer_verified: true,
    employer_rating: 4.3,
    workers_needed: 4,
    hired: 1,
    status: 'active',
    fraud_level: 'low',
    urgent: true,
    distance_km: 2.2,
  },
  {
    job_id: 'demo-j4',
    title: 'Long-Distance Mason Contract',
    category: 'Mason',
    job_type: 'contract',
    skills: ['brickwork'],
    experience_years: 3,
    wage: 820,
    shift: 'day',
    employer_verified: false,
    employer_rating: 3.6,
    workers_needed: 2,
    hired: 0,
    status: 'active',
    fraud_level: 'medium',
    urgent: false,
    distance_km: 26.0,
  },
  {
    job_id: 'demo-j5',
    title: 'Closed High-Wage Listing (Masked)',
    category: 'Mason',
    job_type: 'daily',
    skills: ['brickwork', 'plastering'],
    experience_years: 1,
    wage: 1400,
    shift: 'day',
    employer_verified: true,
    employer_rating: 4.9,
    workers_needed: 1,
    hired: 0,
    status: 'closed',
    fraud_level: 'low',
    urgent: true,
    distance_km: 1.5,
  },
]

const DEMO_FALLBACK_METRICS = {
  rlEngineOnline: false,
  rlError: 'Demo preview shown (connect live backend & Python RL service for live checkpoints)',
  realProductionMetrics: {
    dataSource: 'real_production_interactions',
    isSimulated: false,
    counts: { impression: 0, viewed: 0, applied: 0, accepted: 0, completed: 0, dismissed: 0, rejected: 0, helpful: 0 },
    ctr: 0,
    applyRate: 0,
    byPolicy: [],
  },
  rlEngineMetrics: null,
}

export default function RLDemo() {
  const toast = useToast()
  const [tab, setTab] = useState('overview')
  const [training, setTraining] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [demoForm, setDemoForm] = useState(DEFAULT_DEMO_PROFILE)
  const [demoComparison, setDemoComparison] = useState(null)

  const res = useResource(() => (isMockMode ? Promise.resolve(DEMO_FALLBACK_METRICS) : rlApi.metrics()), [])
  const payload = res.data || DEMO_FALLBACK_METRICS
  const engine = payload.rlEngineMetrics
  const evalSummary = engine?.evaluation
  const realStats = payload.realProductionMetrics

  const trainingRewardChart = useMemo(() => {
    const traces = evalSummary?.training_traces
    if (!traces) return []
    const keys = ['contextual_bandit', 'q_learning', 'dqn', 'double_dqn', 'dqn_per']
    const len = traces.double_dqn?.reward_curve?.length || 0
    const rows = []
    for (let i = 0; i < len; i += 1) {
      const row = { episode: traces.double_dqn.reward_curve[i].episode }
      for (const k of keys) {
        row[k] = traces[k]?.reward_curve?.[i]?.value ?? null
      }
      rows.push(row)
    }
    return rows
  }, [evalSummary])

  const lossAndQChart = useMemo(() => {
    const traces = evalSummary?.training_traces
    if (!traces) return { qRows: [], lossRows: [] }
    const qLen = traces.dqn?.q_value_curve?.length || 0
    const qRows = []
    for (let i = 0; i < qLen; i += 1) {
      qRows.push({
        episode: traces.dqn.q_value_curve[i].episode,
        dqn: traces.dqn.q_value_curve[i].value,
        double_dqn: traces.double_dqn?.q_value_curve?.[i]?.value ?? null,
        dqn_per: traces.dqn_per?.q_value_curve?.[i]?.value ?? null,
      })
    }
    const lLen = traces.dqn?.loss_curve?.length || 0
    const lossRows = []
    for (let i = 0; i < lLen; i += 1) {
      lossRows.push({
        bin: i + 1,
        dqn: traces.dqn.loss_curve[i].value,
        double_dqn: traces.double_dqn?.loss_curve?.[i]?.value ?? null,
        dqn_per: traces.dqn_per?.loss_curve?.[i]?.value ?? null,
      })
    }
    return { qRows, lossRows }
  }, [evalSummary])

  const benchmarkRows = useMemo(() => {
    const tm = evalSummary?.test_metrics
    if (!tm) return []
    return Object.entries(tm).map(([key, metrics]) => ({
      key,
      label: MODEL_LABELS[key] || key,
      ...metrics,
      ctrPct: Number((metrics.ctr * 100).toFixed(1)),
      applyPct: Number((metrics.application_conversion * 100).toFixed(1)),
      completePct: Number((metrics.job_completion_rate * 100).toFixed(1)),
    }))
  }, [evalSummary])

  const handleRetrain = async () => {
    setTraining(true)
    try {
      await rlApi.train({ seed: 42, trainEpisodes: 450, valEpisodes: 100, testEpisodes: 150 })
      toast({ title: 'RL models retrained', description: 'Checkpoints and simulated evaluation report refreshed.' })
      await res.reload()
    } catch (err) {
      toast({ tone: 'danger', title: 'Retraining failed', description: err.message })
    } finally {
      setTraining(false)
    }
  }

  const runInteractiveDemo = async () => {
    setComparing(true)
    try {
      const skillsList = String(demoForm.skills || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const result = await rlApi.demoCompare({
        worker: {
          worker_id: 'demo-worker-1',
          primary_skill: demoForm.primary_skill,
          skills: skillsList,
          experience: Number(demoForm.experience || 0),
          expected_wage: Number(demoForm.expected_wage || 600),
          shift_pref: demoForm.shift_pref,
          radius_km: Number(demoForm.radius_km || 15),
        },
        candidates: DEFAULT_DEMO_CANDIDATES,
        top_k: 5,
      })
      setDemoComparison(result)
    } catch (err) {
      toast({ tone: 'danger', title: 'Demo comparison failed', description: err.message })
    } finally {
      setComparing(false)
    }
  }

  const ddqnMetrics = evalSummary?.test_metrics?.double_dqn
  const ddqnTrace = evalSummary?.training_traces?.double_dqn

  return (
    <>
      <PageHeader
        title="RL Job Recommendation Lab"
        description="MDP formulation, Tabular Q-Learning, DQN, Double DQN, Prioritized Experience Replay & live policy benchmark."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={payload.rlEngineOnline ? 'success' : 'warning'} dot>
              {payload.rlEngineOnline ? 'Python RL Service Online' : 'Python RL Service Offline'}
            </Badge>
            <Button variant="outline" size="sm" icon={RefreshCw} onClick={res.reload}>
              Refresh
            </Button>
            <Button
              size="sm"
              icon={Play}
              loading={training}
              disabled={isMockMode || !payload.rlEngineOnline}
              onClick={handleRetrain}
            >
              Retrain Models (Admin)
            </Button>
          </div>
        }
      />

      {!isMockMode && res.loading ? (
        <LoadState loading={true} />
      ) : !isMockMode && res.error ? (
        <LoadState error={res.error} onRetry={res.reload} />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Active Policy"
              value={engine?.rl_ready ? 'Double DQN' : 'Rule-Based Fallback'}
              footer={engine?.available_models?.length ? `${engine.available_models.length} models loaded` : 'Offline'}
              icon={BrainCircuit}
              tone="brand"
            />
            <StatTile
              label="Simulated Training Episodes"
              value={evalSummary?.splits?.train_episodes ?? 0}
              footer={`Val: ${evalSummary?.splits?.val_episodes ?? 0} · Test: ${evalSummary?.splits?.test_episodes ?? 0} (chronological)`}
              icon={FlaskConical}
              tone="sky"
            />
            <StatTile
              label="Double DQN Test Avg Reward"
              value={ddqnMetrics ? ddqnMetrics.avg_cumulative_reward.toFixed(2) : '—'}
              footer={`Epsilon: ${ddqnTrace?.final_epsilon ?? '—'} · Mean Q: ${ddqnMetrics?.mean_predicted_q?.toFixed(2) ?? '—'}`}
              icon={Activity}
              tone="success"
            />
            <StatTile
              label="Live Worker Events (Real)"
              value={
                (realStats?.counts?.viewed ?? 0) +
                (realStats?.counts?.applied ?? 0) +
                (realStats?.counts?.dismissed ?? 0)
              }
              footer={`Impressions: ${realStats?.counts?.impression ?? 0} · Applied: ${realStats?.counts?.applied ?? 0}`}
              icon={Database}
              tone="saffron"
            />
          </div>

          <Card className="border-amber-200 bg-amber-50/70 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
            <div className="flex flex-wrap items-start justify-between gap-2 text-xs text-amber-900 dark:text-amber-100">
              <div className="flex items-start gap-2">
                <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                <div>
                  <p className="font-bold">Experimental Integrity: Simulated vs Real Production Separation</p>
                  <p className="mt-0.5">
                    Training reward curves, loss curves, and algorithm benchmarks below are evaluated strictly on the{' '}
                    <b>simulated marketplace chronological test split</b> (`seed={evalSummary?.seed ?? 42}`) and never fabricate live worker performance. Live MongoDB production events (`RecommendationEvent`) are tracked separately.
                  </p>
                </div>
              </div>
              {payload.rlError && <Badge tone="warning">{payload.rlError}</Badge>}
            </div>
          </Card>

          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: 'overview', label: 'MDP & Learning Curves' },
              { value: 'benchmark', label: 'Rule-Based vs RL Benchmark' },
              { value: 'dqn', label: 'DQN vs Double DQN & PER' },
              { value: 'demo', label: 'Interactive Live Comparison' },
            ]}
          />

          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="grid gap-4 lg:grid-cols-3">
                <Card className="p-5">
                  <CardHeader title="Agent & Environment" subtitle="Formal RL problem setup" />
                  <dl className="mt-3 space-y-2 text-xs text-ink-2">
                    <div>
                      <dt className="font-bold text-ink">Agent</dt>
                      <dd>{engine?.environment_spec?.agent || 'KaryaSetu Adaptive Job Recommendation Agent'}</dd>
                    </div>
                    <div>
                      <dt className="font-bold text-ink">Environment</dt>
                      <dd>{engine?.environment_spec?.environment || 'KaryaSetuJobEnv (MDP with dynamic masking)'}</dd>
                    </div>
                    <div>
                      <dt className="font-bold text-ink">State Space (S)</dt>
                      <dd>
                        {engine?.environment_spec?.state_dim ?? 24} normalized continuous & session features (skills, wage ratio, distance radius, shift, verified trust, category fatigue).
                      </dd>
                    </div>
                    <div>
                      <dt className="font-bold text-ink">Action Space (A)</dt>
                      <dd>
                        Dynamic candidate index masked strictly against closed, full, already-applied, or high-fraud jobs.
                      </dd>
                    </div>
                  </dl>
                </Card>

                <Card className="p-5">
                  <CardHeader title="Reward Design R(s, a)" subtitle="Deduplicated credit assignment" />
                  <ul className="mt-3 space-y-1.5 text-xs">
                    {Object.entries(
                      engine?.environment_spec?.rewards || {
                        viewed: 1,
                        applied: 5,
                        accepted: 10,
                        completed: 20,
                        dismissed: -3,
                        rejected: -5,
                        impression: 0,
                      },
                    ).map(([ev, val]) => (
                      <li key={ev} className="flex items-center justify-between rounded-lg bg-surface-2 px-3 py-1.5">
                        <span className="font-medium capitalize text-ink">{ev}</span>
                        <Badge tone={val > 0 ? 'success' : val < 0 ? 'danger' : 'neutral'}>
                          {val > 0 ? `+${val}` : val}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </Card>

                <Card className="p-5">
                  <CardHeader title="MDP vs Contextual Bandit" subtitle="Temporal discounting & production log" />
                  <p className="mt-3 text-xs leading-relaxed text-ink-2">
                    {engine?.environment_spec?.mdp_vs_bandit_note ||
                      'LinUCB Contextual Bandit assumes gamma=0 one-step reward, whereas Q-Learning, DQN, Double DQN and DQN+PER maximize discounted session return (gamma=0.90) accounting for category fatigue and delayed acceptance/completion.'}
                  </p>
                  <div className="mt-4 rounded-xl bg-surface-2 p-3 text-xs">
                    <p className="font-bold text-ink">Real Production Interactions (MongoDB)</p>
                    <p className="mt-1 text-muted">
                      Views: {realStats?.counts?.viewed ?? 0} · Applied: {realStats?.counts?.applied ?? 0} · Accepted:{' '}
                      {realStats?.counts?.accepted ?? 0} · Dismissed: {realStats?.counts?.dismissed ?? 0}
                    </p>
                  </div>
                </Card>
              </div>

              {trainingRewardChart.length > 0 && (
                <ChartCard
                  title="Training Episode Reward Progression (Simulated Environment)"
                  subtitle="15-episode binned mean cumulative reward across 450 chronological training episodes"
                >
                  <ResponsiveContainer>
                    <LineChart data={trainingRewardChart} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                      <CartesianGrid {...gridProps} />
                      <XAxis dataKey="episode" {...xAxisProps} />
                      <YAxis {...yAxisProps} />
                      <Tooltip content={<ChartTooltip />} cursor={lineCursor} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line dataKey="contextual_bandit" name="Bandit (LinUCB)" stroke={SERIES[1]} {...lineProps} />
                      <Line dataKey="q_learning" name="Tabular Q-Learning" stroke={SERIES[3]} {...lineProps} />
                      <Line dataKey="dqn" name="Standard DQN" stroke={SERIES[2]} {...lineProps} />
                      <Line dataKey="double_dqn" name="Double DQN" stroke={SERIES[0]} {...lineProps} />
                      <Line dataKey="dqn_per" name="DQN + PER" stroke={SERIES[4]} {...lineProps} />
                    </LineChart>
                  </ResponsiveContainer>
                </ChartCard>
              )}
            </div>
          )}

          {tab === 'benchmark' && (
            <div className="space-y-6">
              {benchmarkRows.length > 0 && (
                <div className="grid gap-6 lg:grid-cols-2">
                  <ChartCard title="Held-Out Test Avg Cumulative Reward" subtitle="Chronological test split (150 episodes)">
                    <ResponsiveContainer>
                      <BarChart data={benchmarkRows} margin={{ top: 8, right: 12, left: 0, bottom: 10 }}>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="label" {...xAxisProps} interval={0} angle={-15} textAnchor="end" height={55} />
                        <YAxis {...yAxisProps} />
                        <Tooltip content={<ChartTooltip />} cursor={barCursor} />
                        <Bar dataKey="avg_cumulative_reward" name="Avg Reward" fill={SERIES[0]} {...barProps} />
                      </BarChart>
                    </ResponsiveContainer>
                  </ChartCard>

                  <ChartCard title="CTR, Apply Conversion & Completion (%)" subtitle="Simulated marketplace funnel comparison">
                    <ResponsiveContainer>
                      <BarChart data={benchmarkRows} margin={{ top: 8, right: 12, left: 0, bottom: 10 }}>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="label" {...xAxisProps} interval={0} angle={-15} textAnchor="end" height={55} />
                        <YAxis {...yAxisProps} unit="%" />
                        <Tooltip content={<ChartTooltip />} cursor={barCursor} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="ctrPct" name="CTR %" fill={SERIES[1]} {...barProps} />
                        <Bar dataKey="applyPct" name="Apply %" fill={SERIES[2]} {...barProps} />
                        <Bar dataKey="completePct" name="Completion %" fill={SERIES[0]} {...barProps} />
                      </BarChart>
                    </ResponsiveContainer>
                  </ChartCard>
                </div>
              )}

              <Card className="overflow-x-auto p-5">
                <CardHeader title="Quantitative Evaluation Matrix" subtitle="Chronological Test Split (n=150 episodes, masked ineligible rate = 0)" />
                <table className="mt-4 w-full min-w-[720px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-line text-muted">
                      <th className="py-2 pr-3">Algorithm</th>
                      <th className="py-2 px-2">Avg Reward</th>
                      <th className="py-2 px-2">CTR</th>
                      <th className="py-2 px-2">Apply Conv</th>
                      <th className="py-2 px-2">Accept Rate</th>
                      <th className="py-2 px-2">Completion</th>
                      <th className="py-2 px-2">Precision@3</th>
                      <th className="py-2 px-2">Recall@3</th>
                      <th className="py-2 pl-2">Mean Q</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {benchmarkRows.map((row) => (
                      <tr key={row.key}>
                        <td className="py-2.5 pr-3 font-bold text-ink">{row.label}</td>
                        <td className="py-2.5 px-2 font-semibold">{row.avg_cumulative_reward.toFixed(2)}</td>
                        <td className="py-2.5 px-2">{row.ctrPct}%</td>
                        <td className="py-2.5 px-2">{row.applyPct}%</td>
                        <td className="py-2.5 px-2">{(row.employer_acceptance_rate * 100).toFixed(1)}%</td>
                        <td className="py-2.5 px-2">{row.completePct}%</td>
                        <td className="py-2.5 px-2">{row.precision_at_3.toFixed(3)}</td>
                        <td className="py-2.5 px-2">{row.recall_at_3.toFixed(3)}</td>
                        <td className="py-2.5 pl-2">{row.mean_predicted_q.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}

          {tab === 'dqn' && (
            <div className="space-y-6">
              <div className="grid gap-4 md:grid-cols-2">
                <Card className="p-5">
                  <CardHeader
                    title="DQN vs Double DQN Overestimation Analysis"
                    subtitle="Target evaluation decoupling: Q_target(s', argmax Q_online)"
                  />
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl bg-surface-2 p-3">
                      <p className="text-muted">Standard DQN Mean Q</p>
                      <p className="mt-1 text-lg font-extrabold text-ink">
                        {evalSummary?.dqn_vs_double_dqn?.dqn_mean_q?.toFixed(3) ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-xl bg-surface-2 p-3">
                      <p className="text-muted">Double DQN Mean Q</p>
                      <p className="mt-1 text-lg font-extrabold text-ink">
                        {evalSummary?.dqn_vs_double_dqn?.double_dqn_mean_q?.toFixed(3) ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-xl bg-surface-2 p-3">
                      <p className="text-muted">Q Overestimation Delta</p>
                      <p className="mt-1 text-lg font-extrabold text-brand-600">
                        {evalSummary?.dqn_vs_double_dqn?.overestimation_gap?.toFixed(3) ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-xl bg-surface-2 p-3">
                      <p className="text-muted">Double DQN Test Return</p>
                      <p className="mt-1 text-lg font-extrabold text-emerald-600">
                        {evalSummary?.dqn_vs_double_dqn?.double_dqn_test_reward?.toFixed(2) ?? '—'}
                      </p>
                    </div>
                  </div>
                </Card>

                <Card className="p-5">
                  <CardHeader
                    title="Experience Replay vs Prioritized Replay (PER)"
                    subtitle="SumTree TD-error priority & importance sampling weights"
                  />
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl bg-surface-2 p-3">
                      <p className="font-bold text-ink">Uniform Replay (DQN)</p>
                      <p className="mt-1 text-muted">
                        Size: {evalSummary?.replay_comparison?.uniform_dqn?.buffer?.size ?? 0} /{' '}
                        {evalSummary?.replay_comparison?.uniform_dqn?.buffer?.capacity ?? 0}
                      </p>
                      <p className="mt-1 font-semibold text-ink">
                        Avg Reward: {evalSummary?.replay_comparison?.uniform_dqn?.test_avg_reward?.toFixed(2) ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-xl bg-surface-2 p-3">
                      <p className="font-bold text-ink">Prioritized Replay (DQN+PER)</p>
                      <p className="mt-1 text-muted">
                        α={evalSummary?.replay_comparison?.prioritized_dqn?.buffer?.alpha ?? 0.6} · β=
                        {evalSummary?.replay_comparison?.prioritized_dqn?.buffer?.beta ?? 0.4} · Mean IS w=
                        {evalSummary?.replay_comparison?.prioritized_dqn?.buffer?.mean_is_weight ?? 1}
                      </p>
                      <p className="mt-1 font-semibold text-emerald-600">
                        Max Priority: {evalSummary?.replay_comparison?.prioritized_dqn?.buffer?.max_priority ?? '—'} · Avg
                        Reward: {evalSummary?.replay_comparison?.prioritized_dqn?.test_avg_reward?.toFixed(2) ?? '—'}
                      </p>
                    </div>
                  </div>
                </Card>
              </div>

              {lossAndQChart.qRows.length > 0 && (
                <div className="grid gap-6 lg:grid-cols-2">
                  <ChartCard title="Mean Max Q-Value Trajectory" subtitle="DQN vs Double DQN Q-value stability">
                    <ResponsiveContainer>
                      <LineChart data={lossAndQChart.qRows}>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="episode" {...xAxisProps} />
                        <YAxis {...yAxisProps} />
                        <Tooltip content={<ChartTooltip />} cursor={lineCursor} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Line dataKey="dqn" name="Standard DQN" stroke={SERIES[2]} {...lineProps} />
                        <Line dataKey="double_dqn" name="Double DQN" stroke={SERIES[0]} {...lineProps} />
                        <Line dataKey="dqn_per" name="DQN + PER" stroke={SERIES[4]} {...lineProps} />
                      </LineChart>
                    </ResponsiveContainer>
                  </ChartCard>

                  <ChartCard title="Smooth-L1 Temporal Difference Loss" subtitle="40-step binned training loss">
                    <ResponsiveContainer>
                      <LineChart data={lossAndQChart.lossRows}>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="bin" {...xAxisProps} />
                        <YAxis {...yAxisProps} />
                        <Tooltip content={<ChartTooltip />} cursor={lineCursor} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Line dataKey="dqn" name="DQN Loss" stroke={SERIES[2]} {...lineProps} />
                        <Line dataKey="double_dqn" name="Double DQN Loss" stroke={SERIES[0]} {...lineProps} />
                        <Line dataKey="dqn_per" name="DQN + PER Loss" stroke={SERIES[4]} {...lineProps} />
                      </LineChart>
                    </ResponsiveContainer>
                  </ChartCard>
                </div>
              )}
            </div>
          )}

          {tab === 'demo' && (
            <div className="space-y-6">
              <Card className="p-5">
                <CardHeader
                  title="Interactive Algorithm Comparison Sandbox"
                  subtitle="Configure a sample worker profile and compare how all policies rank 5 candidate jobs (note closed listing is masked automatically)"
                  action={
                    <Button
                      icon={Sparkles}
                      loading={comparing}
                      disabled={isMockMode || !payload.rlEngineOnline}
                      onClick={runInteractiveDemo}
                    >
                      Compare All Algorithms
                    </Button>
                  }
                />

                <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
                  <Field label="Primary Trade">
                    <Select
                      value={demoForm.primary_skill}
                      onChange={(e) => setDemoForm((f) => ({ ...f, primary_skill: e.target.value }))}
                    >
                      {['Mason', 'Electrician', 'Plumber', 'Helper', 'Security'].map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Skills (comma-separated)" className="lg:col-span-2">
                    <Input
                      value={demoForm.skills}
                      onChange={(e) => setDemoForm((f) => ({ ...f, skills: e.target.value }))}
                    />
                  </Field>
                  <Field label="Expected Wage (₹)">
                    <Input
                      type="number"
                      value={demoForm.expected_wage}
                      onChange={(e) => setDemoForm((f) => ({ ...f, expected_wage: e.target.value }))}
                    />
                  </Field>
                  <Field label="Experience (yrs)">
                    <Input
                      type="number"
                      value={demoForm.experience}
                      onChange={(e) => setDemoForm((f) => ({ ...f, experience: e.target.value }))}
                    />
                  </Field>
                  <Field label="Shift Preference">
                    <Select
                      value={demoForm.shift_pref}
                      onChange={(e) => setDemoForm((f) => ({ ...f, shift_pref: e.target.value }))}
                    >
                      <option value="day">Day</option>
                      <option value="night">Night</option>
                      <option value="flexible">Flexible</option>
                    </Select>
                  </Field>
                </div>
              </Card>

              {demoComparison?.comparisons && (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {Object.entries(demoComparison.comparisons).map(([algo, items]) => (
                    <Card key={algo} className="p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-sm font-bold text-ink">
                          <Cpu size={15} className="text-brand-600" />
                          {MODEL_LABELS[algo] || algo}
                        </span>
                        <Badge tone="brand">{items.length} eligible ranked</Badge>
                      </div>
                      <ol className="space-y-2 text-xs">
                        {items.map((item) => (
                          <li key={item.job_id} className="rounded-xl bg-surface-2 p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-ink">
                                #{item.rank} · {item.title}
                              </span>
                              <Badge tone="neutral">Q: {item.q_value}</Badge>
                            </div>
                            <p className="mt-0.5 text-muted">
                              {item.category} · ₹{item.wage}/day · Score {item.normalized_score}%
                            </p>
                          </li>
                        ))}
                      </ol>
                    </Card>
                  ))}
                </div>
              )}

              <Card className="p-4">
                <div className="flex items-center gap-2 text-xs text-ink-2">
                  <Layers size={15} className="text-muted" />
                  <span>
                    Candidate pool includes <b>Closed High-Wage Listing (Masked)</b> (status=closed, ₹1400/day) to verify zero ineligible job leakage across every policy.
                  </span>
                </div>
              </Card>
            </div>
          )}
        </div>
      )}
    </>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  ArrowRight,
  CalendarCheck,
  Circle,
  CircleCheck,
  ClipboardList,
  GraduationCap,
  IndianRupee,
  MapPin,
  QrCode,
  Sparkles,
  Star,
  TrendingUp,
} from 'lucide-react'
import { applicationsApi } from '@/api/applications'
import { workHistoryApi } from '@/api/attendance'
import { jobsApi } from '@/api/jobs'
import { rlApi } from '@/api/rl'
import ChartCard, { ChartTooltip } from '@/components/charts/ChartCard'
import { SERIES, barCursor, barProps, gridProps, xAxisProps, yAxisProps } from '@/components/charts/chartTheme'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import LoadState from '@/components/ui/LoadState'
import { EmptyState } from '@/components/ui/Misc'
import { ProgressRing } from '@/components/ui/Progress'
import StatTile from '@/components/ui/StatTile'
import { useAuth } from '@/context/AuthContext'
import { useLang } from '@/context/LanguageContext'
import { useToast } from '@/context/ToastContext'
import { jobById, jobs, workerApplications } from '@/data/jobs'
import { workerMonthlyEarnings, workerPayments } from '@/data/lifecycle'
import { workerProfile } from '@/data/workers'
import { recommendJobs } from '@/features/ai/engine/recommend'
import { api, isMockMode } from '@/lib/api'
import { useResource } from '@/lib/useResource'
import { cn, formatINR, formatINRCompact, greetingKey } from '@/lib/utils'
import JobCard from './JobCard'
import JobDetail from './JobDetail'

const VERIFICATION_LABELS = {
  phone: 'Phone number verified',
  aadhaar: 'Aadhaar e-KYC done',
  skills: 'Skills certified',
  bank: 'Bank account linked',
  police: 'Police verification',
}

export default function WorkerDashboard() {
  const { user } = useAuth()
  const { t, lang } = useLang()
  const toast = useToast()
  const navigate = useNavigate()
  const [available, setAvailable] = useState(user.available ?? true)
  const [applied, setApplied] = useState(() =>
    isMockMode ? new Set(workerApplications.map((a) => a.jobId)) : new Set(),
  )
  const [applyingId, setApplyingId] = useState(null)
  const [dismissedIds, setDismissedIds] = useState(() => new Set())
  const [detail, setDetail] = useState({ open: false, match: null })
  const [liveProfile, setLiveProfile] = useState(null)

  const liveRecs = useResource(
    () => (isMockMode ? Promise.resolve(null) : jobsApi.recommended({ limit: 3, excludeApplied: 'true' })),
    [],
  )
  const liveApps = useResource(
    () => (isMockMode ? Promise.resolve(null) : applicationsApi.list({ limit: 100 })),
    [],
  )
  const liveHistory = useResource(
    () => (isMockMode ? Promise.resolve(null) : workHistoryApi.list()),
    [],
  )

  useEffect(() => {
    if (isMockMode) return undefined
    let cancelled = false
    Promise.allSettled([api('/users/me/profile'), jobsApi.myApplications()]).then(([profRes, appsRes]) => {
      if (cancelled) return
      if (profRes.status === 'fulfilled' && profRes.value?.profile) {
        setLiveProfile(profRes.value.profile)
        setAvailable(Boolean(profRes.value.profile.available))
      }
      if (appsRes.status === 'fulfilled' && Array.isArray(appsRes.value?.appliedJobIds)) {
        setApplied(new Set(appsRes.value.appliedJobIds))
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Recommendations the worker hasn't applied to yet.
  const recommendations = useMemo(() => {
    if (!isMockMode) {
      return (liveRecs.data?.jobs ?? [])
        .filter((job) => !dismissedIds.has(job.id))
        .map((job) => ({
          job,
          score: job.match?.score ?? 0,
          distance: job.distanceKm ?? job.match?.distance ?? null,
          reasons: job.match?.reasons ?? [],
          policy: job.match?.policy,
          qValue: job.match?.qValue,
          fraud: job.fraud,
        }))
    }
    return recommendJobs(workerProfile, jobs)
      .filter((r) => !workerApplications.some((a) => a.jobId === r.job.id) && !dismissedIds.has(r.job.id))
      .slice(0, 3)
  }, [liveRecs.data, dismissedIds])

  const recMeta = liveRecs.data?.recommendationMeta

  const sendFeedback = async (rec, eventType) => {
    if (eventType === 'dismissed') {
      setDismissedIds((s) => new Set(s).add(rec.job.id))
    }
    if (!isMockMode) {
      rlApi
        .recordEvent({
          jobId: rec.job.id,
          eventType,
          policy: rec.policy || recMeta?.engine || 'rule_based',
          qValue: rec.qValue ?? null,
          rlScore: rec.score ?? null,
        })
        .catch(() => {})
    }
    if (eventType === 'helpful') {
      toast({ title: 'Feedback saved', description: 'Future RL recommendations will prioritize similar jobs.' })
    } else if (eventType === 'dismissed') {
      toast({ title: 'Recommendation dismissed', description: 'Showing other matches for your profile.' })
    }
  }

  const activeProfile = isMockMode ? workerProfile : liveProfile || { ...workerProfile, verification: { phone: Boolean(user.phoneVerified), aadhaar: Boolean(user.verified), skills: false, bank: false, police: 'none' }, rating: 0, reviews: 0, workerId: user.workerId || 'KS-NEW' }
  const [prevMonth, lastMonth] = workerMonthlyEarnings.slice(-2)
  const earningsDelta = Math.round(((lastMonth.earned - prevMonth.earned) / prevMonth.earned) * 100)
  const appItems = isMockMode ? workerApplications : (liveApps.data?.applications ?? [])
  const activeApps = appItems.filter((a) => ['applied', 'viewed', 'shortlisted'].includes(a.stage))
  const verification = Object.entries(activeProfile.verification || workerProfile.verification)
  const strength = Math.round((verification.filter(([, ok]) => ok === true || ok === 'verified').length / verification.length) * 100)
  const hiredApp = appItems.find((a) => a.stage === 'hired')
  const hiredJob = isMockMode ? (hiredApp ? jobById[hiredApp.jobId] : null) : hiredApp?.job ?? null
  const workHistorySummary = liveHistory.data?.summary

  const apply = async (job) => {
    if (isMockMode) {
      setApplied((s) => new Set(s).add(job.id))
      toast({ title: `Applied to ${job.employer.name}`, description: "We'll notify you as soon as they respond." })
      return
    }
    setApplyingId(job.id)
    try {
      await jobsApi.apply(job.id)
      setApplied((s) => new Set(s).add(job.id))
      toast({ title: `Applied to ${job.employer?.name || 'employer'}`, description: "We'll notify you as soon as they respond." })
    } catch (err) {
      if (err.status === 409) setApplied((s) => new Set(s).add(job.id))
      toast({ tone: 'danger', title: 'Could not apply', description: err.message })
    } finally {
      setApplyingId(null)
    }
  }

  const [now] = useState(() => new Date())
  const today = new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now)

  return (
    <div className="space-y-6">
      <section className="relative overflow-hidden rounded-3xl bg-linear-to-br from-brand-600 via-brand-700 to-brand-900 p-6 text-white sm:p-8">
        <div className="absolute inset-0 [background-image:linear-gradient(white_1px,transparent_1px),linear-gradient(90deg,white_1px,transparent_1px)] [background-size:36px_36px] opacity-[0.08]" />
        <div className="absolute -top-24 -right-16 size-72 rounded-full bg-saffron-400/30 blur-3xl" />
        <svg
          viewBox="0 0 400 160"
          className="pointer-events-none absolute right-0 bottom-0 hidden w-[420px] opacity-20 lg:block"
          aria-hidden="true"
        >
          <path d="M10 150 Q200 -10 390 150" fill="none" stroke="white" strokeWidth="3" />
          <path d="M0 152 H400" stroke="white" strokeWidth="3" />
        </svg>

        <div className="relative grid gap-6 lg:grid-cols-[1fr_auto] lg:items-end">
          <div>
            <p className="text-sm font-semibold text-white/70">{today}</p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
              {t(greetingKey())}, {user.name.split(' ')[0]} 👋
            </h1>
            <p className="mt-1 text-white/80">{t('dash.workerSub')}</p>
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={async () => {
                  const nextAvail = !available
                  setAvailable(nextAvail)
                  if (!isMockMode) {
                    try {
                      await api('/users/me/profile', { method: 'PATCH', body: { available: nextAvail } })
                    } catch (err) {
                      setAvailable(!nextAvail)
                      toast({ tone: 'danger', title: 'Could not update availability', description: err.message })
                      return
                    }
                  }
                  toast({
                    tone: 'info',
                    title: nextAvail ? 'You are visible to employers again' : 'Marked as not taking work',
                  })
                }}
                aria-pressed={available}
                className="flex h-10 items-center gap-2.5 rounded-full bg-white/10 pr-4 pl-1.5 text-sm font-semibold ring-1 ring-white/20 transition hover:bg-white/15"
              >
                <span
                  className={cn(
                    'relative h-7 w-12 rounded-full transition',
                    available ? 'bg-emerald-400' : 'bg-white/25',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-1 left-1 size-5 rounded-full bg-white shadow transition',
                      available && 'translate-x-5',
                    )}
                  />
                </span>
                {available ? t('dash.available') : t('dash.unavailable')}
              </button>
              <Link
                to="/worker/id"
                className="flex h-10 items-center gap-2 rounded-full bg-white/10 px-4 text-sm font-semibold ring-1 ring-white/20 transition hover:bg-white/15"
              >
                <QrCode size={16} /> {activeProfile.workerId}
              </Link>
            </div>
          </div>

          <div className="w-full rounded-2xl bg-white/10 p-4 ring-1 ring-white/15 backdrop-blur lg:w-72">
            <p className="text-xs font-bold tracking-wider text-white/70 uppercase">{t('dash.today')}</p>
            {hiredJob ? (
              <>
                <p className="mt-1 font-bold">{hiredJob.title}</p>
                <p className="flex items-center gap-1 text-sm text-white/75">
                  <MapPin size={14} /> {hiredJob.area} · {hiredJob.shift}
                </p>
                <Button variant="white" size="sm" icon={CalendarCheck} to="/worker/attendance" className="mt-3 w-full">
                  My attendance
                </Button>
              </>
            ) : (
              <>
                <p className="mt-1 font-bold">No active assignment</p>
                <p className="text-sm text-white/75">Apply to nearby jobs to start working</p>
                <Button variant="white" size="sm" to="/worker/jobs" className="mt-3 w-full">
                  Browse jobs
                </Button>
              </>
            )}
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={`Earnings · ${lastMonth.month}`}
          value={formatINR(lastMonth.earned)}
          delta={earningsDelta}
          deltaLabel={`vs ${prevMonth.month}`}
          icon={IndianRupee}
          tone="success"
          trend={workerMonthlyEarnings.map((m) => m.earned)}
        />
        <StatTile
          label={isMockMode ? `Days worked · ${lastMonth.month}` : 'Verified days worked'}
          value={isMockMode ? `${lastMonth.days} days` : `${workHistorySummary?.presentDays ?? 0} days`}
          footer={isMockMode ? 'of 26 working days' : `${workHistorySummary?.totalJobs ?? 0} accepted jobs`}
          icon={CalendarCheck}
          tone="brand"
        />
        <StatTile
          label="Active applications"
          value={activeApps.length}
          footer={`${activeApps.filter((a) => a.stage === 'shortlisted').length} shortlisted`}
          icon={ClipboardList}
          tone="sky"
        />
        <StatTile
          label="Your rating"
          value={`${activeProfile.rating} ★`}
          footer={`from ${activeProfile.reviews} employer reviews`}
          icon={Star}
          tone="saffron"
        />
      </div>

      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 text-lg font-bold text-ink">
                <Sparkles size={19} className="text-violet-500" /> {t('dash.recommended')}
              </h2>
              {recMeta?.rlUsed ? (
                <Badge tone="brand">Adaptive RL · {recMeta.engine}</Badge>
              ) : (
                !isMockMode && liveRecs.data && <Badge tone="neutral">Rule-Based Engine</Badge>
              )}
            </div>
            <p className="text-sm text-muted">{t('dash.recommendedSub')}</p>
          </div>
          <Button variant="ghost" size="sm" iconRight={ArrowRight} to="/worker/jobs">
            {t('common.viewAll')}
          </Button>
        </div>
        {!isMockMode && (liveRecs.loading || liveRecs.error) ? (
          <LoadState compact loading={liveRecs.loading} error={liveRecs.error} onRetry={liveRecs.reload} />
        ) : recommendations.length === 0 ? (
          <Card>
            <EmptyState
              icon={Sparkles}
              title="No new recommendations right now"
              description="Browse all available jobs or update your skills and travel radius."
              action={<Button to="/worker/jobs">Browse all jobs</Button>}
            />
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {recommendations.map((r) => (
              <JobCard
                key={r.job.id}
                job={r.job}
                match={r}
                applied={applied.has(r.job.id)}
                applying={applyingId === r.job.id}
                onApply={() => apply(r.job)}
                onFeedback={(ev) => sendFeedback(r, ev)}
                onOpen={() => {
                  sendFeedback(r, 'viewed')
                  setDetail({ open: true, match: r })
                }}
              />
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <ChartCard
          className="lg:col-span-2"
          title={t('dash.earnings')}
          subtitle="Last 6 months · ₹ earned"
          table={{
            columns: [
              { key: 'month', label: 'Month' },
              { key: 'days', label: 'Days worked', align: 'right' },
              { key: 'earned', label: 'Earned', align: 'right', format: formatINR },
            ],
            rows: workerMonthlyEarnings,
          }}
        >
          <ResponsiveContainer>
            <BarChart data={workerMonthlyEarnings} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="month" {...xAxisProps} />
              <YAxis {...yAxisProps} tickFormatter={formatINRCompact} />
              <Tooltip content={<ChartTooltip valueFormatter={formatINR} />} cursor={barCursor} />
              <Bar dataKey="earned" name="Earned" fill={SERIES[0]} {...barProps} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card className="p-5">
          <CardHeader title="Profile strength" subtitle="Complete profiles get up to 3× more offers" />
          <div className="mt-5 flex items-center gap-5">
            <ProgressRing value={strength} size={88} stroke={9}>
              <span className="text-xl font-extrabold text-ink">{strength}%</span>
            </ProgressRing>
            <ul className="min-w-0 space-y-1.5 text-sm">
              {verification.map(([key, ok]) => (
                <li key={key} className={cn('flex items-center gap-2', ok ? 'text-ink-2' : 'font-semibold text-ink')}>
                  {ok ? (
                    <CircleCheck size={16} className="shrink-0 text-emerald-600" />
                  ) : (
                    <Circle size={16} className="shrink-0 text-muted" />
                  )}
                  <span className="truncate">{VERIFICATION_LABELS[key]}</span>
                </li>
              ))}
            </ul>
          </div>
          <Button variant="outline" className="mt-5 w-full" to="/worker/profile" iconRight={ArrowRight}>
            Complete your profile
          </Button>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="relative overflow-hidden p-5">
          <div className="absolute -right-10 -bottom-10 size-40 rounded-full bg-saffron-300/30 blur-2xl dark:bg-saffron-500/10" />
          <span className="relative grid size-11 place-items-center rounded-xl bg-saffron-100 text-saffron-700 dark:bg-saffron-500/15 dark:text-saffron-300">
            <TrendingUp size={21} />
          </span>
          <h3 className="relative mt-4 text-lg font-bold text-ink">Tile fitters near you earn 12% more</h3>
          <p className="relative mt-1 text-sm text-ink-2">
            You already have 65/100 in tiling. A free 3-week PMKVY course can close the gap.
          </p>
          <Button variant="accent" icon={GraduationCap} className="relative mt-4" to="/worker/training">
            See training
          </Button>
        </Card>

        <Card className="p-5 lg:col-span-2">
          <CardHeader
            title="Recent payments"
            subtitle="Every rupee, tracked"
            action={
              <Button variant="ghost" size="sm" iconRight={ArrowRight} onClick={() => navigate('/worker/payments')}>
                {t('common.viewAll')}
              </Button>
            }
          />
          <ul className="mt-3 divide-y divide-line">
            {workerPayments.slice(0, 4).map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300">
                  <IndianRupee size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-ink">{p.employer}</p>
                  <p className="text-xs text-muted">
                    {p.period} · {p.days} days × {formatINR(p.rate)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-ink">{formatINR(p.net)}</p>
                  <StatusBadge status={p.status} />
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <JobDetail
        open={detail.open}
        job={detail.match?.job}
        match={detail.match}
        applied={detail.match && applied.has(detail.match.job.id)}
        applying={detail.match && applyingId === detail.match.job.id}
        onApply={() => apply(detail.match.job)}
        onMessage={() => navigate('/worker/messages')}
        onClose={() => setDetail((d) => ({ ...d, open: false }))}
      />
    </div>
  )
}

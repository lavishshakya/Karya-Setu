import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  CalendarCheck,
  Check,
  ClipboardList,
  Eye,
  History,
  MessageSquare,
  Search,
  Undo2,
} from 'lucide-react'
import { applicationsApi } from '@/api/applications'
import { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import CategoryIcon from '@/components/ui/CategoryIcon'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import Tabs from '@/components/ui/Tabs'
import { useToast } from '@/context/ToastContext'
import { jobById, workerApplications } from '@/data/jobs'
import { workerProfile } from '@/data/workers'
import { assessJob } from '@/features/ai/engine/fraud'
import { scoreJob } from '@/features/ai/engine/recommend'
import { isMockMode } from '@/lib/api'
import { useResource } from '@/lib/useResource'
import { cn, formatDate, formatINR, timeAgo } from '@/lib/utils'
import JobDetail from './JobDetail'

const STAGES = ['applied', 'shortlisted', 'hired']
const STAGE_LABELS = { applied: 'Pending', shortlisted: 'Shortlisted', hired: 'Accepted' }

function StageTracker({ stage }) {
  const normalized = stage === 'viewed' ? 'applied' : stage
  const current = STAGES.indexOf(normalized)
  return (
    <ol className="mt-5 grid grid-cols-3" aria-label="Application progress">
      {STAGES.map((s, i) => {
        const done = i < current || (i === current && s === 'hired')
        const active = i === current
        return (
          <li key={s} className="relative flex flex-col items-center text-center">
            {i > 0 && (
              <span
                className={cn(
                  'absolute top-3.5 right-1/2 h-0.5 w-full',
                  i <= current ? 'bg-brand-500' : 'bg-surface-3',
                )}
              />
            )}
            <span
              className={cn(
                'relative z-10 grid size-7 place-items-center rounded-full text-xs font-bold',
                done || active ? 'bg-brand-500 text-white' : 'bg-surface-3 text-muted',
                active && s !== 'hired' && 'ring-4 ring-brand-500/20',
              )}
            >
              {done ? <Check size={14} strokeWidth={3} /> : i + 1}
            </span>
            <span
              className={cn('mt-1.5 text-[11px] font-semibold sm:text-xs', i <= current ? 'text-ink' : 'text-muted')}
            >
              {STAGE_LABELS[s]}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export default function Applications() {
  const toast = useToast()
  const navigate = useNavigate()
  const [mockItems, setMockItems] = useState(workerApplications)
  const [tab, setTab] = useState('all')
  const [withdrawing, setWithdrawing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState({ open: false, match: null })

  const live = useResource(() => (isMockMode ? Promise.resolve(null) : applicationsApi.list({ limit: 100 })), [])

  const items = useMemo(() => {
    if (isMockMode) return mockItems
    return (live.data?.applications ?? []).filter((a) => Boolean(a.job))
  }, [mockItems, live.data])

  const jobFor = (app) => (isMockMode ? jobById[app.jobId] : app.job)

  const groups = useMemo(
    () => ({
      all: items,
      pending: items.filter((a) => a.stage === 'applied' || a.stage === 'viewed'),
      shortlisted: items.filter((a) => a.stage === 'shortlisted'),
      accepted: items.filter((a) => a.stage === 'hired'),
      rejected: items.filter((a) => a.stage === 'rejected'),
      withdrawn: items.filter((a) => a.stage === 'withdrawn'),
    }),
    [items],
  )
  const visible = groups[tab] ?? groups.all

  const openJob = (job) => {
    if (!job) return
    setDetail({
      open: true,
      match: isMockMode
        ? { ...scoreJob(workerProfile, job), fraud: assessJob(job), job }
        : { score: job.match?.score, distance: job.distanceKm, reasons: job.match?.reasons ?? [], fraud: job.fraud, job },
    })
  }

  const confirmWithdraw = async () => {
    if (!withdrawing) return
    setBusy(true)
    try {
      const targetJob = jobFor(withdrawing)
      if (isMockMode) {
        setMockItems((list) =>
          list.map((a) => (a.id === withdrawing.id ? { ...a, stage: 'withdrawn', withdrawnAt: new Date().toISOString() } : a)),
        )
      } else {
        await applicationsApi.withdraw(withdrawing.id)
        await live.reload()
      }
      toast({ title: 'Application withdrawn', description: targetJob?.title || '' })
      setWithdrawing(null)
    } catch (err) {
      toast({ tone: 'danger', title: 'Could not withdraw', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const canWithdraw = (stage) => ['applied', 'viewed', 'shortlisted'].includes(stage)

  return (
    <>
      <PageHeader
        title="My applications"
        description="Track every job you've applied to, from pending review to acceptance."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" icon={History} to="/worker/work-history">
              Work history
            </Button>
            <Button icon={Search} to="/worker/jobs">
              Find more jobs
            </Button>
          </div>
        }
      />

      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'all', label: 'All', count: groups.all.length },
          { value: 'pending', label: 'Pending', count: groups.pending.length },
          { value: 'shortlisted', label: 'Shortlisted', count: groups.shortlisted.length },
          { value: 'accepted', label: 'Accepted', count: groups.accepted.length },
          { value: 'rejected', label: 'Rejected', count: groups.rejected.length },
          { value: 'withdrawn', label: 'Withdrawn', count: groups.withdrawn.length },
        ]}
      />

      {!isMockMode && (live.loading || live.error) ? (
        <LoadState loading={live.loading} error={live.error} onRetry={live.reload} />
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState
            icon={ClipboardList}
            title="Nothing here yet"
            description={
              tab === 'all' ? 'Applications you send will show up here.' : `No ${tab} applications right now.`
            }
            action={<Button to="/worker/jobs">Browse jobs</Button>}
          />
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {visible.map((app) => {
            const job = jobFor(app)
            if (!job) return null
            const statusKey = app.status || app.stage
            return (
              <Card key={app.id} className="flex flex-col p-4 sm:p-5">
                <div className="flex items-start gap-3">
                  <CategoryIcon category={job.category} size={46} />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => openJob(job)}
                      className="text-left font-bold text-ink hover:text-brand-700 dark:hover:text-brand-300"
                    >
                      {job.title}
                    </button>
                    <p className="text-sm text-ink-2">
                      {job.employer?.name || 'Employer'} · {job.area} · {formatINR(job.wage)}/day
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Applied {timeAgo(app.appliedAt)} · updated {timeAgo(app.updatedAt)}
                      {app.acceptedAt && ` · joined ${formatDate(app.acceptedAt)}`}
                    </p>
                  </div>
                  <StatusBadge status={statusKey} size="md" />
                </div>

                {app.remarks && (
                  <p className="mt-3 rounded-xl border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2">
                    <b className="text-ink">Employer remark:</b> {app.remarks}
                  </p>
                )}

                {app.stage === 'rejected' ? (
                  <p className="mt-4 rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
                    The employer filled this role. Similar {job.category.toLowerCase()} jobs are open near you.
                  </p>
                ) : app.stage === 'withdrawn' ? (
                  <p className="mt-4 rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
                    You withdrew this application{app.withdrawnAt ? ` on ${formatDate(app.withdrawnAt)}` : ''}. You can apply again while the job is active.
                  </p>
                ) : (
                  <StageTracker stage={app.stage} />
                )}

                <div className="mt-auto flex flex-wrap justify-end gap-2 pt-5">
                  {app.stage === 'hired' && (
                    <>
                      <Button size="sm" variant="outline" icon={History} to="/worker/work-history">
                        Work history
                      </Button>
                      <Button size="sm" icon={CalendarCheck} to="/worker/attendance">
                        My attendance
                      </Button>
                    </>
                  )}
                  {app.stage === 'rejected' || app.stage === 'withdrawn' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      icon={Search}
                      onClick={() => navigate(`/worker/jobs?q=${encodeURIComponent(job.category)}`)}
                    >
                      Find similar jobs
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" icon={MessageSquare} to="/worker/messages">
                      Message
                    </Button>
                  )}
                  {canWithdraw(app.stage) && (
                    <Button size="sm" variant="ghost" icon={Undo2} onClick={() => setWithdrawing(app)}>
                      Withdraw
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" icon={Eye} onClick={() => openJob(job)}>
                    View job
                  </Button>
                </div>
              </Card>
            )
          })}
        </div>
      )}

      <Modal
        open={Boolean(withdrawing)}
        onClose={() => !busy && setWithdrawing(null)}
        title="Withdraw application?"
        description={withdrawing && jobFor(withdrawing)?.title}
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setWithdrawing(null)}>
              Keep it
            </Button>
            <Button variant="danger" loading={busy} onClick={confirmWithdraw}>
              Withdraw
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">
          Your application status will change to Withdrawn. You can apply again while the job is open.
        </p>
      </Modal>

      <JobDetail
        open={detail.open}
        job={detail.match?.job}
        match={detail.match}
        applied={detail.match && items.some((a) => a.jobId === detail.match.job.id && a.stage !== 'withdrawn')}
        onApply={() => {}}
        onMessage={() => navigate('/worker/messages')}
        onClose={() => setDetail((d) => ({ ...d, open: false }))}
      />
    </>
  )
}

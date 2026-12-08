// Live admin dashboard: platform statistics, activity and the verification queue.
import { useState } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  Download,
  Eye,
  Flag,
  Gavel,
  HardHat,
  Landmark,
  UserCheck,
  UsersRound,
  Wallet,
} from 'lucide-react'
import ChartCard, { ChartTooltip } from '@/components/charts/ChartCard'
import SegmentBar from '@/components/charts/SegmentBar'
import {
  SERIES,
  STATUS_COLORS,
  barCursor,
  barProps,
  gridProps,
  hBarProps,
  lineCursor,
  xAxisProps,
  yAxisProps,
} from '@/components/charts/chartTheme'
import Avatar from '@/components/ui/Avatar'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import StatTile from '@/components/ui/StatTile'
import { useLang } from '@/context/LanguageContext'
import { useToast } from '@/context/ToastContext'
import { adminApi } from '@/api/admin'
import { downloadCsv } from '@/lib/csv'
import { useResource } from '@/lib/useResource'
import { cn, formatCompact, formatINR, formatINRCompact, formatNumber, timeAgo } from '@/lib/utils'

const ACTIVITY_ICONS = {
  verify: [BadgeCheck, 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300'],
  dispute: [Gavel, 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-300'],
  user: [UsersRound, 'bg-sky-50 text-sky-600 dark:bg-sky-500/10 dark:text-sky-300'],
  payment: [Wallet, 'bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300'],
  panchayat: [Landmark, 'bg-violet-50 text-violet-600 dark:bg-violet-500/10 dark:text-violet-300'],
}

/** Share of growth from the latest month, as a whole percentage. */
const growth = (series, key, total) => {
  const last = series.at(-1)?.[key] ?? 0
  const before = total - last
  return before > 0 ? Math.round((last / before) * 100) : null
}

export function VerificationQueue({ limit = 6, onChange }) {
  const toast = useToast()
  const queue = useResource(() => adminApi.documents({ status: 'pending', limit }), [limit])
  const [rejecting, setRejecting] = useState(null)
  const [reason, setReason] = useState('')
  const [busyId, setBusyId] = useState(null)
  const docs = queue.data?.documents ?? []

  const review = async (doc, status, why = '') => {
    setBusyId(doc.id)
    try {
      await adminApi.reviewDocument(doc.id, { status, ...(why ? { reason: why } : {}) })
      queue.setData((d) => d && { ...d, documents: d.documents.filter((x) => x.id !== doc.id), total: d.total - 1 })
      setRejecting(null)
      setReason('')
      toast({
        tone: status === 'approved' ? 'success' : 'info',
        title: status === 'approved' ? `${doc.label} approved` : `${doc.label} sent back`,
        description: doc.owner?.name,
      })
      onChange?.()
    } catch (err) {
      toast({ tone: 'error', title: 'Review not saved', description: err.message })
    } finally {
      setBusyId(null)
    }
  }

  const view = async (doc) => {
    try {
      await adminApi.openDocument(doc.id)
    } catch (err) {
      toast({ tone: 'error', title: 'Could not open the document', description: err.message })
    }
  }

  return (
    <>
      {queue.loading && !queue.data ? (
        <LoadState loading compact />
      ) : queue.error ? (
        <LoadState error={queue.error} onRetry={queue.reload} className="mt-3" />
      ) : docs.length === 0 ? (
        <p className="mt-6 flex items-center gap-2 rounded-xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300">
          <CircleCheck size={18} /> Queue cleared. Nice work!
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          {docs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
              <Avatar name={d.owner?.name ?? '?'} size={38} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-ink">
                  {d.owner?.name ?? 'Unknown user'} <span className="font-medium text-muted">· {d.label}</span>
                </p>
                <p className="truncate text-xs text-muted">
                  {d.owner?.role} · {d.owner?.district} · uploaded {timeAgo(d.createdAt)}
                </p>
              </div>
              <div className="flex gap-1.5">
                <Button size="icon-sm" variant="ghost" aria-label={`View ${d.label}`} onClick={() => view(d)}>
                  <Eye size={16} />
                </Button>
                <Button
                  size="sm"
                  variant="danger-soft"
                  icon={CircleX}
                  disabled={busyId === d.id}
                  onClick={() => setRejecting(d)}
                >
                  Reject
                </Button>
                <Button
                  size="sm"
                  variant="success"
                  icon={CircleCheck}
                  loading={busyId === d.id}
                  onClick={() => review(d, 'approved')}
                >
                  Approve
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {queue.data?.total > docs.length && (
        <p className="mt-2 text-xs text-muted">{queue.data.total - docs.length} more waiting</p>
      )}

      <Modal
        open={Boolean(rejecting)}
        onClose={() => setRejecting(null)}
        title={rejecting && `Reject ${rejecting.label}?`}
        description={rejecting && `${rejecting.owner?.name} will see your reason and can upload a new document.`}
        icon={CircleX}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={reason.trim().length < 5}
              loading={busyId === rejecting?.id}
              onClick={() => review(rejecting, 'rejected', reason.trim())}
            >
              Reject document
            </Button>
          </>
        }
      >
        <Field label="Reason" required hint="At least 5 characters, e.g. “Photo is blurred, number not readable”.">
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={400} />
        </Field>
      </Modal>
    </>
  )
}

export default function LiveAdminDashboard() {
  const { t } = useLang()
  const stats = useResource(() => adminApi.stats(), [])
  const s = stats.data

  if (!s) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Admin console" title="Platform overview" description={t('dash.adminSub')} />
        <LoadState loading={stats.loading} error={stats.error} onRetry={stats.reload} />
      </div>
    )
  }

  const { users, complaints, payments } = s
  const exportReport = () =>
    downloadCsv(
      `karya-setu-report-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Metric', 'Value'],
      [
        ['Registered workers', users.worker],
        ['Employers', users.employer],
        ['Verified workers & employers', users.verified],
        ['Suspended accounts', users.suspended],
        ['Documents awaiting review', s.verificationQueue.pending],
        ['Active complaints', complaints.active],
        ['Complaints past SLA', complaints.slaBreached],
        ['Complaints resolved', complaints.byStatus.resolved],
        ['Avg. resolution (hours)', complaints.avgResolutionHours ?? ''],
        ['Wages recovered (INR)', complaints.wagesRecovered],
        ['Wages paid, last 6 months (INR)', payments.paidInPeriod],
        ['Outstanding wages (INR)', payments.outstanding.amount],
        ['Overdue wages (INR)', payments.overdue.amount],
        ['On-time payment rate (%)', payments.onTimeRate ?? ''],
        ...payments.monthly.map((m) => [`Wages paid ${m.key}`, m.amount]),
      ],
    )

  const pipeline = [
    { label: 'Resolved', value: complaints.byStatus.resolved, color: STATUS_COLORS.good, icon: CircleCheck },
    { label: 'In review', value: complaints.byStatus['in-review'], color: STATUS_COLORS.warning, icon: Clock },
    { label: 'Open', value: complaints.byStatus.open, color: STATUS_COLORS.serious, icon: CircleDashed },
    { label: 'Escalated', value: complaints.byStatus.escalated, color: STATUS_COLORS.critical, icon: Flag },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Admin console"
        title="Platform overview"
        description={t('dash.adminSub')}
        actions={
          <Button variant="outline" icon={Download} onClick={exportReport}>
            Export report
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Registered workers"
          value={formatNumber(users.worker)}
          delta={growth(s.registrations, 'workers', users.worker)}
          deltaLabel="this month"
          icon={HardHat}
          tone="brand"
          trend={s.registrations.map((m) => m.workers)}
        />
        <StatTile
          label="Employers"
          value={formatNumber(users.employer)}
          delta={growth(s.registrations, 'employers', users.employer)}
          deltaLabel="this month"
          icon={Building2}
          tone="saffron"
          trend={s.registrations.map((m) => m.employers)}
        />
        <StatTile
          label="Wages paid · 6 months"
          value={formatINR(payments.paidInPeriod)}
          footer={payments.onTimeRate === null ? 'no payments yet' : `${payments.onTimeRate}% paid on time`}
          icon={Wallet}
          tone="success"
          trend={payments.monthly.map((m) => m.amount)}
        />
        <StatTile
          label="Active complaints"
          value={formatNumber(complaints.active)}
          footer={`${complaints.slaBreached} past the 72-hour SLA`}
          icon={Gavel}
          tone="rose"
        />
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {[
          {
            icon: UserCheck,
            tone: 'text-sky-600 bg-sky-50 dark:bg-sky-500/10 dark:text-sky-300',
            label: 'Verification queue',
            value: s.verificationQueue.pending,
            note: s.verificationQueue.pending ? `avg wait ${s.verificationQueue.avgWaitHours} h` : 'all clear',
            to: '/admin/users?tab=pendingDocs',
          },
          {
            icon: Gavel,
            tone: 'text-amber-600 bg-amber-50 dark:bg-amber-500/10 dark:text-amber-300',
            label: 'Open disputes',
            value: complaints.byStatus.open + complaints.byStatus['in-review'],
            note: `${complaints.slaBreached} past SLA`,
            to: '/admin/disputes',
          },
          {
            icon: Wallet,
            tone: 'text-rose-600 bg-rose-50 dark:bg-rose-500/10 dark:text-rose-300',
            label: 'Overdue wages',
            value: formatINRCompact(payments.overdue.amount),
            note: `${payments.overdue.count} record${payments.overdue.count === 1 ? '' : 's'}`,
            to: '/admin/payments?overdue=true',
          },
        ].map((item) => (
          <Card key={item.label} className="flex items-center gap-4 p-4">
            <span className={cn('grid size-12 shrink-0 place-items-center rounded-2xl', item.tone)}>
              <item.icon size={22} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink-2">{item.label}</p>
              <p className="text-2xl font-extrabold text-ink">
                {item.value} <span className="text-xs font-semibold text-muted">· {item.note}</span>
              </p>
            </div>
            <Button variant="ghost" size="icon-sm" to={item.to} aria-label={`Open ${item.label}`}>
              <ArrowRight size={16} />
            </Button>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <ChartCard
          className="lg:col-span-2"
          title="New registrations"
          subtitle="Workers per month, last 12 months"
          table={{
            columns: [
              { key: 'month', label: 'Month' },
              { key: 'workers', label: 'Workers', align: 'right', format: formatNumber },
              { key: 'employers', label: 'Employers', align: 'right', format: formatNumber },
            ],
            rows: s.registrations,
          }}
        >
          <ResponsiveContainer>
            <AreaChart data={s.registrations} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="month" {...xAxisProps} />
              <YAxis {...yAxisProps} tickFormatter={formatCompact} allowDecimals={false} />
              <Tooltip content={<ChartTooltip />} cursor={lineCursor} />
              <Area
                type="monotone"
                dataKey="workers"
                name="New workers"
                stroke={SERIES[0]}
                strokeWidth={2}
                fill={SERIES[0]}
                fillOpacity={0.1}
                activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--surface)' }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card className="flex flex-col p-5">
          <CardHeader title="Dispute pipeline" subtitle={`${complaints.total} complaints in total`} />
          <SegmentBar className="mt-5" columns={1} segments={pipeline} />
          <dl className="mt-5 mb-4 grid grid-cols-2 gap-2 border-t border-line pt-4">
            {[
              [
                'Avg. resolution',
                complaints.avgResolutionHours === null
                  ? '—'
                  : complaints.avgResolutionHours >= 48
                    ? `${Math.round((complaints.avgResolutionHours / 24) * 10) / 10} days`
                    : `${complaints.avgResolutionHours} h`,
              ],
              ['Wages recovered', formatINR(complaints.wagesRecovered)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-surface-2 p-3">
                <dt className="text-xs font-semibold text-muted">{label}</dt>
                <dd className="mt-0.5 text-lg font-extrabold text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <Button variant="outline" className="mt-auto w-full" iconRight={ArrowRight} to="/admin/disputes">
            Review disputes
          </Button>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <ChartCard
          title="Wages paid"
          subtitle="Across all employers, per month"
          height={290}
          table={{
            columns: [
              { key: 'month', label: 'Month' },
              { key: 'workers', label: 'Workers paid', align: 'right' },
              { key: 'amount', label: 'Wages paid', align: 'right', format: formatINR },
            ],
            rows: payments.monthly,
          }}
        >
          <ResponsiveContainer>
            <BarChart data={payments.monthly} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="month" {...xAxisProps} />
              <YAxis {...yAxisProps} tickFormatter={formatINRCompact} />
              <Tooltip content={<ChartTooltip valueFormatter={formatINR} />} cursor={barCursor} />
              <Bar dataKey="amount" name="Wages paid" fill={SERIES[0]} {...barProps} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Complaints by category"
          subtitle="All time"
          height={290}
          table={{
            columns: [
              { key: 'category', label: 'Category' },
              { key: 'count', label: 'Complaints', align: 'right' },
            ],
            rows: complaints.byCategory,
          }}
        >
          {complaints.byCategory.length ? (
            <ResponsiveContainer>
              <BarChart
                data={complaints.byCategory}
                layout="vertical"
                margin={{ top: 0, right: 16, left: 0, bottom: 0 }}
                barCategoryGap={6}
              >
                <CartesianGrid {...gridProps} horizontal={false} vertical />
                <XAxis type="number" {...xAxisProps} allowDecimals={false} />
                <YAxis type="category" dataKey="category" {...yAxisProps} width={150} />
                <Tooltip content={<ChartTooltip />} cursor={barCursor} />
                <Bar dataKey="count" name="Complaints" fill={SERIES[0]} {...hBarProps} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="grid h-full place-items-center text-sm text-muted">No complaints yet.</p>
          )}
        </ChartCard>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <ChartCard
          title="Users by district"
          subtitle="Workers and employers"
          height={290}
          table={{
            columns: [
              { key: 'district', label: 'District' },
              { key: 'workers', label: 'Workers', align: 'right' },
              { key: 'employers', label: 'Employers', align: 'right' },
            ],
            rows: s.districts,
          }}
        >
          <ResponsiveContainer>
            <BarChart data={s.districts} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="district" {...xAxisProps} interval={0} tick={{ ...xAxisProps.tick, fontSize: 11 }} />
              <YAxis {...yAxisProps} allowDecimals={false} />
              <Tooltip content={<ChartTooltip />} cursor={barCursor} />
              <Bar dataKey="workers" name="Workers" stackId="u" fill={SERIES[0]} maxBarSize={28} />
              <Bar
                dataKey="employers"
                name="Employers"
                stackId="u"
                fill={SERIES[1]}
                maxBarSize={28}
                radius={[4, 4, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card className="p-5">
          <CardHeader title="Recent activity" />
          {s.activity.length === 0 ? (
            <p className="mt-4 text-sm text-muted">Admin and complaint activity will appear here.</p>
          ) : (
            <ul className="mt-4 space-y-4">
              {s.activity.map((a) => {
                const [Icon, tone] = ACTIVITY_ICONS[a.type] ?? ACTIVITY_ICONS.user
                return (
                  <li key={a.id} className="flex items-start gap-3">
                    <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', tone)}>
                      <Icon size={17} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-ink">{a.text}</p>
                      <p className="text-xs text-muted">{timeAgo(a.at)}</p>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <CardHeader
          title="Pending verifications"
          subtitle="Oldest first · approve or send back"
          action={
            <Button variant="ghost" size="sm" iconRight={ArrowRight} to="/admin/users?tab=pendingDocs">
              All
            </Button>
          }
        />
        <VerificationQueue limit={5} onChange={stats.reload} />
      </Card>
    </div>
  )
}

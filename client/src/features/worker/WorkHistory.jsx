import { useMemo, useState } from 'react'
import {
  BadgeCheck,
  Briefcase,
  Building2,
  CalendarCheck,
  CheckCircle2,
  Eye,
  History,
  MapPin,
} from 'lucide-react'
import { workHistoryApi } from '@/api/attendance'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import CategoryIcon from '@/components/ui/CategoryIcon'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import { ProgressRing } from '@/components/ui/Progress'
import StatTile from '@/components/ui/StatTile'
import Tabs from '@/components/ui/Tabs'
import { workHistory as mockWorkHistory } from '@/data/lifecycle'
import { isMockMode } from '@/lib/api'
import { useResource } from '@/lib/useResource'
import { formatDate, formatINR } from '@/lib/utils'

function mockRecords() {
  return mockWorkHistory.map((h) => ({
    id: h.id,
    applicationId: h.id,
    jobId: h.id,
    jobTitle: `${h.role} · ${h.site}`,
    category: h.role.includes('Tile') ? 'Tile fitter' : 'Mason',
    jobType: 'contract',
    area: h.site,
    district: 'Jaipur',
    wage: 800,
    duration: `${h.days} days`,
    shift: '8 AM – 6 PM',
    jobStatus: h.to ? 'closed' : 'active',
    employer: { name: h.employer, verified: true, businessType: 'Builder / contractor' },
    joiningDate: h.from,
    completionDate: h.to,
    isCompleted: Boolean(h.to),
    remarks: '',
    attendanceSummary: {
      totalWorkingDays: h.days,
      presentDays: Math.max(0, h.days - Math.floor(h.days * 0.05)),
      absentDays: Math.floor(h.days * 0.05),
      halfDays: 0,
      totalHours: h.days * 8,
      attendanceRate: h.days ? 95 : 0,
    },
  }))
}

export default function WorkHistory() {
  const [tab, setTab] = useState('all')
  const [selected, setSelected] = useState(null)

  const live = useResource(() => (isMockMode ? Promise.resolve(null) : workHistoryApi.list()), [])
  const detail = useResource(
    () => (isMockMode || !selected ? Promise.resolve(null) : workHistoryApi.get(selected.applicationId)),
    [selected?.applicationId],
  )

  const records = useMemo(() => (isMockMode ? mockRecords() : live.data?.records ?? []), [live.data])
  const summary = useMemo(() => {
    if (!isMockMode && live.data?.summary) return live.data.summary
    const totalWorkingDays = records.reduce((s, r) => s + r.attendanceSummary.totalWorkingDays, 0)
    const presentDays = records.reduce((s, r) => s + r.attendanceSummary.presentDays, 0)
    const absentDays = records.reduce((s, r) => s + r.attendanceSummary.absentDays, 0)
    const completedJobs = records.filter((r) => r.isCompleted).length
    return {
      totalJobs: records.length,
      ongoingJobs: records.length - completedJobs,
      completedJobs,
      totalWorkingDays,
      presentDays,
      absentDays,
      overallAttendanceRate: totalWorkingDays ? Math.round((presentDays / totalWorkingDays) * 100) : 0,
    }
  }, [live.data, records])

  const visible = useMemo(() => {
    if (tab === 'ongoing') return records.filter((r) => !r.isCompleted)
    if (tab === 'completed') return records.filter((r) => r.isCompleted)
    return records
  }, [records, tab])

  return (
    <>
      <PageHeader
        title="Work history"
        description="Verified employment records from your accepted and completed jobs, with attendance summaries."
        actions={
          <Button variant="outline" icon={CalendarCheck} to="/worker/attendance">
            View attendance
          </Button>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Accepted jobs"
          value={summary.totalJobs}
          footer={`${summary.ongoingJobs} ongoing · ${summary.completedJobs} completed`}
          icon={Briefcase}
          tone="brand"
        />
        <StatTile
          label="Total working days"
          value={summary.totalWorkingDays}
          footer="recorded across all jobs"
          icon={CalendarCheck}
          tone="sky"
        />
        <StatTile
          label="Present days"
          value={summary.presentDays}
          footer={`${summary.absentDays} absent days`}
          icon={CheckCircle2}
          tone="success"
        />
        <StatTile
          label="Attendance rate"
          value={`${summary.overallAttendanceRate}%`}
          footer="verified by employers"
          icon={History}
          tone="violet"
        />
      </div>

      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'all', label: 'All jobs', count: records.length },
          { value: 'ongoing', label: 'Ongoing', count: summary.ongoingJobs },
          { value: 'completed', label: 'Completed', count: summary.completedJobs },
        ]}
      />

      {!isMockMode && (live.loading || live.error) ? (
        <LoadState loading={live.loading} error={live.error} onRetry={live.reload} />
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState
            icon={History}
            title="No work history yet"
            description="Once an employer accepts your application, your employment record and attendance appear here."
            action={<Button to="/worker/jobs">Find jobs</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {visible.map((rec) => {
            const att = rec.attendanceSummary
            return (
              <Card key={rec.id} className="p-4 sm:p-5">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-center">
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    <CategoryIcon category={rec.category} size={50} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-bold text-ink">{rec.jobTitle}</h3>
                        <Badge tone={rec.isCompleted ? 'neutral' : 'success'}>
                          {rec.isCompleted ? 'Completed' : 'Ongoing'}
                        </Badge>
                        {rec.jobStatus === 'closed' && <Badge tone="neutral">Job closed</Badge>}
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
                        <span className="flex items-center gap-1 font-medium text-ink">
                          <Building2 size={14} className="text-muted" />
                          {rec.employer.name}
                          {rec.employer.verified && <BadgeCheck size={14} className="text-brand-500" />}
                        </span>
                        {rec.area && (
                          <span className="flex items-center gap-1">
                            <MapPin size={14} className="text-muted" /> {rec.area}, {rec.district}
                          </span>
                        )}
                        {rec.wage > 0 && <span>{formatINR(rec.wage)}/day</span>}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        Joined {formatDate(rec.joiningDate)} ·{' '}
                        {rec.completionDate ? `Completed ${formatDate(rec.completionDate)}` : 'Currently active'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-5">
                    <div className="grid grid-cols-3 gap-3 text-center">
                      <div className="rounded-xl bg-surface-2 px-3 py-2">
                        <p className="text-sm font-extrabold text-ink tabular">{att.totalWorkingDays}</p>
                        <p className="text-[11px] text-muted">Days</p>
                      </div>
                      <div className="rounded-xl bg-emerald-50 px-3 py-2 dark:bg-emerald-500/10">
                        <p className="text-sm font-extrabold text-emerald-700 tabular dark:text-emerald-300">
                          {att.presentDays}
                        </p>
                        <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Present</p>
                      </div>
                      <div className="rounded-xl bg-rose-50 px-3 py-2 dark:bg-rose-500/10">
                        <p className="text-sm font-extrabold text-rose-700 tabular dark:text-rose-300">
                          {att.absentDays}
                        </p>
                        <p className="text-[11px] text-rose-700/80 dark:text-rose-300/80">Absent</p>
                      </div>
                    </div>

                    <ProgressRing
                      value={att.attendanceRate}
                      size={54}
                      stroke={5}
                      color="var(--color-emerald-500)"
                      track="var(--surface-2)"
                    >
                      <span className="text-[11px] font-extrabold text-ink">{att.attendanceRate}%</span>
                    </ProgressRing>

                    <Button size="sm" variant="outline" icon={Eye} onClick={() => setSelected(rec)}>
                      Details
                    </Button>
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        side="right"
        title={selected?.jobTitle}
        description={selected && `${selected.employer.name} · ${selected.area ? `${selected.area}, ` : ''}${selected.district}`}
      >
        {selected && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-surface-2 p-3">
                <p className="text-xs font-semibold text-muted">Joining date</p>
                <p className="mt-1 font-bold text-ink">{formatDate(selected.joiningDate)}</p>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <p className="text-xs font-semibold text-muted">Completion date</p>
                <p className="mt-1 font-bold text-ink">
                  {selected.completionDate ? formatDate(selected.completionDate) : 'Ongoing'}
                </p>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <p className="text-xs font-semibold text-muted">Daily wage</p>
                <p className="mt-1 font-bold text-ink">{selected.wage ? `${formatINR(selected.wage)}/day` : '—'}</p>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <p className="text-xs font-semibold text-muted">Attendance</p>
                <p className="mt-1 font-bold text-ink">
                  {selected.attendanceSummary.presentDays}/{selected.attendanceSummary.totalWorkingDays} days ({selected.attendanceSummary.attendanceRate}%)
                </p>
              </div>
            </div>

            {selected.remarks && (
              <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm text-ink-2">
                <b className="text-ink">Employer note:</b> {selected.remarks}
              </div>
            )}

            <div>
              <h3 className="mb-3 font-bold text-ink">Attendance log</h3>
              {isMockMode ? (
                <p className="text-sm text-muted">
                  Summary: {selected.attendanceSummary.presentDays} present, {selected.attendanceSummary.absentDays} absent across {selected.attendanceSummary.totalWorkingDays} days.
                </p>
              ) : detail.loading || detail.error ? (
                <LoadState compact loading={detail.loading} error={detail.error} onRetry={detail.reload} />
              ) : (detail.data?.attendance ?? []).length === 0 ? (
                <p className="rounded-xl bg-surface-2 p-4 text-sm text-muted">
                  No attendance entries recorded for this job yet.
                </p>
              ) : (
                <ul className="divide-y divide-line rounded-2xl border border-line">
                  {(detail.data?.attendance ?? []).map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                      <div>
                        <p className="font-semibold text-ink">{formatDate(entry.date)}</p>
                        <p className="text-xs text-muted">
                          {entry.checkIn ? `Check-in ${entry.checkIn} · ` : ''}
                          {entry.hoursWorked} h
                          {entry.note ? ` · ${entry.note}` : ''}
                        </p>
                      </div>
                      <StatusBadge status={entry.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}

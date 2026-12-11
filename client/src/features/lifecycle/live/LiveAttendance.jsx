import { useMemo, useState } from 'react'
import {
  Briefcase,
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  History,
  Pencil,
  Save,
  Users,
} from 'lucide-react'
import { attendanceApi } from '@/api/attendance'
import { jobsApi } from '@/api/jobs'
import Avatar from '@/components/ui/Avatar'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import { ProgressRing } from '@/components/ui/Progress'
import StatTile from '@/components/ui/StatTile'
import { useAuth } from '@/context/AuthContext'
import { useToast } from '@/context/ToastContext'
import { useResource } from '@/lib/useResource'
import { cn, formatDate } from '@/lib/utils'

const todayYmd = () => {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const DAY_STYLES = {
  present: ['bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200', CircleCheck, 'Present'],
  half: ['bg-amber-50 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200', Clock, 'Half day'],
  absent: ['bg-rose-50 text-rose-800 dark:bg-rose-500/15 dark:text-rose-200', CircleX, 'Absent'],
  today: ['bg-surface text-ink ring-2 ring-brand-500', null, 'Today'],
  unmarked: ['bg-surface-2 text-muted', null, 'No record'],
  upcoming: ['border border-dashed border-line text-muted/60', null, 'Upcoming'],
}

const STATUS_BUTTONS = [
  ['present', 'P', 'Present'],
  ['half', 'H', 'Half day'],
  ['absent', 'A', 'Absent'],
]

function LiveWorkerAttendance() {
  const [cursor, setCursor] = useState(() => ({ y: new Date().getFullYear(), m: new Date().getMonth() }))
  const [jobId, setJobId] = useState('all')
  const [selectedDate, setSelectedDate] = useState(null)

  const monthKey = `${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}`
  const monthLabel = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(
    new Date(cursor.y, cursor.m, 1),
  )
  const [now] = useState(() => new Date())
  const isCurrentMonth = cursor.y === now.getFullYear() && cursor.m === now.getMonth()

  const monthData = useResource(
    () => attendanceApi.forWorker({ month: monthKey, ...(jobId !== 'all' ? { jobId } : {}) }),
    [monthKey, jobId],
  )
  const overallData = useResource(
    () => attendanceApi.forWorker(jobId !== 'all' ? { jobId } : {}),
    [jobId],
  )

  const records = useMemo(() => monthData.data?.records ?? [], [monthData.data?.records])
  const byJob = overallData.data?.byJob ?? monthData.data?.byJob ?? []
  const overallSummary = overallData.data?.summary ?? {
    totalDays: 0,
    presentDays: 0,
    absentDays: 0,
    halfDays: 0,
    totalHours: 0,
    attendanceRate: 0,
  }
  const monthSummary = monthData.data?.summary ?? {
    totalDays: 0,
    presentDays: 0,
    absentDays: 0,
    halfDays: 0,
    totalHours: 0,
    attendanceRate: 0,
  }

  const recordByDate = useMemo(() => {
    const map = new Map()
    for (const r of records) {
      if (!map.has(r.date)) map.set(r.date, [])
      map.get(r.date).push(r)
    }
    return map
  }, [records])

  const calendarDays = useMemo(() => {
    const daysInMonth = new Date(cursor.y, cursor.m + 1, 0).getDate()
    const todayStr = todayYmd()
    return Array.from({ length: daysInMonth }, (_, i) => {
      const day = i + 1
      const ymd = `${monthKey}-${String(day).padStart(2, '0')}`
      const dayRecords = recordByDate.get(ymd) ?? []
      let status = 'unmarked'
      if (dayRecords.length > 0) {
        if (dayRecords.some((r) => r.status === 'present')) status = 'present'
        else if (dayRecords.some((r) => r.status === 'half')) status = 'half'
        else status = 'absent'
      } else if (ymd > todayStr) {
        status = 'upcoming'
      } else if (ymd === todayStr) {
        status = 'today'
      }
      return { day, ymd, status, dayRecords }
    })
  }, [cursor.y, cursor.m, monthKey, recordByDate])

  const offset = (new Date(cursor.y, cursor.m, 1).getDay() + 6) % 7
  const shiftCursor = (delta) =>
    setCursor(({ y, m }) => {
      const d = new Date(y, m + delta, 1)
      return { y: d.getFullYear(), m: d.getMonth() }
    })

  const selectedRecords = selectedDate ? recordByDate.get(selectedDate) ?? [] : []

  return (
    <>
      <PageHeader
        title="My attendance"
        description="Track your daily attendance, job-wise totals, and hours worked across accepted jobs."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <Select value={jobId} onChange={(e) => setJobId(e.target.value)} aria-label="Filter by job">
                <option value="all">All accepted jobs</option>
                {byJob.map((g) => (
                  <option key={g.jobId} value={g.jobId}>
                    {g.job?.title || 'Job'}
                  </option>
                ))}
              </Select>
            </div>
            <Button variant="outline" icon={History} to="/worker/work-history">
              Work history
            </Button>
          </div>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Total working days" value={overallSummary.totalDays} footer="all time" icon={CalendarCheck} tone="brand" />
        <StatTile label="Present days" value={overallSummary.presentDays} footer={`${overallSummary.halfDays} half days`} icon={CircleCheck} tone="success" />
        <StatTile label="Absent days" value={overallSummary.absentDays} footer={`${overallSummary.totalHours} hrs logged`} icon={CircleX} tone="rose" />
        <StatTile label="Attendance rate" value={`${overallSummary.attendanceRate}%`} footer={`${monthSummary.presentDays} present in ${monthLabel.split(' ')[0]}`} icon={Clock} tone="violet" />
      </div>

      {monthData.loading || monthData.error ? (
        <LoadState loading={monthData.loading} error={monthData.error} onRetry={monthData.reload} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-bold text-ink">{monthLabel}</h2>
                <p className="text-xs text-muted">Tap a date to inspect job-wise attendance details</p>
              </div>
              <div className="flex gap-1">
                <Button variant="outline" size="icon-sm" aria-label="Previous month" onClick={() => shiftCursor(-1)}>
                  <ChevronLeft size={16} />
                </Button>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Next month"
                  disabled={isCurrentMonth}
                  onClick={() => shiftCursor(1)}
                >
                  <ChevronRight size={16} />
                </Button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-7 gap-1.5 sm:gap-2">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
                <div key={d} className="pb-1 text-center text-[11px] font-semibold text-muted sm:text-xs">
                  {d}
                </div>
              ))}
              {Array.from({ length: offset }, (_, i) => (
                <div key={`pad-${i}`} />
              ))}
              {calendarDays.map((d) => {
                const [style, Icon, label] = DAY_STYLES[d.status]
                const active = selectedDate === d.ymd
                return (
                  <button
                    key={d.day}
                    type="button"
                    onClick={() => setSelectedDate(d.ymd)}
                    title={`${d.ymd}: ${label}`}
                    className={cn(
                      'flex aspect-square flex-col items-center justify-center gap-0.5 rounded-xl text-sm font-bold transition',
                      style,
                      active && 'ring-2 ring-brand-600 ring-offset-2 ring-offset-surface',
                    )}
                  >
                    {d.day}
                    {Icon && <Icon size={12} className="hidden sm:block" aria-hidden="true" />}
                  </button>
                )
              })}
            </div>

            <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs">
              {['present', 'half', 'absent'].map((s) => {
                const [style, Icon, label] = DAY_STYLES[s]
                const count =
                  s === 'present' ? monthSummary.presentDays : s === 'half' ? monthSummary.halfDays : monthSummary.absentDays
                return (
                  <li key={s} className="flex items-center gap-1.5 text-ink-2">
                    <span className={cn('grid size-5 place-items-center rounded-md', style)}>
                      {Icon && <Icon size={11} />}
                    </span>
                    {label} <b className="text-ink">{count}</b>
                  </li>
                )
              })}
            </ul>

            {selectedDate && (
              <div className="mt-4 rounded-2xl border border-line bg-surface-2 p-3.5">
                <p className="text-xs font-bold tracking-wider text-muted uppercase">
                  {formatDate(selectedDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                </p>
                {selectedRecords.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">No attendance recorded on this date.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {selectedRecords.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-ink">{r.job?.title || 'Job'}</p>
                          <p className="text-xs text-muted">
                            {r.job?.employerName} {r.checkIn ? `· In ${r.checkIn}` : ''} · {r.hoursWorked} h
                            {r.note ? ` · ${r.note}` : ''}
                          </p>
                        </div>
                        <StatusBadge status={r.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Card>

          <div className="space-y-6">
            <Card className="p-5">
              <CardHeader title="Job-wise attendance" subtitle="Breakdown across your accepted jobs" />
              {byJob.length === 0 ? (
                <p className="mt-4 text-sm text-muted">No accepted jobs yet. Once hired, job attendance appears here.</p>
              ) : (
                <ul className="mt-4 space-y-3">
                  {byJob.map((g) => (
                    <li key={g.jobId} className="flex items-center gap-3 rounded-2xl border border-line p-3">
                      <ProgressRing
                        value={g.attendanceRate}
                        size={48}
                        stroke={5}
                        color="var(--color-emerald-500)"
                        track="var(--surface-2)"
                      >
                        <span className="text-[11px] font-extrabold text-ink">{g.attendanceRate}%</span>
                      </ProgressRing>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-ink">{g.job?.title || 'Job'}</p>
                        <p className="truncate text-xs text-muted">
                          {g.job?.employerName} · {g.presentDays} present · {g.absentDays} absent ({g.totalDays} days)
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="overflow-hidden">
              <div className="p-5 pb-3">
                <CardHeader title="Attendance log" subtitle={`${records.length} records in ${monthLabel}`} />
              </div>
              {records.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted">No attendance records for this month.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="table-base min-w-[460px]">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Job</th>
                        <th>Hours</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {records.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <p className="font-semibold text-ink">{formatDate(r.date)}</p>
                            {r.checkIn && <p className="text-xs text-muted">In {r.checkIn}</p>}
                          </td>
                          <td>
                            <p className="max-w-[180px] truncate font-medium text-ink-2">{r.job?.title || 'Job'}</p>
                            {r.note && <p className="max-w-[180px] truncate text-xs text-muted">{r.note}</p>}
                          </td>
                          <td className="tabular text-ink-2">{r.hoursWorked} h</td>
                          <td>
                            <StatusBadge status={r.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  )
}

function LiveEmployerAttendance() {
  const toast = useToast()
  const [selectedJobId, setSelectedJobId] = useState('')
  const [workDate, setWorkDate] = useState(todayYmd)
  const [draftStatuses, setDraftStatuses] = useState({}) // { [workerId]: { status, checkIn, note } }
  const [saving, setSaving] = useState(false)
  const [editingRecord, setEditingRecord] = useState(null)
  const [editForm, setEditForm] = useState({ status: 'present', checkIn: '', note: '' })

  const jobsRes = useResource(() => jobsApi.mine({ status: 'all', limit: 100 }), [])
  const jobs = useMemo(() => {
    const list = jobsRes.data?.jobs ?? []
    return [...list].sort((a, b) => (a.status === 'active' ? -1 : 1) - (b.status === 'active' ? -1 : 1))
  }, [jobsRes.data])

  const activeJobId = selectedJobId || jobs[0]?.id || ''

  const dayData = useResource(
    () => (activeJobId ? attendanceApi.forJob(activeJobId, { date: workDate }) : Promise.resolve(null)),
    [activeJobId, workDate],
  )
  const historyData = useResource(
    () => (activeJobId ? attendanceApi.forJob(activeJobId) : Promise.resolve(null)),
    [activeJobId],
  )

  const acceptedWorkers = dayData.data?.acceptedWorkers ?? []
  const dayRecords = useMemo(() => dayData.data?.records ?? [], [dayData.data?.records])
  const historyRecords = historyData.data?.records ?? []

  const existingByWorker = useMemo(
    () => new Map(dayRecords.map((r) => [r.workerId, r])),
    [dayRecords],
  )

  const nowHHMM = () => new Date().toTimeString().slice(0, 5)

  const effectiveFor = (workerId) => {
    const draft = draftStatuses[workerId]
    if (draft) return draft
    const existing = existingByWorker.get(workerId)
    if (existing) return { status: existing.status, checkIn: existing.checkIn || '', note: existing.note || '' }
    return { status: null, checkIn: '', note: '' }
  }

  const setWorkerDraft = (workerId, status) => {
    setDraftStatuses((prev) => {
      const current = prev[workerId] || existingByWorker.get(workerId)
      return {
        ...prev,
        [workerId]: {
          status,
          checkIn: status === 'absent' ? '' : current?.checkIn || nowHHMM(),
          note: current?.note || '',
        },
      }
    })
  }

  const markAllPresent = () => {
    const time = nowHHMM()
    setDraftStatuses((prev) => {
      const next = { ...prev }
      for (const w of acceptedWorkers) {
        const existing = existingByWorker.get(w.workerId)
        next[w.workerId] = {
          status: 'present',
          checkIn: existing?.checkIn || time,
          note: prev[w.workerId]?.note ?? existing?.note ?? '',
        }
      }
      return next
    })
    toast({ tone: 'info', title: `${acceptedWorkers.length} workers set to Present`, description: 'Click Save attendance to persist.' })
  }

  const saveBulk = async () => {
    const recordsToSave = acceptedWorkers
      .map((w) => {
        const eff = effectiveFor(w.workerId)
        if (!eff.status) return null
        return {
          workerId: w.workerId,
          status: eff.status,
          checkIn: eff.checkIn || '',
          note: eff.note || '',
        }
      })
      .filter(Boolean)

    if (!recordsToSave.length) {
      toast({ tone: 'warning', title: 'Mark at least one worker before saving' })
      return
    }

    setSaving(true)
    try {
      await attendanceApi.markBulk({ jobId: activeJobId, date: workDate, records: recordsToSave })
      setDraftStatuses({})
      await Promise.all([dayData.reload(), historyData.reload()])
      toast({ title: 'Attendance saved', description: `${recordsToSave.length} worker records saved for ${formatDate(workDate)}.` })
    } catch (err) {
      toast({ tone: 'danger', title: 'Could not save attendance', description: err.message })
    } finally {
      setSaving(false)
    }
  }

  const openCorrection = (rec) => {
    setEditingRecord(rec)
    setEditForm({ status: rec.status, checkIn: rec.checkIn || '', note: rec.note || '' })
  }

  const saveCorrection = async () => {
    if (!editingRecord) return
    setSaving(true)
    try {
      await attendanceApi.update(editingRecord.id, {
        status: editForm.status,
        checkIn: editForm.status === 'absent' ? '' : editForm.checkIn,
        note: editForm.note.trim(),
      })
      setEditingRecord(null)
      await Promise.all([dayData.reload(), historyData.reload()])
      toast({ title: 'Attendance updated', description: `${editingRecord.worker?.name || 'Worker'} · ${formatDate(editingRecord.date)}` })
    } catch (err) {
      toast({ tone: 'danger', title: 'Update failed', description: err.message })
    } finally {
      setSaving(false)
    }
  }

  const dayCounts = useMemo(() => {
    let present = 0
    let absent = 0
    let half = 0
    for (const w of acceptedWorkers) {
      const st = effectiveFor(w.workerId).status
      if (st === 'present') present += 1
      else if (st === 'absent') absent += 1
      else if (st === 'half') half += 1
    }
    return { present, absent, half, unmarked: Math.max(0, acceptedWorkers.length - present - absent - half) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acceptedWorkers, draftStatuses, existingByWorker])

  return (
    <>
      <PageHeader
        title="Attendance"
        description="Mark daily attendance for accepted workers, review summaries, and correct records."
        actions={
          acceptedWorkers.length > 0 && (
            <>
              <Button variant="outline" icon={CircleCheck} disabled={saving} onClick={markAllPresent}>
                Mark all present
              </Button>
              <Button icon={Save} loading={saving} onClick={saveBulk}>
                Save attendance
              </Button>
            </>
          )
        }
      />

      {jobsRes.loading || jobsRes.error ? (
        <LoadState loading={jobsRes.loading} error={jobsRes.error} onRetry={jobsRes.reload} />
      ) : jobs.length === 0 ? (
        <Card>
          <EmptyState
            icon={Briefcase}
            title="No jobs posted yet"
            description="Post a job and accept applicants before marking attendance."
            action={<Button to="/employer/post-job">Post a job</Button>}
          />
        </Card>
      ) : (
        <>
          <Card className="mb-5 grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-[1fr_220px_auto] lg:items-end">
            <Field label="Job">
              <Select
                value={activeJobId}
                onChange={(e) => {
                  setSelectedJobId(e.target.value)
                  setDraftStatuses({})
                }}
              >
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.title} ({j.status})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Work date">
              <Input
                type="date"
                max={todayYmd()}
                value={workDate}
                onChange={(e) => {
                  if (e.target.value) {
                    setWorkDate(e.target.value)
                    setDraftStatuses({})
                  }
                }}
              />
            </Field>
            <div className="flex items-center gap-2 text-sm text-ink-2 lg:pb-2.5">
              <Users size={16} className="text-muted" />
              <span>
                <b className="text-ink">{acceptedWorkers.length}</b> accepted worker{acceptedWorkers.length === 1 ? '' : 's'}
              </span>
            </div>
          </Card>

          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile label="Accepted workers" value={acceptedWorkers.length} icon={Users} tone="brand" />
            <StatTile label="Present" value={dayCounts.present} footer={formatDate(workDate)} icon={CircleCheck} tone="success" />
            <StatTile label="Half day" value={dayCounts.half} footer={`${dayCounts.unmarked} unmarked`} icon={Clock} tone="saffron" />
            <StatTile label="Absent" value={dayCounts.absent} footer={formatDate(workDate)} icon={CircleX} tone="rose" />
          </div>

          {dayData.loading || dayData.error ? (
            <LoadState loading={dayData.loading} error={dayData.error} onRetry={dayData.reload} />
          ) : acceptedWorkers.length === 0 ? (
            <Card>
              <EmptyState
                icon={Users}
                title="No accepted workers for this job"
                description="Only workers whose applications have been accepted are eligible for attendance marking."
                action={<Button to={`/employer/candidates?job=${activeJobId}`}>Review applicants</Button>}
              />
            </Card>
          ) : (
            <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <Card className="overflow-hidden">
                <div className="p-5 pb-3">
                  <CardHeader
                    title={`Roster · ${formatDate(workDate)}`}
                    subtitle="Select P / H / A and click Save attendance, or edit an existing entry"
                  />
                </div>
                <div className="overflow-x-auto">
                  <table className="table-base min-w-[640px]">
                    <thead>
                      <tr>
                        <th>Worker</th>
                        <th>Overall</th>
                        <th>Check-in</th>
                        <th>Mark status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {acceptedWorkers.map((w) => {
                        const existing = existingByWorker.get(w.workerId)
                        const eff = effectiveFor(w.workerId)
                        return (
                          <tr key={w.workerId}>
                            <td>
                              <div className="flex items-center gap-3">
                                <Avatar name={w.name} size={34} verified={w.verified} />
                                <div>
                                  <p className="font-semibold text-ink">{w.name}</p>
                                  <p className="text-xs text-muted">
                                    {w.primarySkill} {w.workerCode ? `· ${w.workerCode}` : ''}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="text-xs text-ink-2">
                              <span className="font-bold text-ink">{w.summary.presentDays}/{w.summary.totalDays}</span> days ({w.summary.attendanceRate}%)
                            </td>
                            <td className="text-ink-2 tabular">{eff.checkIn || '—'}</td>
                            <td>
                              <div className="flex items-center gap-2">
                                <div
                                  className="inline-flex rounded-lg bg-surface-2 p-0.5"
                                  role="group"
                                  aria-label={`Attendance for ${w.name}`}
                                >
                                  {STATUS_BUTTONS.map(([value, short, label]) => (
                                    <button
                                      key={value}
                                      type="button"
                                      title={label}
                                      aria-label={label}
                                      aria-pressed={eff.status === value}
                                      onClick={() => setWorkerDraft(w.workerId, value)}
                                      className={cn(
                                        'grid h-7 w-8 place-items-center rounded-md text-xs font-bold transition',
                                        eff.status === value
                                          ? {
                                              present: 'bg-emerald-600 text-white',
                                              half: 'bg-amber-500 text-white',
                                              absent: 'bg-rose-600 text-white',
                                            }[value]
                                          : 'text-muted hover:text-ink',
                                      )}
                                    >
                                      {short}
                                    </button>
                                  ))}
                                </div>
                                {existing && (
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={`Correct attendance for ${w.name}`}
                                    onClick={() => openCorrection(existing)}
                                  >
                                    <Pencil size={14} />
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card className="overflow-hidden">
                <div className="p-5 pb-3">
                  <CardHeader
                    title="Job attendance history"
                    subtitle={`${historyRecords.length} recorded entries for this job`}
                  />
                </div>
                {historyRecords.length === 0 ? (
                  <p className="px-5 pb-5 text-sm text-muted">No attendance records saved for this job yet.</p>
                ) : (
                  <div className="max-h-[460px] overflow-x-auto overflow-y-auto">
                    <table className="table-base min-w-[440px]">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Worker</th>
                          <th>Status</th>
                          <th className="w-10" />
                        </tr>
                      </thead>
                      <tbody>
                        {historyRecords.map((rec) => (
                          <tr key={rec.id}>
                            <td>
                              <p className="font-semibold text-ink">{formatDate(rec.date)}</p>
                              {rec.checkIn && <p className="text-xs text-muted">In {rec.checkIn}</p>}
                            </td>
                            <td>
                              <p className="font-medium text-ink">{rec.worker?.name || 'Worker'}</p>
                              {rec.note && <p className="max-w-[160px] truncate text-xs text-muted">{rec.note}</p>}
                            </td>
                            <td>
                              <div className="flex items-center gap-1.5">
                                <StatusBadge status={rec.status} />
                                {rec.modifiedBy && <Badge tone="neutral">Edited</Badge>}
                              </div>
                            </td>
                            <td>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={`Edit ${rec.worker?.name} on ${rec.date}`}
                                onClick={() => openCorrection(rec)}
                              >
                                <Pencil size={14} />
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          )}
        </>
      )}

      <Modal
        open={Boolean(editingRecord)}
        onClose={() => !saving && setEditingRecord(null)}
        title="Correct attendance record"
        description={editingRecord && `${editingRecord.worker?.name || 'Worker'} · ${formatDate(editingRecord.date)}`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={saving} onClick={() => setEditingRecord(null)}>
              Cancel
            </Button>
            <Button loading={saving} onClick={saveCorrection}>
              Update record
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Status">
            <Select value={editForm.status} onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}>
              <option value="present">Present</option>
              <option value="half">Half day</option>
              <option value="absent">Absent</option>
            </Select>
          </Field>
          {editForm.status !== 'absent' && (
            <Field label="Check-in time">
              <Input
                value={editForm.checkIn}
                onChange={(e) => setEditForm((f) => ({ ...f, checkIn: e.target.value }))}
                placeholder="08:05"
              />
            </Field>
          )}
          <Field label="Correction note">
            <Textarea
              rows={2}
              value={editForm.note}
              onChange={(e) => setEditForm((f) => ({ ...f, note: e.target.value }))}
              placeholder="Reason for correction"
            />
          </Field>
        </div>
      </Modal>
    </>
  )
}

export default function LiveAttendance() {
  const { user } = useAuth()
  return user.role === 'employer' ? <LiveEmployerAttendance /> : <LiveWorkerAttendance />
}

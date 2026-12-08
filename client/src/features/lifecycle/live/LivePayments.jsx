// Live (API-backed) payments for workers and employers. Mock mode keeps using ../Payments.jsx.
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  Banknote,
  CircleCheck,
  CirclePlus,
  Clock,
  Download,
  FileText,
  History,
  IndianRupee,
  Pencil,
  Search,
  Smartphone,
  TriangleAlert,
  Users,
  Wallet,
} from 'lucide-react'
import ChartCard, { ChartTooltip } from '@/components/charts/ChartCard'
import { SERIES, barCursor, barProps, gridProps, xAxisProps, yAxisProps } from '@/components/charts/chartTheme'
import Avatar from '@/components/ui/Avatar'
import { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import StatTile from '@/components/ui/StatTile'
import Tabs from '@/components/ui/Tabs'
import { useAuth } from '@/context/AuthContext'
import { useToast } from '@/context/ToastContext'
import { EMPLOYER_TRANSITIONS, PAYMENT_METHODS, paymentsApi, periodLabel, toPayslip } from '@/api/payments'
import { fieldErrors } from '@/lib/api'
import { useDebouncedValue, useResource } from '@/lib/useResource'
import { cn, formatDate, formatINR, formatINRCompact, timeAgo, toggleInSet } from '@/lib/utils'
import { downloadPayslip } from '../payslipPdf'

const STATUS_TABS = ['all', 'pending', 'processing', 'paid', 'disputed', 'failed', 'cancelled']
const ACTION_LABELS = {
  processing: 'Mark processing',
  paid: 'Mark paid',
  failed: 'Mark failed',
  cancelled: 'Cancel record',
}

function statusTabs(summary) {
  return STATUS_TABS.map((s) => ({
    value: s,
    label: s === 'all' ? 'All' : s[0].toUpperCase() + s.slice(1),
    ...(summary && s !== 'all' ? { count: summary.byStatus[s]?.count ?? 0 } : {}),
  })).filter((t) => t.value === 'all' || t.count === undefined || t.count > 0 || ['pending', 'paid'].includes(t.value))
}

function StatusCell({ payment }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusBadge status={payment.status} />
      {payment.overdue && <span className="text-[11px] font-semibold text-rose-600">Overdue</span>}
    </div>
  )
}

function StatusHistory({ history }) {
  return (
    <ol className="space-y-2.5">
      {[...history].reverse().map((h, i) => (
        <li key={`${h.status}-${h.at}-${i}`} className="flex items-start gap-3 text-sm">
          <StatusBadge status={h.status} />
          <div className="min-w-0 flex-1">
            <p className="text-ink-2">
              {h.note || `Marked ${h.status}`} <span className="text-muted">· by {h.byRole}</span>
            </p>
            <p className="text-xs text-muted">
              {formatDate(h.at, {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}
            </p>
          </div>
        </li>
      ))}
    </ol>
  )
}

function PaymentDetails({ payment }) {
  return (
    <dl className="divide-y divide-line">
      {[
        ['Employer', payment.employerName],
        ['Worker', `${payment.workerName}${payment.workerCode ? ` · ${payment.workerCode}` : ''}`],
        ['Work', payment.jobTitle || '—'],
        ['Wage period', `${formatDate(payment.periodStart)} – ${formatDate(payment.periodEnd)}`],
        ['Days worked', payment.days],
        ['Daily rate', formatINR(payment.rate)],
        ['Gross wages', formatINR(payment.gross)],
        ['Deductions / advance', payment.deductions ? `− ${formatINR(payment.deductions)}` : '—'],
        ['Payment method', payment.method],
        ['Reference / UTR', payment.reference || '—'],
        ['Due by', formatDate(payment.dueDate)],
        ['Paid on', payment.paidAt ? formatDate(payment.paidAt) : '—'],
      ].map(([label, value]) => (
        <div key={label} className="flex justify-between gap-4 py-2.5 text-sm">
          <dt className="text-muted">{label}</dt>
          <dd className="text-right font-semibold text-ink">{value}</dd>
        </div>
      ))}
      <div className="flex items-center justify-between py-3">
        <dt className="font-bold text-ink">Net amount</dt>
        <dd className="flex items-center gap-2">
          <span className="text-xl font-extrabold text-ink">{formatINR(payment.net)}</span>
          <StatusBadge status={payment.status} />
        </dd>
      </div>
    </dl>
  )
}

function MonthlyChart({ monthly, title, subtitle, name }) {
  return (
    <ChartCard
      title={title}
      subtitle={subtitle}
      height={280}
      table={{
        columns: [
          { key: 'month', label: 'Month' },
          { key: 'days', label: 'Days', align: 'right' },
          { key: 'amount', label: name, align: 'right', format: formatINR },
        ],
        rows: monthly,
      }}
    >
      <ResponsiveContainer>
        <BarChart data={monthly} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid {...gridProps} />
          <XAxis dataKey="month" {...xAxisProps} />
          <YAxis {...yAxisProps} tickFormatter={formatINRCompact} />
          <Tooltip content={<ChartTooltip valueFormatter={formatINR} />} cursor={barCursor} />
          <Bar dataKey="amount" name={name} fill={SERIES[0]} {...barProps} />
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  )
}

// ---- Worker -------------------------------------------------------------------------------

function LiveWorkerPayments() {
  const { user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [tab, setTab] = useState('all')
  const [slip, setSlip] = useState(null)
  const summary = useResource(() => paymentsApi.summary(), [])
  const list = useResource(() => paymentsApi.list({ status: tab, limit: 100 }), [tab])

  const s = summary.data
  const payments = list.data?.payments ?? []
  const disputed = payments.find((p) => p.status === 'disputed')

  const download = async (p) => {
    await downloadPayslip(toPayslip(p), user.name)
    toast({ title: 'Payslip downloaded', description: p.ref })
  }

  const reportProblem = (p) => {
    const params = new URLSearchParams({
      paymentId: p.id,
      category: p.status === 'paid' ? 'Wage lower than agreed' : 'Payment not received',
    })
    navigate(`/worker/complaints?${params}`)
  }

  return (
    <>
      <PageHeader
        title="Payments"
        description="Every wage you've earned, when it was paid and how. Download payslips for loans or scheme applications."
      />

      <LoadState loading={summary.loading && !s} error={summary.error} onRetry={summary.reload} compact />
      {s && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label="Earned · last 6 months"
            value={formatINR(s.paidInPeriod)}
            icon={IndianRupee}
            tone="success"
            trend={s.monthly.map((m) => m.amount)}
            footer={`from ${s.employers} employer${s.employers === 1 ? '' : 's'}`}
          />
          <StatTile
            label="Pending"
            value={formatINR(s.outstanding.amount)}
            footer={
              s.overdue.count
                ? `${s.overdue.count} overdue`
                : `${s.outstanding.count} payment${s.outstanding.count === 1 ? '' : 's'}`
            }
            icon={Clock}
            tone="saffron"
          />
          <StatTile
            label="Under dispute"
            value={formatINR(s.byStatus.disputed.amount)}
            footer={s.byStatus.disputed.count ? 'facilitator following up' : 'nothing disputed'}
            icon={TriangleAlert}
            tone="rose"
          />
          <StatTile
            label="Average daily wage"
            value={formatINR(s.avgRate)}
            footer={s.onTimeRate === null ? 'last 10 payments' : `${s.onTimeRate}% paid on time`}
            icon={Wallet}
            tone="brand"
          />
        </div>
      )}

      {disputed && (
        <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 sm:flex-row sm:items-center dark:border-rose-500/25 dark:bg-rose-500/10">
          <TriangleAlert className="shrink-0 text-rose-600" />
          <p className="flex-1 text-sm text-rose-900 dark:text-rose-100">
            <b>
              {formatINR(disputed.net)} from {disputed.employerName}
            </b>{' '}
            for {periodLabel(disputed)} is under dispute. A labour facilitator is reviewing your complaint.
          </p>
          <Button
            size="sm"
            variant="danger-soft"
            onClick={() => navigate(`/worker/complaints?focus=${disputed.complaintId}`)}
          >
            Track complaint
          </Button>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        {s && (
          <MonthlyChart monthly={s.monthly} title="Monthly earnings" subtitle="₹ received per month" name="Earned" />
        )}

        <Card className="overflow-hidden">
          <div className="flex flex-col gap-3 p-5 pb-3">
            <CardHeader title="Salary records" subtitle="Tap a row for the payslip and its history" />
            <Tabs value={tab} onChange={setTab} tabs={statusTabs(s)} />
          </div>
          {list.loading || list.error ? (
            <LoadState loading={list.loading} error={list.error} onRetry={list.reload} compact className="m-5" />
          ) : payments.length === 0 ? (
            <EmptyState
              icon={Wallet}
              title="No payments here yet"
              description="Wage records appear once an employer adds them."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base min-w-[640px]">
                <thead>
                  <tr>
                    <th>Period</th>
                    <th>Employer</th>
                    <th className="text-right">Days × rate</th>
                    <th className="text-right">Net</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="cursor-pointer" onClick={() => setSlip(p)}>
                      <td>
                        <p className="font-semibold text-ink">{periodLabel(p)}</p>
                        <p className="text-xs text-muted">{p.ref}</p>
                      </td>
                      <td className="text-ink-2">{p.employerName}</td>
                      <td className="text-right text-ink-2 tabular">
                        {p.days} × {formatINR(p.rate)}
                      </td>
                      <td className="text-right font-bold text-ink tabular">{formatINR(p.net)}</td>
                      <td>
                        <StatusCell payment={p} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <Modal
        open={Boolean(slip)}
        onClose={() => setSlip(null)}
        title="Payslip"
        description={slip && `${slip.ref} · ${periodLabel(slip)}`}
        icon={FileText}
        footer={
          slip && (
            <>
              {!['cancelled', 'disputed'].includes(slip.status) && (
                <Button variant="outline" onClick={() => reportProblem(slip)}>
                  Report a problem
                </Button>
              )}
              <Button icon={Download} onClick={() => download(slip)}>
                Download PDF
              </Button>
            </>
          )
        }
      >
        {slip && (
          <div className="space-y-5">
            <PaymentDetails payment={slip} />
            <div>
              <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-ink">
                <History size={15} /> Status history
              </p>
              <StatusHistory history={slip.statusHistory} />
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}

// ---- Employer -----------------------------------------------------------------------------

const today = () => new Date().toISOString().slice(0, 10)
const daysBack = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

const emptyForm = () => ({
  workerCode: '',
  periodStart: daysBack(6),
  periodEnd: today(),
  days: '6',
  rate: '',
  deductions: '0',
  method: 'UPI',
  jobTitle: '',
  note: '',
})

function formFrom(editing) {
  if (!editing) return emptyForm()
  return {
    workerCode: editing.workerCode,
    periodStart: editing.periodStart.slice(0, 10),
    periodEnd: editing.periodEnd.slice(0, 10),
    days: String(editing.days),
    rate: String(editing.rate),
    deductions: String(editing.deductions),
    method: editing.method,
    jobTitle: editing.jobTitle,
    note: editing.note,
  }
}

/** Remounted (via `key`) each time it opens, so the form always starts fresh. */
function WageRecordModal({ open, onClose, editing, onSaved }) {
  const toast = useToast()
  const [form, setForm] = useState(() => formFrom(editing))
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const gross = Math.round((Number(form.days) || 0) * (Number(form.rate) || 0))
  const net = gross - (Number(form.deductions) || 0)

  const save = async (e) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    const body = {
      periodStart: form.periodStart,
      periodEnd: form.periodEnd,
      days: Number(form.days),
      rate: Number(form.rate),
      deductions: Number(form.deductions) || 0,
      method: form.method,
      jobTitle: form.jobTitle,
      note: form.note,
    }
    try {
      const saved = editing
        ? await paymentsApi.update(editing.id, body)
        : await paymentsApi.create({ ...body, workerCode: form.workerCode.trim() })
      toast({
        title: editing ? `${saved.ref} updated` : `Wage record ${saved.ref} added`,
        description: `${saved.workerName} · ${formatINR(saved.net)}`,
      })
      onSaved(saved)
    } catch (err) {
      setErrors(fieldErrors(err))
      toast({ tone: 'error', title: 'Could not save the wage record', description: err.message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.ref}` : 'Add wage record'}
      description="Wages are due within 7 days of the end of the period."
      icon={editing ? Pencil : CirclePlus}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="wage-record-form" loading={saving} icon={CircleCheck}>
            {editing ? 'Save changes' : `Add ${net > 0 ? formatINR(net) : 'record'}`}
          </Button>
        </>
      }
    >
      <form id="wage-record-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Worker’s Karya Setu ID"
          required
          error={errors.workerCode}
          className="sm:col-span-2"
          hint="Printed on the worker’s ID card, e.g. KS-RJ-2026-004512"
        >
          <Input
            value={form.workerCode}
            onChange={set('workerCode')}
            placeholder="KS-RJ-2026-000000"
            disabled={Boolean(editing)}
            required
          />
        </Field>
        <Field label="Period start" required error={errors.periodStart}>
          <Input type="date" value={form.periodStart} max={today()} onChange={set('periodStart')} required />
        </Field>
        <Field label="Period end" required error={errors.periodEnd}>
          <Input type="date" value={form.periodEnd} onChange={set('periodEnd')} required />
        </Field>
        <Field label="Days worked" required error={errors.days} hint="Half days allowed (e.g. 5.5)">
          <Input type="number" step="0.5" min="0.5" max="31" value={form.days} onChange={set('days')} required />
        </Field>
        <Field label="Daily rate" required error={errors.rate}>
          <Input type="number" min="1" value={form.rate} onChange={set('rate')} suffix="₹/day" required />
        </Field>
        <Field label="Deductions / advance" error={errors.deductions}>
          <Input type="number" min="0" value={form.deductions} onChange={set('deductions')} suffix="₹" />
        </Field>
        <Field label="Payment method" error={errors.method}>
          <Select value={form.method} onChange={set('method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </Select>
        </Field>
        <Field label="Work / site" className="sm:col-span-2" error={errors.jobTitle}>
          <Input
            value={form.jobTitle}
            onChange={set('jobTitle')}
            placeholder="e.g. Mason, Sanganer site"
            maxLength={140}
          />
        </Field>
        <Field label="Note" className="sm:col-span-2" error={errors.note}>
          <Textarea rows={2} value={form.note} onChange={set('note')} maxLength={300} />
        </Field>
        <div className="flex items-center justify-between rounded-xl bg-surface-2 px-4 py-3 text-sm sm:col-span-2">
          <span className="text-muted">
            Gross {formatINR(gross)} − deductions {formatINR(Number(form.deductions) || 0)}
          </span>
          <span className={cn('font-extrabold', net < 0 ? 'text-rose-600' : 'text-ink')}>Net {formatINR(net)}</span>
        </div>
      </form>
    </Modal>
  )
}

function LiveEmployerPayments() {
  const toast = useToast()
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [viewing, setViewing] = useState(null)
  const [formOpen, setFormOpen] = useState(false)
  const [formKey, setFormKey] = useState(0)
  const [editing, setEditing] = useState(null)
  const [payout, setPayout] = useState(null) // array of payments being marked paid
  const [payoutForm, setPayoutForm] = useState({ method: 'UPI', reference: '', note: '' })
  const [busy, setBusy] = useState(false)

  const summary = useResource(() => paymentsApi.summary(), [])
  const search = useDebouncedValue(query)
  const list = useResource(() => paymentsApi.list({ status: tab, q: search, limit: 200 }), [tab, search])
  const payments = useMemo(() => list.data?.payments ?? [], [list.data])
  const s = summary.data

  const payable = (p) => EMPLOYER_TRANSITIONS[p.status]?.includes('paid')
  const selectedRows = payments.filter((p) => selected.has(p.id) && payable(p))
  const selectedTotal = selectedRows.reduce((sum, p) => sum + p.net, 0)
  const payableRows = payments.filter(payable)
  const allSelected = payableRows.length > 0 && payableRows.every((p) => selected.has(p.id))

  const openForm = (record = null) => {
    setEditing(record)
    setFormKey((k) => k + 1)
    setFormOpen(true)
  }

  const refresh = () => {
    summary.reload()
    list.reload()
  }

  const replaceRows = (updated) => {
    const byId = new Map(updated.map((p) => [p.id, p]))
    list.setData((d) => d && { ...d, payments: d.payments.map((p) => byId.get(p.id) ?? p) })
    setViewing((v) => (v && byId.get(v.id)) || v)
    summary.reload()
  }

  const openPayout = (rows) => {
    setPayoutForm({ method: rows[0]?.method ?? 'UPI', reference: '', note: '' })
    setPayout(rows)
  }

  const confirmPayout = async () => {
    setBusy(true)
    try {
      const res = await paymentsApi.bulkStatus({
        ids: payout.map((p) => p.id),
        status: 'paid',
        method: payoutForm.method,
        ...(payoutForm.reference.trim() ? { reference: payoutForm.reference.trim() } : {}),
        ...(payoutForm.note.trim() ? { note: payoutForm.note.trim() } : {}),
      })
      replaceRows(res.updated)
      setSelected(new Set())
      setPayout(null)
      toast({
        title: `${formatINR(res.total)} recorded as paid`,
        description: res.skipped.length
          ? `${res.updated.length} updated, ${res.skipped.length} skipped`
          : `${res.updated.length} worker${res.updated.length === 1 ? '' : 's'} can now see it in their payment history.`,
      })
    } catch (err) {
      toast({ tone: 'error', title: 'Payment not recorded', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const changeStatus = async (p, status) => {
    if (status === 'paid') return openPayout([p])
    setBusy(true)
    try {
      const updated = await paymentsApi.setStatus(p.id, { status })
      replaceRows([updated])
      toast({ title: `${updated.ref} marked ${status}` })
    } catch (err) {
      toast({ tone: 'error', title: 'Status not changed', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const toggleAll = () =>
    setSelected((cur) => {
      const next = new Set(cur)
      payableRows.forEach((p) => (allSelected ? next.delete(p.id) : next.add(p.id)))
      return next
    })

  return (
    <>
      <PageHeader
        title="Payroll"
        description="Record wages for each worker and period, then mark them paid with the UPI or bank reference. Workers see every record and its status."
        actions={
          <>
            <Button variant="outline" icon={CirclePlus} onClick={() => openForm()}>
              Add wage record
            </Button>
            <Button icon={Smartphone} disabled={!selectedRows.length} onClick={() => openPayout(selectedRows)}>
              Pay {selectedRows.length ? formatINR(selectedTotal) : 'selected'}
            </Button>
          </>
        }
      />

      <LoadState loading={summary.loading && !s} error={summary.error} onRetry={summary.reload} compact />
      {s && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label="Outstanding"
            value={formatINR(s.outstanding.amount)}
            footer={`${s.outstanding.count} record${s.outstanding.count === 1 ? '' : 's'} to pay`}
            icon={Wallet}
            tone="brand"
          />
          <StatTile
            label="Paid · last 6 months"
            value={formatINR(s.paidInPeriod)}
            footer={`${s.workers} worker${s.workers === 1 ? '' : 's'}`}
            icon={CircleCheck}
            tone="success"
            trend={s.monthly.map((m) => m.amount)}
          />
          <StatTile
            label="Overdue"
            value={formatINR(s.overdue.amount)}
            footer={s.overdue.count ? `${s.overdue.count} past the 7-day deadline` : 'none past due'}
            icon={Clock}
            tone={s.overdue.count ? 'rose' : 'saffron'}
          />
          <StatTile
            label="On-time payment rate"
            value={s.onTimeRate === null ? '—' : `${s.onTimeRate}%`}
            footer="paid within 7 days of period end"
            icon={Banknote}
            tone="violet"
          />
        </div>
      )}

      <div className="grid gap-6 2xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-3 p-5 pb-3">
            <CardHeader title="Wage records" subtitle="Select unpaid rows and pay in one go" icon={Users} />
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
              <Tabs
                value={tab}
                onChange={(v) => {
                  setTab(v)
                  setSelected(new Set())
                }}
                tabs={statusTabs(s)}
              />
              <div className="lg:w-64">
                <Input
                  icon={Search}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Worker, ID or reference"
                  aria-label="Search wage records"
                />
              </div>
            </div>
          </div>
          {list.loading && !list.data ? (
            <LoadState loading compact />
          ) : list.error ? (
            <LoadState error={list.error} onRetry={list.reload} className="m-5" />
          ) : payments.length === 0 ? (
            <EmptyState
              icon={Wallet}
              title="No wage records"
              description="Add a record for each worker and wage period."
              action={
                <Button icon={CirclePlus} onClick={() => openForm()}>
                  Add wage record
                </Button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base min-w-[760px]">
                <thead>
                  <tr>
                    <th className="w-10">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        disabled={!payableRows.length}
                        onChange={toggleAll}
                        className="size-4 accent-brand-600 disabled:opacity-30"
                        aria-label="Select all unpaid rows"
                      />
                    </th>
                    <th>Worker</th>
                    <th>Period</th>
                    <th className="text-right">Days</th>
                    <th className="text-right">Gross</th>
                    <th className="text-right">Advance</th>
                    <th className="text-right">Net</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr
                      key={p.id}
                      className={cn('cursor-pointer', selected.has(p.id) && 'bg-brand-50/50 dark:bg-brand-500/5')}
                      onClick={() => setViewing(p)}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          disabled={!payable(p)}
                          checked={payable(p) && selected.has(p.id)}
                          onChange={() => setSelected((cur) => toggleInSet(cur, p.id))}
                          className="size-4 accent-brand-600 disabled:opacity-30"
                          aria-label={`Select ${p.workerName} ${p.ref}`}
                        />
                      </td>
                      <td>
                        <div className="flex items-center gap-3">
                          <Avatar name={p.workerName} size={32} />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-ink">{p.workerName}</p>
                            <p className="truncate text-xs text-muted">
                              {formatINR(p.rate)}/day · {p.ref}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="text-ink-2">{periodLabel(p)}</td>
                      <td className="text-right text-ink-2 tabular">{p.days}</td>
                      <td className="text-right text-ink-2 tabular">{formatINR(p.gross)}</td>
                      <td className="text-right text-ink-2 tabular">
                        {p.deductions ? `− ${formatINR(p.deductions)}` : '—'}
                      </td>
                      <td className="text-right font-bold text-ink tabular">{formatINR(p.net)}</td>
                      <td>
                        <StatusCell payment={p} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {s && (
          <MonthlyChart monthly={s.monthly} title="Monthly wage spend" subtitle="Total wages paid" name="Wages paid" />
        )}
      </div>

      <WageRecordModal
        key={formKey}
        open={formOpen}
        editing={editing}
        onClose={() => setFormOpen(false)}
        onSaved={(saved) => {
          setFormOpen(false)
          if (editing) replaceRows([saved])
          else refresh()
          setEditing(null)
        }}
      />

      <Modal
        open={Boolean(viewing)}
        onClose={() => setViewing(null)}
        side="right"
        title={viewing && `${viewing.workerName} · ${formatINR(viewing.net)}`}
        description={viewing && `${viewing.ref} · ${periodLabel(viewing)} · added ${timeAgo(viewing.createdAt)}`}
        icon={FileText}
        footer={
          viewing && (
            <>
              {viewing.status === 'pending' && (
                <Button variant="ghost" icon={Pencil} onClick={() => openForm(viewing)}>
                  Edit
                </Button>
              )}
              {(EMPLOYER_TRANSITIONS[viewing.status] ?? []).map((next) => (
                <Button
                  key={next}
                  variant={
                    next === 'paid' ? 'success' : next === 'cancelled' || next === 'failed' ? 'danger-soft' : 'outline'
                  }
                  disabled={busy}
                  onClick={() => changeStatus(viewing, next)}
                >
                  {ACTION_LABELS[next]}
                </Button>
              ))}
            </>
          )
        }
      >
        {viewing && (
          <div className="space-y-5">
            {viewing.status === 'disputed' && (
              <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-500/10 dark:text-rose-100">
                The worker filed a complaint about this payment. Pay it and add the reference, or respond on the
                Complaints page; a facilitator will close the case.
              </p>
            )}
            <PaymentDetails payment={viewing} />
            <div>
              <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-ink">
                <History size={15} /> Status history
              </p>
              <StatusHistory history={viewing.statusHistory} />
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(payout)}
        onClose={() => setPayout(null)}
        title="Record payment"
        description="Marks these wages as paid. Make the transfer from your bank or UPI app, then add its reference here."
        icon={Smartphone}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPayout(null)}>
              Cancel
            </Button>
            <Button icon={CircleCheck} loading={busy} onClick={confirmPayout}>
              Mark {formatINR((payout ?? []).reduce((sum, p) => sum + p.net, 0))} paid
            </Button>
          </>
        }
      >
        <ul className="space-y-2">
          {(payout ?? []).map((p) => (
            <li key={p.id} className="flex justify-between text-sm">
              <span className="text-ink-2">
                {p.workerName} <span className="text-muted">· {p.ref}</span>
              </span>
              <span className="font-semibold text-ink tabular">{formatINR(p.net)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field label="Paid via">
            <Select
              value={payoutForm.method}
              onChange={(e) => setPayoutForm((f) => ({ ...f, method: e.target.value }))}
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </Select>
          </Field>
          <Field label={payoutForm.method === 'Cash' ? 'Receipt no. (optional)' : 'UPI / UTR reference'}>
            <Input
              value={payoutForm.reference}
              maxLength={64}
              onChange={(e) => setPayoutForm((f) => ({ ...f, reference: e.target.value }))}
              placeholder={payoutForm.method === 'Cash' ? '' : 'e.g. 4012 8890 1123'}
            />
          </Field>
        </div>
      </Modal>
    </>
  )
}

export default function LivePayments() {
  const { user } = useAuth()
  return user.role === 'employer' ? <LiveEmployerPayments /> : <LiveWorkerPayments />
}

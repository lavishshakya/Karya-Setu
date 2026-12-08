// Admin · platform-wide payment records and status oversight.
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  Banknote,
  CircleCheck,
  Clock,
  FileText,
  History,
  IndianRupee,
  Search,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react'
import { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import StatTile from '@/components/ui/StatTile'
import Tabs from '@/components/ui/Tabs'
import { useToast } from '@/context/ToastContext'
import { adminApi } from '@/api/admin'
import { paymentsApi, periodLabel } from '@/api/payments'
import { workerPayments } from '@/data/lifecycle'
import { isMockMode } from '@/lib/api'
import { useDebouncedValue, useResource } from '@/lib/useResource'
import { cn, formatDate, formatINR, sleep } from '@/lib/utils'

const STATUSES = ['pending', 'processing', 'paid', 'failed', 'disputed', 'cancelled']

// Mock mode: reuse the demo worker's salary records so the page is explorable without an API.
function mockData() {
  const payments = workerPayments.map((p) => ({
    id: p.id,
    ref: p.id,
    workerName: 'Ramesh Kumar',
    workerCode: 'KS-RJ-2026-004512',
    employerName: p.employer,
    periodLabel: p.period,
    days: p.days,
    rate: p.rate,
    gross: p.gross,
    deductions: p.deductions,
    net: p.net,
    method: p.method,
    status: p.status,
    paidAt: p.paidOn,
    overdue: p.status === 'pending',
    statusHistory: [],
  }))
  const sum = (s) => payments.filter((p) => p.status === s).reduce((t, p) => t + p.net, 0)
  return {
    payments,
    summary: {
      paidInPeriod: sum('paid'),
      outstanding: {
        amount: sum('pending') + sum('processing'),
        count: payments.filter((p) => ['pending', 'processing'].includes(p.status)).length,
      },
      overdue: { amount: sum('pending'), count: payments.filter((p) => p.status === 'pending').length },
      byStatus: Object.fromEntries(
        STATUSES.map((s) => [s, { amount: sum(s), count: payments.filter((p) => p.status === s).length }]),
      ),
      onTimeRate: 97,
      workers: 1,
      employers: 2,
    },
    overdueEmployers: [{ id: 'e-2002', name: 'Shree Balaji Builders', count: 1, amount: 4920 }],
  }
}

export default function AdminPayments() {
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const overdueOnly = params.get('overdue') === 'true'
  const [status, setStatus] = useState('all')
  const [query, setQuery] = useState('')
  const [viewing, setViewing] = useState(null)
  const [override, setOverride] = useState({ status: 'paid', note: '' })
  const [busy, setBusy] = useState(false)
  const search = useDebouncedValue(query)
  const [mock, setMock] = useState(() => (isMockMode ? mockData() : null))

  const summary = useResource(() => (isMockMode ? Promise.resolve(null) : paymentsApi.summary()), [])
  const overdueEmployers = useResource(() => (isMockMode ? Promise.resolve(null) : adminApi.overdueEmployers()), [])
  const list = useResource(
    () =>
      isMockMode
        ? Promise.resolve(null)
        : paymentsApi.list({ ...(overdueOnly ? { overdue: 'true' } : { status }), q: search, limit: 200 }),
    [status, search, overdueOnly],
  )

  const s = isMockMode ? mock.summary : summary.data
  const employers = isMockMode ? mock.overdueEmployers : overdueEmployers.data
  const payments = useMemo(() => {
    if (!isMockMode) return list.data?.payments ?? []
    return mock.payments
      .filter((p) => (overdueOnly ? p.overdue : status === 'all' || p.status === status))
      .filter((p) => `${p.ref} ${p.workerName} ${p.employerName}`.toLowerCase().includes(search.toLowerCase()))
  }, [list.data, mock, status, search, overdueOnly])

  const label = (p) => p.periodLabel ?? periodLabel(p)

  const applyOverride = async () => {
    setBusy(true)
    try {
      let updated
      if (isMockMode) {
        await sleep(300)
        updated = { ...viewing, status: override.status, overdue: false }
        setMock((m) => ({ ...m, payments: m.payments.map((p) => (p.id === updated.id ? updated : p)) }))
      } else {
        updated = await paymentsApi.setStatus(viewing.id, { status: override.status, note: override.note.trim() })
        list.setData((d) => d && { ...d, payments: d.payments.map((p) => (p.id === updated.id ? updated : p)) })
        summary.reload()
        overdueEmployers.reload()
      }
      setViewing(updated)
      setOverride({ status: 'paid', note: '' })
      toast({ title: `${updated.ref} set to ${updated.status}`, description: 'Recorded in the audit log.' })
    } catch (err) {
      toast({ tone: 'error', title: 'Status not changed', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Payments"
        title="Payment records"
        description="Every wage record on the platform. Watch for overdue wages and correct statuses when a dispute or bank failure needs it."
      />

      <LoadState
        loading={!isMockMode && summary.loading && !s}
        error={summary.error}
        onRetry={summary.reload}
        compact
      />
      {s && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label="Paid · last 6 months"
            value={formatINR(s.paidInPeriod)}
            footer={`${s.workers} workers · ${s.employers} employers`}
            icon={IndianRupee}
            tone="success"
          />
          <StatTile
            label="Outstanding"
            value={formatINR(s.outstanding.amount)}
            footer={`${s.outstanding.count} records`}
            icon={Clock}
            tone="saffron"
          />
          <StatTile
            label="Overdue"
            value={formatINR(s.overdue.amount)}
            footer={`${s.overdue.count} past the 7-day deadline`}
            icon={TriangleAlert}
            tone="rose"
          />
          <StatTile
            label="On-time payment rate"
            value={s.onTimeRate === null ? '—' : `${s.onTimeRate}%`}
            footer={`${s.byStatus.disputed.count} under dispute`}
            icon={Banknote}
            tone="violet"
          />
        </div>
      )}

      <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-3 p-5 pb-3 lg:flex-row lg:items-center lg:justify-between">
            <Tabs
              value={overdueOnly ? 'overdue' : status}
              onChange={(v) => {
                if (v === 'overdue') setParams({ overdue: 'true' }, { replace: true })
                else {
                  setParams({}, { replace: true })
                  setStatus(v)
                }
              }}
              tabs={[
                { value: 'all', label: 'All' },
                { value: 'overdue', label: 'Overdue', count: s?.overdue.count },
                ...STATUSES.map((v) => ({
                  value: v,
                  label: v[0].toUpperCase() + v.slice(1),
                  count: s?.byStatus[v]?.count,
                })),
              ]}
            />
            <div className="lg:w-64">
              <Input
                icon={Search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ref, worker or employer"
                aria-label="Search payments"
              />
            </div>
          </div>
          {list.error ? (
            <LoadState error={list.error} onRetry={list.reload} className="m-5" />
          ) : !isMockMode && list.loading && !list.data ? (
            <LoadState loading compact />
          ) : payments.length === 0 ? (
            <EmptyState icon={FileText} title="No payment records match" />
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base min-w-[820px]">
                <thead>
                  <tr>
                    <th>Record</th>
                    <th>Worker</th>
                    <th>Employer</th>
                    <th className="text-right">Days × rate</th>
                    <th className="text-right">Net</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="cursor-pointer" onClick={() => setViewing(p)}>
                      <td>
                        <p className="font-semibold text-ink">{p.ref}</p>
                        <p className="text-xs text-muted">{label(p)}</p>
                      </td>
                      <td>
                        <p className="text-ink">{p.workerName}</p>
                        <p className="text-xs text-muted">{p.workerCode}</p>
                      </td>
                      <td className="text-ink-2">{p.employerName}</td>
                      <td className="text-right text-ink-2 tabular">
                        {p.days} × {formatINR(p.rate)}
                      </td>
                      <td className="text-right font-bold text-ink tabular">{formatINR(p.net)}</td>
                      <td>
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge status={p.status} />
                          {p.overdue && <span className="text-[11px] font-semibold text-rose-600">Overdue</span>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="h-fit p-5">
          <CardHeader title="Employers with overdue wages" subtitle="Largest amounts first" icon={ShieldAlert} />
          {!employers ? (
            <LoadState
              loading={overdueEmployers.loading}
              error={overdueEmployers.error}
              onRetry={overdueEmployers.reload}
              compact
            />
          ) : employers.length === 0 ? (
            <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
              <CircleCheck size={16} /> No overdue wages.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {employers.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-ink">{e.name}</span>
                    <span className="text-xs text-muted">
                      {e.count} record{e.count === 1 ? '' : 's'}
                    </span>
                  </span>
                  <span className="font-bold text-rose-600 tabular">{formatINR(e.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Modal
        open={Boolean(viewing)}
        onClose={() => setViewing(null)}
        side="right"
        title={viewing && `${viewing.ref} · ${formatINR(viewing.net)}`}
        description={viewing && `${viewing.workerName} ← ${viewing.employerName} · ${label(viewing)}`}
        icon={FileText}
        footer={
          viewing && (
            <Button
              icon={CircleCheck}
              loading={busy}
              disabled={override.status === viewing.status || (!isMockMode && override.note.trim().length < 5)}
              onClick={applyOverride}
            >
              Set to {override.status}
            </Button>
          )
        }
      >
        {viewing && (
          <div className="space-y-5">
            <dl className="divide-y divide-line">
              {[
                ['Gross', formatINR(viewing.gross)],
                ['Deductions', viewing.deductions ? `− ${formatINR(viewing.deductions)}` : '—'],
                ['Method', viewing.method],
                ['Reference', viewing.reference || '—'],
                ['Paid on', viewing.paidAt ? formatDate(viewing.paidAt) : '—'],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between py-2 text-sm">
                  <dt className="text-muted">{k}</dt>
                  <dd className="font-semibold text-ink">{v}</dd>
                </div>
              ))}
              <div className="flex items-center justify-between py-2.5">
                <dt className="font-bold text-ink">Status</dt>
                <dd>
                  <StatusBadge status={viewing.status} size="md" />
                </dd>
              </div>
            </dl>

            {viewing.statusHistory.length > 0 && (
              <div>
                <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-ink">
                  <History size={15} /> Status history
                </p>
                <ol className="space-y-2">
                  {[...viewing.statusHistory].reverse().map((h, i) => (
                    <li key={`${h.at}-${i}`} className="flex items-start gap-2 text-sm">
                      <StatusBadge status={h.status} />
                      <span className="text-ink-2">
                        {h.note || `Marked ${h.status}`}{' '}
                        <span className="text-muted">
                          · {h.byRole} · {formatDate(h.at)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div className={cn('space-y-3 rounded-2xl border border-line p-4')}>
              <p className="text-sm font-bold text-ink">Admin override</p>
              <Field label="New status">
                <Select
                  value={override.status}
                  onChange={(e) => setOverride((o) => ({ ...o, status: e.target.value }))}
                >
                  {STATUSES.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Reason" required hint="Shown in the payment history and audit log (5+ characters).">
                <Textarea
                  rows={2}
                  value={override.note}
                  maxLength={300}
                  onChange={(e) => setOverride((o) => ({ ...o, note: e.target.value }))}
                />
              </Field>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}

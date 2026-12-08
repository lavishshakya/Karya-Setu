// Live user management: search, filter, verify, suspend and review documents.
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { AnimatePresence, motion } from 'motion/react'
import {
  Ban,
  BadgeCheck,
  Building2,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  Download,
  Eye,
  HardHat,
  Landmark,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react'
import Avatar from '@/components/ui/Avatar'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import { Meter } from '@/components/ui/Progress'
import Tabs from '@/components/ui/Tabs'
import { useToast } from '@/context/ToastContext'
import { adminApi } from '@/api/admin'
import { districts } from '@/data/admin'
import { downloadCsv } from '@/lib/csv'
import { useDebouncedValue, useResource } from '@/lib/useResource'
import { cn, formatDate, formatINR, timeAgo, toggleInSet } from '@/lib/utils'

const PAGE_SIZE = 10
const riskTone = (risk) => (risk >= 70 ? 'danger' : risk >= 30 ? 'warning' : 'success')
const ROLE_BADGES = {
  worker: ['brand', HardHat, 'Worker'],
  employer: ['saffron', Building2, 'Employer'],
  panchayat: ['ai', Landmark, 'Panchayat'],
  admin: ['info', ShieldCheck, 'Admin'],
}
const TAB_FILTERS = {
  all: {},
  worker: { role: 'worker' },
  employer: { role: 'employer' },
  panchayat: { role: 'panchayat' },
  pendingDocs: { filter: 'pendingDocs' },
  flagged: { filter: 'flagged' },
}
const DOC_TONES = { pending: 'warning', approved: 'success', rejected: 'danger' }

function RoleBadge({ role }) {
  const [tone, icon, label] = ROLE_BADGES[role] ?? ROLE_BADGES.worker
  return (
    <Badge tone={tone} icon={icon}>
      {label}
    </Badge>
  )
}

const canModerate = (u) => u && u.role !== 'admin'

function UserDrawer({ userId, version, onClose, onChanged, onSuspend }) {
  const toast = useToast()
  const detail = useResource(() => (userId ? adminApi.user(userId) : Promise.resolve(null)), [userId, version])
  const [rejecting, setRejecting] = useState(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const d = detail.data
  const u = d?.user

  const run = async (fn, success) => {
    setBusy(true)
    try {
      await fn()
      toast({ title: success })
      await detail.reload()
      onChanged()
    } catch (err) {
      toast({ tone: 'error', title: 'Action failed', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const review = (doc, status, why) =>
    run(async () => {
      await adminApi.reviewDocument(doc.id, { status, ...(why ? { reason: why } : {}) })
      setRejecting(null)
      setReason('')
    }, `${doc.label} ${status}`)

  const viewDoc = async (doc) => {
    try {
      await adminApi.openDocument(doc.id)
    } catch (err) {
      toast({ tone: 'error', title: 'Could not open the document', description: err.message })
    }
  }

  return (
    <Modal
      open={Boolean(userId)}
      onClose={onClose}
      side="right"
      title={u?.name ?? 'Loading…'}
      description={u && `${u.role} · ${u.district || 'No district'} · joined ${formatDate(u.joined)}`}
      footer={
        canModerate(u) && (
          <>
            {u.status === 'suspended' ? (
              <Button
                variant="outline"
                icon={RotateCcw}
                loading={busy}
                onClick={() => run(() => adminApi.setStatus(u.id, { status: 'active' }), `${u.name} reinstated`)}
              >
                Reinstate
              </Button>
            ) : (
              <Button variant="danger-soft" icon={Ban} disabled={busy} onClick={() => onSuspend([u])}>
                Suspend
              </Button>
            )}
            {['worker', 'employer'].includes(u.role) &&
              (u.verified ? (
                <Button
                  variant="outline"
                  icon={CircleX}
                  loading={busy}
                  onClick={() => run(() => adminApi.setVerified(u.id, false), 'Verified badge removed')}
                >
                  Remove badge
                </Button>
              ) : (
                <Button
                  variant="success"
                  icon={CircleCheck}
                  loading={busy}
                  disabled={u.status === 'suspended'}
                  onClick={() => run(() => adminApi.setVerified(u.id, true), `${u.name} verified`)}
                >
                  Mark verified
                </Button>
              ))}
          </>
        )
      }
    >
      {!d ? (
        <LoadState loading={detail.loading} error={detail.error} onRetry={detail.reload} compact />
      ) : (
        <div className="space-y-5">
          <div className="flex items-center gap-4">
            <Avatar name={u.name} size={64} verified={u.verified} />
            <div className="min-w-0">
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge status={u.status} size="md" />
                {u.verified && (
                  <Badge tone="success" icon={BadgeCheck} size="md">
                    Verified
                  </Badge>
                )}
              </div>
              <p className="mt-1.5 text-sm text-ink-2">{u.detail}</p>
              <p className="text-xs text-muted">
                {u.phone}
                {u.email ? ` · ${u.email}` : ''}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-line p-4">
            <p className="flex items-center gap-2 text-sm font-bold text-ink">
              <ShieldAlert
                size={16}
                className={u.risk >= 70 ? 'text-rose-600' : u.risk >= 30 ? 'text-amber-600' : 'text-emerald-600'}
              />
              Risk score {u.risk}/100
            </p>
            <Meter value={u.risk} tone={riskTone(u.risk)} className="mt-3" label="Risk" />
            {u.riskReasons.length ? (
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink-2">
                {u.riskReasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-muted">
                No risk signals: verified phone and identity, no open complaints.
              </p>
            )}
          </div>

          {['worker', 'employer'].includes(u.role) && (
            <div>
              <p className="mb-2 text-sm font-bold text-ink">Verification documents</p>
              {d.documents.length === 0 ? (
                <p className="rounded-xl bg-surface-2 p-3 text-sm text-muted">No documents uploaded yet.</p>
              ) : (
                <ul className="space-y-2">
                  {d.documents.map((doc) => (
                    <li key={doc.id} className="rounded-xl border border-line p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 text-sm font-semibold text-ink">{doc.label}</p>
                        <Badge tone={DOC_TONES[doc.status]}>{doc.status}</Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {doc.originalName} · uploaded {timeAgo(doc.createdAt)}
                        {doc.reviewReason ? ` · “${doc.reviewReason}”` : ''}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <Button size="xs" variant="ghost" icon={Eye} onClick={() => viewDoc(doc)}>
                          View
                        </Button>
                        {doc.status === 'pending' && (
                          <>
                            <Button
                              size="xs"
                              variant="danger-soft"
                              icon={CircleX}
                              disabled={busy}
                              onClick={() => setRejecting(doc)}
                            >
                              Reject
                            </Button>
                            <Button
                              size="xs"
                              variant="success"
                              icon={CircleCheck}
                              disabled={busy}
                              onClick={() => review(doc, 'approved')}
                            >
                              Approve
                            </Button>
                          </>
                        )}
                      </div>
                      {rejecting?.id === doc.id && (
                        <div className="mt-3 space-y-2">
                          <Textarea
                            rows={2}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Why is it rejected? The user will see this."
                            aria-label="Rejection reason"
                          />
                          <div className="flex justify-end gap-1.5">
                            <Button size="xs" variant="ghost" onClick={() => setRejecting(null)}>
                              Cancel
                            </Button>
                            <Button
                              size="xs"
                              variant="danger"
                              disabled={reason.trim().length < 5 || busy}
                              onClick={() => review(doc, 'rejected', reason.trim())}
                            >
                              Reject document
                            </Button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {d.payments && (
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Wages paid (6 mo)', formatINR(d.payments.paidInPeriod)],
                ['Outstanding', formatINR(d.payments.outstanding.amount)],
                ['Overdue', `${d.payments.overdue.count} · ${formatINR(d.payments.overdue.amount)}`],
                ['On time', d.payments.onTimeRate === null ? '—' : `${d.payments.onTimeRate}%`],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl bg-surface-2 p-3">
                  <p className="text-xs font-semibold text-muted">{label}</p>
                  <p className="mt-0.5 text-sm font-bold text-ink">{value}</p>
                </div>
              ))}
            </div>
          )}

          {[
            ['Complaints filed', d.complaints.filed],
            ['Complaints against', d.complaints.against],
          ].map(([label, items]) => (
            <div key={label}>
              <p className="mb-2 text-sm font-bold text-ink">
                {label} ({items.length})
              </p>
              {items.length === 0 ? (
                <p className="text-sm text-muted">None.</p>
              ) : (
                <ul className="space-y-1.5">
                  {items.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
                      <span className="font-mono text-xs text-muted">{c.ref}</span>
                      <span className="min-w-0 flex-1 truncate text-ink-2">{c.title}</span>
                      <StatusBadge status={c.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

export default function LiveUsers() {
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const tab = TAB_FILTERS[params.get('tab')] ? params.get('tab') : 'all'
  const [district, setDistrict] = useState('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(() => new Set())
  const [viewing, setViewing] = useState(null)
  const [suspending, setSuspending] = useState(null) // { users, bulk }
  const [reason, setReason] = useState('')
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const search = useDebouncedValue(query)

  const list = useResource(
    () => adminApi.users({ ...TAB_FILTERS[tab], q: search, district, page, limit: PAGE_SIZE }),
    [tab, search, district, page],
  )
  const users = list.data?.users ?? []
  const counts = list.data?.counts
  const rows = [...users].sort((a, b) => b.risk - a.risk)
  const selectable = rows.filter(canModerate)
  const allOnPage = selectable.length > 0 && selectable.every((u) => selected.has(u.id))
  const selectedUsers = rows.filter((u) => selected.has(u.id))

  const setParam = (key, value) => {
    const next = new URLSearchParams(params)
    if (value && value !== 'all') next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
    setPage(1)
  }

  const bulk = async (action, why = '') => {
    setBusy(true)
    try {
      const res = await adminApi.bulk({ ids: [...selected], action, ...(why ? { reason: why } : {}) })
      setSelected(new Set())
      setSuspending(null)
      setReason('')
      toast({
        tone: res.updated.length ? 'success' : 'info',
        title: `${res.updated.length} user${res.updated.length === 1 ? '' : 's'} updated`,
        description: res.skipped.length
          ? res.skipped.map((s) => `${s.name ?? s.id}: ${s.reason}`).join(' ')
          : undefined,
      })
      list.reload()
    } catch (err) {
      toast({ tone: 'error', title: 'Bulk action failed', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const single = async (fn, success) => {
    setBusy(true)
    try {
      await fn()
      toast({ title: success })
      list.reload()
      setVersion((v) => v + 1)
    } catch (err) {
      toast({ tone: 'error', title: 'Action failed', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const confirmSuspend = () => {
    if (!suspending.bulk) {
      const [u] = suspending.users
      return single(async () => {
        await adminApi.setStatus(u.id, { status: 'suspended', reason: reason.trim() })
        setSuspending(null)
        setReason('')
      }, `${u.name} suspended`)
    }
    return bulk('suspend', reason.trim())
  }

  const exportCsv = async () => {
    try {
      const res = await adminApi.users({ ...TAB_FILTERS[tab], q: search, district, page: 1, limit: 100 })
      downloadCsv(
        'karya-setu-users.csv',
        [
          'id',
          'name',
          'role',
          'district',
          'status',
          'verified',
          'risk',
          'open complaints',
          'pending documents',
          'joined',
        ],
        res.users.map((u) => [
          u.id,
          u.name,
          u.role,
          u.district,
          u.status,
          u.verified,
          u.risk,
          u.openComplaints,
          u.pendingDocs,
          u.joined.slice(0, 10),
        ]),
      )
    } catch (err) {
      toast({ tone: 'error', title: 'Export failed', description: err.message })
    }
  }

  const toggleAll = () =>
    setSelected((s) => {
      const next = new Set(s)
      selectable.forEach((u) => (allOnPage ? next.delete(u.id) : next.add(u.id)))
      return next
    })

  return (
    <>
      <PageHeader
        title="Users"
        description="Everyone on the platform. Review documents and risk, verify accounts, and suspend those who break the rules."
        actions={
          <Button variant="outline" icon={Download} onClick={exportCsv}>
            Export CSV
          </Button>
        }
      />

      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <Tabs
          value={tab}
          onChange={(v) => {
            setParam('tab', v)
            setSelected(new Set())
          }}
          tabs={[
            { value: 'all', label: 'All', count: counts?.all },
            { value: 'worker', label: 'Workers', count: counts?.worker },
            { value: 'employer', label: 'Employers', count: counts?.employer },
            { value: 'panchayat', label: 'Panchayats', count: counts?.panchayat },
            { value: 'pendingDocs', label: 'Documents to review', count: counts?.pendingDocs },
            { value: 'flagged', label: 'Flagged', count: counts?.flagged },
          ]}
        />
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="sm:w-72">
            <Input
              icon={Search}
              value={query}
              onChange={(e) => setParam('q', e.target.value)}
              placeholder="Name, phone, Worker ID or company"
              aria-label="Search users"
            />
          </div>
          <div className="sm:w-44">
            <Select
              value={district}
              onChange={(e) => {
                setDistrict(e.target.value)
                setPage(1)
              }}
              aria-label="District"
            >
              <option value="all">All districts</option>
              {districts.map((d) => (
                <option key={d.district}>{d.district}</option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      <AnimatePresence>
        {selected.size > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-brand-50 px-4 py-3 text-brand-900 ring-1 ring-brand-200 dark:bg-brand-500/10 dark:text-brand-100 dark:ring-brand-500/25"
          >
            <p className="text-sm font-bold">{selected.size} selected</p>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" variant="success" icon={UserCheck} disabled={busy} onClick={() => bulk('verify')}>
                Verify
              </Button>
              <Button size="sm" variant="outline" icon={RotateCcw} disabled={busy} onClick={() => bulk('reinstate')}>
                Reinstate
              </Button>
              <Button
                size="sm"
                variant="danger"
                icon={Ban}
                disabled={busy}
                onClick={() => setSuspending({ users: selectedUsers, bulk: true })}
              >
                Suspend
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Card className="overflow-hidden">
        {list.error ? (
          <LoadState error={list.error} onRetry={list.reload} className="m-5" />
        ) : list.loading && !list.data ? (
          <LoadState loading compact />
        ) : rows.length === 0 ? (
          <EmptyState icon={Search} title="No users match" description="Try another tab, district or search." />
        ) : (
          <div className={cn('overflow-x-auto transition-opacity', list.loading && 'opacity-60')}>
            <table className="table-base min-w-[900px]">
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      checked={allOnPage}
                      onChange={toggleAll}
                      className="size-4 accent-brand-600"
                      aria-label="Select all on this page"
                    />
                  </th>
                  <th>User</th>
                  <th>Role</th>
                  <th>District</th>
                  <th>Joined</th>
                  <th>Status</th>
                  <th>Risk</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={u.id} className={cn(selected.has(u.id) && 'bg-brand-50/60 dark:bg-brand-500/5')}>
                    <td>
                      <input
                        type="checkbox"
                        disabled={!canModerate(u)}
                        checked={selected.has(u.id)}
                        onChange={() => setSelected((s) => toggleInSet(s, u.id))}
                        className="size-4 accent-brand-600 disabled:opacity-30"
                        aria-label={`Select ${u.name}`}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="flex items-center gap-3 text-left"
                        onClick={() => setViewing(u.id)}
                      >
                        <Avatar name={u.name} size={34} verified={u.verified} />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-ink">{u.name}</p>
                          <p className="truncate text-xs text-muted">{u.detail}</p>
                        </div>
                      </button>
                    </td>
                    <td>
                      <RoleBadge role={u.role} />
                    </td>
                    <td className="text-ink-2">{u.district}</td>
                    <td className="text-ink-2 tabular">{formatDate(u.joined)}</td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={u.status} />
                        {u.pendingDocs > 0 && (
                          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                            {u.pendingDocs} doc{u.pendingDocs === 1 ? '' : 's'} to review
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="flex w-28 items-center gap-2" title={u.riskReasons.join('\n')}>
                        <Meter value={u.risk} tone={riskTone(u.risk)} height={6} label={`Risk ${u.risk}`} />
                        <span className="text-xs font-bold text-ink tabular">{u.risk}</span>
                      </div>
                    </td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`View ${u.name}`}
                          onClick={() => setViewing(u.id)}
                        >
                          <Eye size={16} />
                        </Button>
                        {['worker', 'employer'].includes(u.role) && !u.verified && u.status !== 'suspended' && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Verify ${u.name}`}
                            disabled={busy}
                            onClick={() => single(() => adminApi.setVerified(u.id, true), `${u.name} verified`)}
                          >
                            <UserCheck size={16} />
                          </Button>
                        )}
                        {canModerate(u) &&
                          (u.status === 'suspended' ? (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Reinstate ${u.name}`}
                              disabled={busy}
                              onClick={() =>
                                single(() => adminApi.setStatus(u.id, { status: 'active' }), `${u.name} reinstated`)
                              }
                            >
                              <RotateCcw size={16} />
                            </Button>
                          ) : (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Suspend ${u.name}`}
                              onClick={() => setSuspending({ users: [u], bulk: false })}
                            >
                              <Ban size={16} />
                            </Button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && (
          <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm">
            <p className="text-muted">
              {list.data.total
                ? `${(list.data.page - 1) * PAGE_SIZE + 1}–${Math.min(list.data.total, list.data.page * PAGE_SIZE)} of ${list.data.total}`
                : '0 results'}
            </p>
            <div className="flex items-center gap-1">
              <Button
                size="icon-sm"
                variant="outline"
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={16} />
              </Button>
              <span className="px-2 font-semibold text-ink">
                {list.data.page} / {list.data.pages}
              </span>
              <Button
                size="icon-sm"
                variant="outline"
                aria-label="Next page"
                disabled={page >= list.data.pages}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight size={16} />
              </Button>
            </div>
          </div>
        )}
      </Card>

      <UserDrawer
        userId={viewing}
        version={version}
        onClose={() => setViewing(null)}
        onChanged={list.reload}
        onSuspend={(us) => setSuspending({ users: us, bulk: false })}
      />

      <Modal
        open={Boolean(suspending)}
        onClose={() => setSuspending(null)}
        title={
          suspending &&
          (suspending.users.length === 1
            ? `Suspend ${suspending.users[0].name}?`
            : `Suspend ${suspending.users.length} users?`)
        }
        description="They are signed out everywhere and can't log in until reinstated."
        icon={Ban}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSuspending(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon={Ban}
              loading={busy}
              disabled={reason.trim().length < 5}
              onClick={confirmSuspend}
            >
              Suspend
            </Button>
          </>
        }
      >
        <Field label="Reason" required hint="Recorded in the audit log. At least 5 characters.">
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
      </Modal>
    </>
  )
}

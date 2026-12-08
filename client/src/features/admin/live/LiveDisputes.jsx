// Live complaint management desk for admins.
import { useState } from 'react'
import {
  ArrowRight,
  Building2,
  CircleCheck,
  Eye,
  Flag,
  Gavel,
  HardHat,
  Link2,
  Lock,
  MessageSquare,
  RotateCcw,
  Scale,
  Search,
  TriangleAlert,
  UserCheck,
} from 'lucide-react'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import StatTile from '@/components/ui/StatTile'
import Tabs from '@/components/ui/Tabs'
import { useToast } from '@/context/ToastContext'
import { COMPLAINT_OUTCOMES, complaintsApi } from '@/api/complaints'
import { COMPLAINT_CATEGORIES } from '@/data/lifecycle'
import { useDebouncedValue, useResource } from '@/lib/useResource'
import { formatINR, timeAgo } from '@/lib/utils'
import { ComplaintTimeline, EvidenceList, SlaChip } from '@/features/lifecycle/live/complaintParts'

const PRIORITY = { critical: 'danger', high: 'danger', medium: 'warning', low: 'neutral' }
const PRIORITIES = ['low', 'medium', 'high', 'critical']

function CaseDrawer({ complaint, onClose, onUpdated }) {
  const toast = useToast()
  const [outcome, setOutcome] = useState(COMPLAINT_OUTCOMES[0])
  const [note, setNote] = useState('')
  const [internal, setInternal] = useState(false)
  const [busy, setBusy] = useState(false)
  const c = complaint

  const act = async (fn, title) => {
    setBusy(true)
    try {
      const updated = await fn()
      onUpdated(updated)
      setNote('')
      toast({ title, description: `${updated.ref} · both parties can see the update` })
    } catch (err) {
      toast({ tone: 'error', title: 'Update failed', description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const sendNote = () =>
    act(
      () => complaintsApi.comment(c.id, { message: note.trim(), internal }),
      internal ? 'Internal note added' : 'Message sent',
    )
  const move = (status, title, extra = {}) =>
    act(() => complaintsApi.update(c.id, { status, ...(note.trim() ? { note: note.trim() } : {}), ...extra }), title)

  return (
    <Modal
      open={Boolean(c)}
      onClose={onClose}
      side="right"
      size="lg"
      title={c?.title}
      description={c && `${c.ref} · ${c.category}`}
      icon={Gavel}
      footer={
        c &&
        (c.status === 'resolved' ? (
          <Button variant="outline" icon={RotateCcw} loading={busy} onClick={() => move('in-review', 'Case reopened')}>
            Reopen case
          </Button>
        ) : (
          <>
            {c.status === 'open' && (
              <Button variant="outline" icon={Eye} disabled={busy} onClick={() => move('in-review', 'Review started')}>
                Start review
              </Button>
            )}
            {c.status !== 'escalated' && (
              <Button
                variant="danger-soft"
                icon={Flag}
                disabled={busy}
                onClick={() => move('escalated', 'Case escalated')}
              >
                Escalate
              </Button>
            )}
            <Button
              variant="success"
              icon={CircleCheck}
              loading={busy}
              onClick={() => move('resolved', `Resolved: ${outcome}`, { outcome })}
            >
              Resolve
            </Button>
          </>
        ))
      }
    >
      {c && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            {[
              [
                'Complainant',
                `${c.complainant.name} (${c.complainant.role})${c.anonymous ? ' · anonymous to other party' : ''}`,
              ],
              ['Against', `${c.against}${c.againstLinked ? '' : ' · not on platform'}`],
              ['Amount', c.amount ? formatINR(c.amount) : '—'],
              ['Opened', `${timeAgo(c.createdAt)} · ${c.district || 'no district'}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-surface-2 p-3">
                <p className="text-xs font-semibold text-muted">{label}</p>
                <p className="mt-0.5 text-sm font-bold text-ink">{value}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={c.status} size="md" />
            <SlaChip sla={c.sla} />
            {c.paymentRef && (
              <Badge tone="info" icon={Link2} size="md">
                {c.paymentRef}
              </Badge>
            )}
            <div className="ml-auto flex items-center gap-2">
              <label htmlFor="case-priority" className="text-xs font-semibold text-muted">
                Priority
              </label>
              <div className="w-32">
                <Select
                  id="case-priority"
                  value={c.priority}
                  disabled={busy}
                  onChange={(e) =>
                    act(() => complaintsApi.update(c.id, { priority: e.target.value }), 'Priority updated')
                  }
                >
                  {PRIORITIES.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </Select>
              </div>
            </div>
          </div>

          {!c.assigned && c.status !== 'resolved' && (
            <Button
              size="sm"
              variant="outline"
              icon={UserCheck}
              disabled={busy}
              onClick={() => act(() => complaintsApi.update(c.id, { assignToMe: true }), 'Assigned to you')}
            >
              Assign to me
            </Button>
          )}

          <div>
            <p className="mb-1.5 text-sm font-bold text-ink">What happened</p>
            <p className="rounded-xl border border-line p-3 text-sm leading-relaxed whitespace-pre-line text-ink-2">
              {c.description}
            </p>
          </div>
          <EvidenceList complaint={c} />

          <div>
            <p className="mb-2 text-sm font-bold text-ink">Case history</p>
            <ComplaintTimeline complaint={c} />
          </div>

          {c.resolution && (
            <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200">
              <b>{c.resolution.outcome}.</b> {c.resolution.note}
            </p>
          )}

          <div className="space-y-3 rounded-2xl border border-line p-4">
            <Field
              label={c.status === 'resolved' ? 'Note' : 'Message or resolution note'}
              hint={internal ? 'Only admins see internal notes.' : 'Shared with both parties.'}
            >
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={1000}
                placeholder="e.g. Employer paid ₹4,920 via UPI on 12 Oct; worker confirmed."
              />
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Switch size="sm" checked={internal} onChange={setInternal} label="Internal note" />
              <Button
                size="sm"
                variant="outline"
                icon={internal ? Lock : MessageSquare}
                disabled={busy || note.trim().length < 2}
                onClick={sendNote}
              >
                {internal ? 'Add internal note' : 'Send message'}
              </Button>
            </div>
            {c.status !== 'resolved' && (
              <Field label="Outcome (used when you resolve)">
                <Select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                  {COMPLAINT_OUTCOMES.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </Select>
              </Field>
            )}
            {c.paymentRef && c.status !== 'resolved' && (
              <p className="text-xs text-muted">
                “Paid in full” marks {c.paymentRef} as paid; “Complaint not upheld” returns it to its earlier status.
              </p>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}

export default function LiveDisputes() {
  const [tab, setTab] = useState('active')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [priority, setPriority] = useState('all')
  const [openId, setOpenId] = useState(null)
  const search = useDebouncedValue(query)

  const stats = useResource(() => complaintsApi.stats(), [])
  const list = useResource(
    () =>
      complaintsApi.list({
        ...(tab === 'breached' ? { sla: 'breached' } : { status: tab }),
        q: search,
        category,
        priority,
        limit: 100,
      }),
    [tab, search, category, priority],
  )
  const items = list.data?.complaints ?? []
  const counts = list.data?.counts
  const st = stats.data
  const current = items.find((c) => c.id === openId) ?? null

  const onUpdated = (updated) => {
    list.setData((d) => d && { ...d, complaints: d.complaints.map((c) => (c.id === updated.id ? updated : c)) })
    stats.reload()
  }

  return (
    <>
      <PageHeader
        eyebrow="Trust & safety"
        title="Disputes & complaints"
        description="Mediate between workers and employers. Each case has a 72-hour response SLA."
      />

      <LoadState loading={stats.loading && !st} error={stats.error} onRetry={stats.reload} compact />
      {st && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label="Active cases"
            value={st.active}
            footer="open, in review or escalated"
            icon={Gavel}
            tone="saffron"
          />
          <StatTile
            label="SLA breached"
            value={st.slaBreached}
            footer="needs attention today"
            icon={TriangleAlert}
            tone="rose"
          />
          <StatTile
            label="Escalated"
            value={st.byStatus.escalated}
            footer="with labour dept. / ICC"
            icon={Flag}
            tone="violet"
          />
          <StatTile
            label="Wages recovered"
            value={formatINR(st.wagesRecovered)}
            footer={
              st.avgResolutionHours === null ? 'no resolved cases yet' : `avg. ${st.avgResolutionHours} h to resolve`
            }
            icon={Scale}
            tone="success"
          />
        </div>
      )}

      <div className="mb-5 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            {
              value: 'active',
              label: 'Active',
              count: counts && counts.open + counts['in-review'] + counts.escalated,
            },
            { value: 'open', label: 'Open', count: counts?.open },
            { value: 'in-review', label: 'In review', count: counts?.['in-review'] },
            { value: 'escalated', label: 'Escalated', count: counts?.escalated },
            { value: 'breached', label: 'Past SLA', count: st?.slaBreached },
            { value: 'resolved', label: 'Resolved', count: counts?.resolved },
          ]}
        />
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="sm:w-60">
            <Input
              icon={Search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ref, name or title"
              aria-label="Search complaints"
            />
          </div>
          <div className="sm:w-52">
            <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
              <option value="all">All categories</option>
              {COMPLAINT_CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </div>
          <div className="sm:w-36">
            <Select value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Priority">
              <option value="all">Any priority</option>
              {PRIORITIES.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      {list.error ? (
        <LoadState error={list.error} onRetry={list.reload} />
      ) : list.loading && !list.data ? (
        <LoadState loading compact />
      ) : items.length === 0 ? (
        <Card>
          <EmptyState icon={Gavel} title="No complaints here" description="Try another tab or clear the filters." />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {items.map((d) => (
            <Card key={d.id} interactive className="flex flex-col p-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-muted">{d.ref}</span>
                <StatusBadge status={d.status} />
                <Badge tone={PRIORITY[d.priority]}>{d.priority}</Badge>
                <span className="ml-auto">
                  <SlaChip sla={d.sla} />
                </span>
              </div>
              <p className="mt-3 font-bold text-ink">{d.title}</p>
              <p className="text-sm text-muted">{d.category}</p>
              <div className="mt-4 flex items-center gap-2 rounded-xl bg-surface-2 p-3 text-sm">
                <span className="flex min-w-0 items-center gap-1.5 font-semibold text-ink">
                  {d.complainant.role === 'worker' ? (
                    <HardHat size={15} className="shrink-0 text-brand-600" />
                  ) : (
                    <Building2 size={15} className="shrink-0 text-saffron-600" />
                  )}
                  <span className="truncate">{d.complainant.name}</span>
                </span>
                <ArrowRight size={14} className="shrink-0 text-muted" />
                <span className="truncate text-ink-2">{d.against}</span>
                {d.amount ? <span className="ml-auto shrink-0 font-bold text-ink">{formatINR(d.amount)}</span> : null}
              </div>
              <p className="mt-3 line-clamp-2 text-sm text-ink-2">{d.timeline.at(-1)?.note || d.description}</p>
              <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                <span className="text-xs text-muted">Opened {timeAgo(d.createdAt)}</span>
                <Button
                  size="sm"
                  variant={d.status === 'resolved' ? 'outline' : 'primary'}
                  onClick={() => setOpenId(d.id)}
                >
                  {d.status === 'resolved' ? 'View' : 'Manage'}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <CaseDrawer key={openId} complaint={current} onClose={() => setOpenId(null)} onUpdated={onUpdated} />
    </>
  )
}

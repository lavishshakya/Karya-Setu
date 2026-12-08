// Live (API-backed) complaint registration and tracking for workers and employers.
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, FileWarning, Link2, MessageSquare, Paperclip, Phone, Send, ShieldCheck, X } from 'lucide-react'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Tabs from '@/components/ui/Tabs'
import { useAuth } from '@/context/AuthContext'
import { useToast } from '@/context/ToastContext'
import { complaintsApi } from '@/api/complaints'
import { paymentsApi, periodLabel } from '@/api/payments'
import { COMPLAINT_CATEGORIES } from '@/data/lifecycle'
import { fieldErrors } from '@/lib/api'
import { useResource } from '@/lib/useResource'
import { cn, formatINR, timeAgo } from '@/lib/utils'
import { ComplaintTimeline, EvidenceList, SlaChip } from './complaintParts'

const PRIORITY_TONES = { critical: 'danger', high: 'danger', medium: 'warning', low: 'neutral' }
const MAX_FILES = 3
const MAX_FILE_BYTES = 5 * 1024 * 1024

function ComplaintCard({ complaint, open, onToggle, onUpdated }) {
  const toast = useToast()
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const c = complaint
  const respondent = c.relation === 'respondent'

  const send = async (e) => {
    e.preventDefault()
    if (message.trim().length < 2) return
    setSending(true)
    try {
      onUpdated(await complaintsApi.comment(c.id, { message: message.trim() }))
      setMessage('')
      toast({ title: respondent ? 'Response sent' : 'Update added', description: c.ref })
    } catch (err) {
      toast({ tone: 'error', title: 'Message not sent', description: err.message })
    } finally {
      setSending(false)
    }
  }

  return (
    <Card id={`complaint-${c.id}`} className="overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-start gap-3 p-4 text-left sm:p-5"
        aria-expanded={open}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-muted">{c.ref}</span>
            <StatusBadge status={c.status} />
            <Badge tone={PRIORITY_TONES[c.priority]}>{c.priority} priority</Badge>
            {c.status !== 'resolved' && <SlaChip sla={c.sla} />}
          </div>
          <p className="mt-1.5 font-bold text-ink">{c.title}</p>
          <p className="text-sm text-ink-2">
            {c.category} · {respondent ? `filed by ${c.complainant.name}` : `against ${c.against}`}
            {c.amount ? ` · ${formatINR(c.amount)}` : ''}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
            Filed {timeAgo(c.createdAt)}
            {c.paymentRef && (
              <span className="inline-flex items-center gap-1">
                <Link2 size={12} /> {c.paymentRef}
              </span>
            )}
          </p>
        </div>
        <ChevronDown size={18} className={cn('mt-1 shrink-0 text-muted transition', open && 'rotate-180')} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0 }}
            animate={{ height: 'auto' }}
            exit={{ height: 0 }}
            className="overflow-hidden"
          >
            <div className="space-y-4 border-t border-line px-4 pt-3 pb-5 sm:px-5">
              <p className="text-sm leading-relaxed whitespace-pre-line text-ink-2">{c.description}</p>
              <EvidenceList complaint={c} />
              <ComplaintTimeline complaint={c} />
              {c.resolution && (
                <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200">
                  <b>{c.resolution.outcome}.</b> {c.resolution.note}
                </p>
              )}
              {c.status !== 'resolved' && (
                <form onSubmit={send} className="space-y-2">
                  <Field label={respondent ? 'Your response' : 'Add an update'}>
                    <Textarea
                      rows={2}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      maxLength={1000}
                      placeholder={
                        respondent
                          ? 'Explain your side, e.g. when and how the payment was made.'
                          : 'New information for the facilitator…'
                      }
                    />
                  </Field>
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      icon={MessageSquare}
                      loading={sending}
                      disabled={message.trim().length < 2}
                    >
                      {respondent ? 'Send response' : 'Send update'}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  )
}

export default function LiveComplaints() {
  const { user } = useAuth()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const fileRef = useRef(null)
  const paymentId = params.get('paymentId') ?? ''
  const focus = params.get('focus')

  const [tab, setTab] = useState('mine')
  const [expanded, setExpanded] = useState(focus)
  const [files, setFiles] = useState([])
  const [errors, setErrors] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [form, setForm] = useState({
    category: params.get('category') ?? COMPLAINT_CATEGORIES[0],
    against: params.get('against') ?? '',
    amount: params.get('amount') ?? '',
    description: '',
    anonymous: false,
  })
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }))

  const list = useResource(() => complaintsApi.list({ scope: tab, limit: 100 }), [tab])
  const linkedPayment = useResource(() => (paymentId ? paymentsApi.get(paymentId) : Promise.resolve(null)), [paymentId])
  const complaints = list.data?.complaints ?? []

  useEffect(() => {
    if (!focus || !list.data) return
    document.getElementById(`complaint-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [focus, list.data])

  const unlinkPayment = () => {
    const next = new URLSearchParams(params)
    next.delete('paymentId')
    setParams(next, { replace: true })
  }

  const addFiles = (picked) => {
    const accepted = []
    for (const f of picked) {
      if (f.size > MAX_FILE_BYTES) {
        toast({ tone: 'error', title: `${f.name} is too large`, description: 'Each file can be up to 5 MB.' })
      } else accepted.push(f)
    }
    setFiles((list) => [...list, ...accepted].slice(0, MAX_FILES))
    if (files.length + accepted.length > MAX_FILES) {
      toast({ tone: 'info', title: `Up to ${MAX_FILES} files per complaint` })
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    setErrors({})
    if (!paymentId && !form.against.trim()) {
      setErrors({ against: 'Tell us who the complaint is against.' })
      return
    }
    if (form.description.trim().length < 15) {
      setErrors({ description: 'Describe what happened in at least 15 characters.' })
      return
    }
    const body = new FormData()
    body.set('category', form.category)
    if (form.against.trim()) body.set('against', form.against.trim())
    if (form.amount !== '') body.set('amount', String(Math.round(Number(form.amount))))
    body.set('description', form.description.trim())
    body.set('anonymous', String(form.anonymous))
    if (paymentId) body.set('paymentId', paymentId)
    files.forEach((f) => body.append('evidence', f))

    setSubmitting(true)
    try {
      const created = await complaintsApi.create(body)
      if (tab === 'mine') list.setData((d) => d && { ...d, complaints: [created, ...d.complaints] })
      else setTab('mine')
      setExpanded(created.id)
      setForm((f) => ({ ...f, against: '', amount: '', description: '' }))
      setFiles([])
      if (paymentId) unlinkPayment()
      toast({ title: `Complaint ${created.ref} filed`, description: 'A facilitator will respond within 72 hours.' })
    } catch (err) {
      setErrors(fieldErrors(err))
      toast({ tone: 'error', title: 'Complaint not filed', description: err.message })
    } finally {
      setSubmitting(false)
    }
  }

  const payment = linkedPayment.data
  const otherParty = payment
    ? user.role === 'worker'
      ? payment.employerName
      : `${payment.workerName} (${payment.workerCode})`
    : ''

  return (
    <>
      <PageHeader
        title="Complaints"
        description="Report unpaid wages, unsafe sites, harassment or fake jobs. Every complaint is tracked until it's resolved."
        actions={
          <Badge tone="info" icon={Phone} size="md">
            Response within 72 hours
          </Badge>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <Card className="h-fit p-5 sm:p-6 xl:sticky xl:top-24">
          <CardHeader
            icon={FileWarning}
            title="File a complaint"
            subtitle="Takes about a minute. You can add photos or PDFs as evidence."
          />
          <form onSubmit={submit} className="mt-5 space-y-4">
            {paymentId && (
              <div className="flex items-start gap-3 rounded-xl bg-brand-50 p-3 text-sm text-brand-900 ring-1 ring-brand-200 dark:bg-brand-500/10 dark:text-brand-100 dark:ring-brand-500/25">
                <Link2 size={16} className="mt-0.5 shrink-0" />
                <p className="flex-1">
                  {payment
                    ? `About payment ${payment.ref}: ${formatINR(payment.net)}, ${periodLabel(payment)}. The other party and amount are filled in for you.`
                    : linkedPayment.error
                      ? 'That payment could not be found.'
                      : 'Loading payment…'}
                </p>
                <button
                  type="button"
                  onClick={unlinkPayment}
                  className="rounded-full p-0.5 hover:bg-brand-100"
                  aria-label="Unlink payment"
                >
                  <X size={14} />
                </button>
              </div>
            )}
            <Field label="What happened?" error={errors.category}>
              <Select value={form.category} onChange={(e) => set('category', e.target.value)}>
                {COMPLAINT_CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
              <Field
                label="Against"
                required={!paymentId}
                error={errors.against}
                hint={user.role === 'employer' ? 'Enter a Worker ID (KS-…) to notify the worker.' : undefined}
              >
                <Input
                  value={paymentId ? otherParty : form.against}
                  disabled={Boolean(paymentId)}
                  onChange={(e) => set('against', e.target.value)}
                  placeholder={user.role === 'worker' ? 'Employer or contractor' : 'Worker name or ID'}
                  maxLength={160}
                />
              </Field>
              <Field label="Amount (if any)" error={errors.amount}>
                <Input
                  type="number"
                  min="0"
                  value={form.amount}
                  onChange={(e) => set('amount', e.target.value)}
                  placeholder={payment ? String(payment.net) : '0'}
                  suffix="₹"
                />
              </Field>
            </div>
            <Field
              label="Details"
              required
              error={errors.description}
              hint="Dates, site name and what was promised help us resolve it faster."
            >
              <Textarea
                value={form.description}
                onChange={(e) => set('description', e.target.value)}
                rows={4}
                maxLength={3000}
                placeholder="Describe what happened…"
              />
            </Field>
            <div>
              <Button
                variant="outline"
                size="sm"
                icon={Paperclip}
                disabled={files.length >= MAX_FILES}
                onClick={() => fileRef.current?.click()}
              >
                Add photos or documents
              </Button>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="hidden"
                onChange={(e) => {
                  addFiles(Array.from(e.target.files))
                  e.target.value = ''
                }}
              />
              <p className="mt-1 text-xs text-muted">JPEG, PNG, WebP or PDF · up to {MAX_FILES} files, 5 MB each</p>
              {files.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {files.map((f, i) => (
                    <li
                      key={`${f.name}-${i}`}
                      className="flex items-center gap-1 rounded-full bg-surface-2 py-1 pr-1 pl-2.5 text-xs font-semibold text-ink-2"
                    >
                      {f.name}
                      <button
                        type="button"
                        onClick={() => setFiles((list) => list.filter((_, j) => j !== i))}
                        className="rounded-full p-0.5 hover:bg-surface-3"
                        aria-label={`Remove ${f.name}`}
                      >
                        <X size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Switch
              checked={form.anonymous}
              onChange={(v) => set('anonymous', v)}
              label="Hide my name from the other party"
              description="Facilitators still see it, so they can contact you."
              size="sm"
            />
            <Button type="submit" icon={Send} className="w-full" size="lg" loading={submitting}>
              Submit complaint
            </Button>
            <p className="flex items-start gap-2 text-xs text-muted">
              <ShieldCheck size={14} className="mt-px shrink-0 text-brand-500" />
              Retaliation against anyone who files a complaint leads to suspension from Karya Setu.
            </p>
          </form>
        </Card>

        <div className="space-y-3">
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'mine', label: 'Filed by me' },
              { value: 'against', label: 'Against me' },
            ]}
          />
          {list.loading && !list.data ? (
            <LoadState loading compact />
          ) : list.error ? (
            <LoadState error={list.error} onRetry={list.reload} />
          ) : complaints.length === 0 ? (
            <Card>
              <EmptyState
                icon={ShieldCheck}
                title={tab === 'mine' ? 'No complaints' : 'No complaints against you'}
                description="We hope it stays that way."
              />
            </Card>
          ) : (
            complaints.map((c) => (
              <ComplaintCard
                key={c.id}
                complaint={c}
                open={expanded === c.id}
                onToggle={() => setExpanded(expanded === c.id ? null : c.id)}
                onUpdated={(updated) =>
                  list.setData(
                    (d) => d && { ...d, complaints: d.complaints.map((x) => (x.id === updated.id ? updated : x)) },
                  )
                }
              />
            ))
          )}
        </div>
      </div>
    </>
  )
}

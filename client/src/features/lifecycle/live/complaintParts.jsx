// Pieces shared by the complaint pages (worker/employer Complaints and admin Disputes).
import { Check, Circle, Clock, FileText, Image, Lock, TriangleAlert } from 'lucide-react'
import { useToast } from '@/context/ToastContext'
import { complaintsApi, timelineSteps } from '@/api/complaints'
import { cn, formatDate } from '@/lib/utils'

export function SlaChip({ sla }) {
  if (!sla) return null
  const breached = sla.breached
  const closed = sla.state === 'closed'
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap',
        breached
          ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
          : closed
            ? 'bg-surface-2 text-muted'
            : 'bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300',
      )}
    >
      {breached ? <TriangleAlert size={11} /> : <Clock size={11} />}
      {sla.label}
    </span>
  )
}

export function ComplaintTimeline({ complaint }) {
  const steps = timelineSteps(complaint)
  return (
    <ol className="space-y-0">
      {steps.map((step, i) => (
        <li key={step.key} className="relative flex gap-3 pb-4 last:pb-0">
          {i < steps.length - 1 && (
            <span
              className={cn(
                'absolute top-6 left-[11px] h-[calc(100%-16px)] w-0.5',
                step.done ? 'bg-brand-500' : 'bg-surface-3',
              )}
            />
          )}
          <span
            className={cn(
              'relative grid size-6 shrink-0 place-items-center rounded-full',
              step.internal
                ? 'bg-violet-500 text-white'
                : step.done
                  ? 'bg-brand-500 text-white'
                  : 'border-2 border-line-strong bg-surface text-transparent',
            )}
          >
            {step.internal ? <Lock size={11} /> : step.done ? <Check size={13} strokeWidth={3} /> : <Circle size={6} />}
          </span>
          <div className="-mt-0.5 min-w-0">
            <p className={cn('text-sm font-semibold', step.done ? 'text-ink' : 'text-muted')}>
              {step.label}
              {step.internal && <span className="ml-1.5 text-xs font-medium text-violet-600">admin only</span>}
            </p>
            {step.note && <p className="mt-0.5 text-sm whitespace-pre-line text-ink-2">{step.note}</p>}
            {step.at && (
              <p className="text-xs text-muted">
                {formatDate(step.at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}

export function EvidenceList({ complaint }) {
  const toast = useToast()
  if (!complaint.evidence?.length) return null
  const open = async (file) => {
    try {
      await complaintsApi.openEvidence(complaint.id, file.id)
    } catch (err) {
      toast({ tone: 'error', title: 'Could not open the file', description: err.message })
    }
  }
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold tracking-wide text-muted uppercase">Evidence</p>
      <ul className="flex flex-wrap gap-1.5">
        {complaint.evidence.map((file) => {
          const Icon = file.mimeType === 'application/pdf' ? FileText : Image
          return (
            <li key={file.id}>
              <button
                type="button"
                onClick={() => open(file)}
                className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold text-ink-2 hover:bg-surface-3"
              >
                <Icon size={13} /> {file.originalName}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

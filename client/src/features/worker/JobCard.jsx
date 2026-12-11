import { BadgeCheck, CircleCheck, Clock, MapPin, ShieldAlert, Sparkles, ThumbsDown, ThumbsUp, Users, Zap } from 'lucide-react'
import { JOB_TYPE_LABELS } from '@/api/jobs'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import CategoryIcon from '@/components/ui/CategoryIcon'
import { ProgressRing } from '@/components/ui/Progress'
import { useLang } from '@/context/LanguageContext'
import { cn, formatINR, timeAgo } from '@/lib/utils'

/** Job card used across the worker portal. `match` = { score, distance, reasons, fraud } from the recommender. */
export default function JobCard({ job, match, applied, applying, onApply, onOpen, onFeedback, className }) {
  const { t, lang } = useLang()
  const fraud = match?.fraud ?? job.fraud
  const flagged = fraud?.level === 'high'
  const caution = fraud?.level === 'medium'
  const distance = match?.distance ?? job.distanceKm
  const employerName = job.employer?.name || 'Employer'
  const employerVerified = Boolean(job.employer?.verified)
  const jobTypeLabel = JOB_TYPE_LABELS[job.jobType || 'daily']
  const openSlots = Math.max(0, (job.workersNeeded ?? 1) - (job.hired ?? 0))

  return (
    <Card
      interactive
      className={cn('flex flex-col p-4 sm:p-5', flagged && 'border-rose-200 dark:border-rose-500/30', className)}
    >
      <div className="flex items-start gap-3">
        <CategoryIcon category={job.category} size={46} />
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap gap-1.5">
            {flagged ? (
              <Badge tone="danger" icon={ShieldAlert}>
                {t('job.flagged')}
              </Badge>
            ) : (
              job.urgent && (
                <Badge tone="saffron" icon={Zap}>
                  {t('job.urgent')}
                </Badge>
              )
            )}
            {jobTypeLabel && <Badge tone="neutral">{jobTypeLabel}</Badge>}
          </div>
          <button
            type="button"
            onClick={onOpen}
            className="line-clamp-2 text-left leading-snug font-bold text-ink hover:text-brand-700 dark:hover:text-brand-300"
          >
            {job.title}
          </button>
          <p className="mt-0.5 flex items-center gap-1 text-sm text-ink-2">
            <span className="truncate">{employerName}</span>
            {employerVerified && (
              <BadgeCheck size={15} className="shrink-0 text-brand-500" aria-label="Verified employer" />
            )}
          </p>
        </div>
        {match?.score !== undefined && match?.score !== null && !flagged && (
          <ProgressRing
            value={match.score}
            size={50}
            stroke={5}
            color="var(--color-violet-500)"
            track="var(--surface-2)"
          >
            <span className="text-[11px] leading-none font-extrabold text-ink">
              {match.score}
              <span className="text-[9px]">%</span>
            </span>
          </ProgressRing>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-[13px] text-ink-2">
        <span className="flex items-center gap-1.5">
          <MapPin size={15} className="text-muted" />
          {job.area}
          {typeof distance === 'number' && ` · ${distance.toFixed(1)} km`}
        </span>
        <span className="flex items-center gap-1.5">
          <Clock size={15} className="text-muted" />
          {job.duration}
        </span>
        <span className="flex items-center gap-1.5">
          <Users size={15} className="text-muted" />
          {t('job.open', { n: openSlots })}
        </span>
      </div>

      {(flagged || caution) && (
        <div
          className={cn(
            'mt-3 flex items-start gap-2 rounded-xl px-3 py-2 text-xs',
            flagged
              ? 'bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-200'
              : 'bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200',
          )}
        >
          <ShieldAlert size={15} className="mt-px shrink-0" />
          <span>
            <b>{flagged ? t('job.fraudHigh') : t('job.fraudMedium')}</b> {fraud?.reasons?.[0] || ''}. {t('job.neverPay')}
          </span>
        </div>
      )}

      {!flagged && (match?.policy || (match?.reasons && match.reasons.length > 0 && onFeedback)) && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-2/70 px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 text-ink-2">
            <Sparkles size={13} className="shrink-0 text-violet-500" />
            <span className="truncate">{match?.reasons?.[0] || 'Matched by recommendation policy'}</span>
          </div>
          {onFeedback && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title="Helpful recommendation"
                aria-label="Helpful recommendation"
                onClick={(e) => {
                  e.stopPropagation()
                  onFeedback('helpful')
                }}
                className="rounded-lg p-1 text-muted hover:bg-surface hover:text-emerald-600"
              >
                <ThumbsUp size={13} />
              </button>
              <button
                type="button"
                title="Not interested"
                aria-label="Not interested"
                onClick={(e) => {
                  e.stopPropagation()
                  onFeedback('dismissed')
                }}
                className="rounded-lg p-1 text-muted hover:bg-surface hover:text-rose-600"
              >
                <ThumbsDown size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="mt-auto flex items-center justify-between gap-3 pt-4">
        <p>
          <span className="text-xl font-extrabold tracking-tight text-ink">{formatINR(job.wage)}</span>
          <span className="text-sm text-muted">{t('job.perDay')}</span>
          <span className="ml-2 text-xs text-muted">{timeAgo(job.postedAt || job.createdAt, lang)}</span>
        </p>
        {flagged ? (
          <Button size="sm" variant="danger-soft" icon={ShieldAlert} onClick={onOpen}>
            {t('job.details')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant={applied ? 'secondary' : 'primary'}
            icon={applied ? CircleCheck : undefined}
            disabled={applied || openSlots === 0}
            loading={applying}
            onClick={onApply}
          >
            {applied ? t('common.applied') : openSlots === 0 ? 'Filled' : t('common.apply')}
          </Button>
        )}
      </div>
    </Card>
  )
}

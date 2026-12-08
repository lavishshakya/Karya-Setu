import { CircleAlert, LoaderCircle, RotateCcw } from 'lucide-react'
import Button from '@/components/ui/Button'
import { cn } from '@/lib/utils'

/**
 * Loading spinner or error message (with retry) for API-backed sections.
 * Renders nothing once data has loaded without error.
 */
export default function LoadState({ loading, error, onRetry, className, compact = false }) {
  if (error) {
    return (
      <div
        role="alert"
        className={cn(
          'flex flex-col items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-5 text-center text-sm text-rose-900 sm:flex-row sm:text-left dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-100',
          className,
        )}
      >
        <CircleAlert className="shrink-0 text-rose-600" size={20} />
        <p className="flex-1">{error.message || 'Something went wrong while loading this.'}</p>
        {onRetry && (
          <Button size="sm" variant="outline" icon={RotateCcw} onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    )
  }
  if (loading) {
    return (
      <div className={cn('grid place-items-center', compact ? 'py-6' : 'min-h-[40vh]', className)}>
        <LoaderCircle className="animate-spin text-brand-500" size={26} aria-label="Loading" />
      </div>
    )
  }
  return null
}

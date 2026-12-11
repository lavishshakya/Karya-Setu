import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import {
  Compass,
  List,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Search,
  SearchX,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react'
import { JOB_TYPES, jobsApi } from '@/api/jobs'
import { rlApi } from '@/api/rl'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import CategoryIcon from '@/components/ui/CategoryIcon'
import { Chip, Field, Input, Select, Switch } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Tabs from '@/components/ui/Tabs'
import { useAuth } from '@/context/AuthContext'
import { useToast } from '@/context/ToastContext'
import { JOB_CATEGORIES, jobs as mockJobs, workerApplications } from '@/data/jobs'
import { workerProfile as mockWorkerProfile } from '@/data/workers'
import { assessJob } from '@/features/ai/engine/fraud'
import { scoreJob } from '@/features/ai/engine/recommend'
import { matchesQuery, queryTokens } from '@/features/ai/engine/search'
import VoiceSearchButton from '@/features/ai/VoiceSearchButton'
import { api, isMockMode } from '@/lib/api'
import { useDebouncedValue, useResource } from '@/lib/useResource'
import { cn, formatINR, haversineKm } from '@/lib/utils'
import JobCard from './JobCard'
import JobDetail from './JobDetail'

const MapView = lazy(() => import('@/components/map/MapView'))

const SORTS = {
  match: { label: 'Best match (AI)', apiSort: 'match', fn: (a, b) => (b.score ?? 0) - (a.score ?? 0) },
  nearest: {
    label: 'Nearest first',
    apiSort: 'nearest',
    fn: (a, b) => (a.distance ?? Number.MAX_SAFE_INTEGER) - (b.distance ?? Number.MAX_SAFE_INTEGER),
  },
  wage: { label: 'Highest wage', apiSort: 'wage_desc', fn: (a, b) => b.job.wage - a.job.wage },
  newest: { label: 'Newest', apiSort: 'newest', fn: (a, b) => new Date(b.job.postedAt) - new Date(a.job.postedAt) },
}

const SHIFT_OPTIONS = [
  { value: 'all', label: 'Any shift' },
  { value: 'day', label: 'Day shift' },
  { value: 'night', label: 'Night shift' },
  { value: 'rotational', label: 'Rotational' },
]

const SKILL_FILTERS = [
  'Mason',
  'Plastering',
  'Tile fitter',
  'Electrician',
  'Panel wiring',
  'Plumber',
  'Pipe fitting',
  'Carpenter',
  'Painter',
  'Welder',
  'Helper',
  'Farm worker',
  'Cook',
  'Security guard',
  'Loader',
]

const DEFAULT_ORIGIN = { ...mockWorkerProfile.location, label: `${mockWorkerProfile.area}, Jaipur`, isDefault: true }

export default function FindJobs() {
  const { user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const setQuery = (q) => setParams(q ? { q } : {}, { replace: true })
  const debouncedQuery = useDebouncedValue(query, 300)

  const [mode, setMode] = useState('all') // 'all' | 'nearby' | 'recommended'
  const [category, setCategory] = useState('All')
  const [locationFilter, setLocationFilter] = useState('')
  const debouncedLocation = useDebouncedValue(locationFilter, 300)
  const [jobType, setJobType] = useState('all')
  const [shiftFilter, setShiftFilter] = useState('all')
  const [minWage, setMinWage] = useState('')
  const [maxWage, setMaxWage] = useState('')
  const debouncedMinWage = useDebouncedValue(minWage, 300)
  const debouncedMaxWage = useDebouncedValue(maxWage, 300)
  const [selectedSkills, setSelectedSkills] = useState([])
  const [showFilters, setShowFilters] = useState(false)

  const [radius, setRadius] = useState(20)
  const [sort, setSort] = useState('match')
  const [verifiedOnly, setVerifiedOnly] = useState(false)
  const [showFlagged, setShowFlagged] = useState(false)
  const [view, setView] = useState('list')

  const [origin, setOrigin] = useState(() => ({
    ...DEFAULT_ORIGIN,
    label: isMockMode ? DEFAULT_ORIGIN.label : `${user?.district || 'Jaipur'} (default)`,
  }))
  const [gpsStatus, setGpsStatus] = useState('idle') // 'idle' | 'locating' | 'granted' | 'denied'
  const [profileOriginLoaded, setProfileOriginLoaded] = useState(isMockMode)

  const [applied, setApplied] = useState(() =>
    isMockMode ? new Set(workerApplications.map((a) => a.jobId)) : new Set(),
  )
  const [applyingId, setApplyingId] = useState(null)
  const [dismissedIds, setDismissedIds] = useState(() => new Set())
  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState({ open: false, match: null })

  // In live mode, hydrate worker's saved location & applied job IDs on mount.
  useEffect(() => {
    if (isMockMode) return undefined
    let cancelled = false
    Promise.allSettled([api('/users/me/profile'), jobsApi.myApplications()]).then(([profRes, appRes]) => {
      if (cancelled) return
      if (profRes.status === 'fulfilled') {
        const p = profRes.value?.profile
        const coords = p?.location?.coordinates
        if (Array.isArray(coords) && coords.length === 2) {
          setOrigin({
            lng: coords[0],
            lat: coords[1],
            label: p.area ? `${p.area}, ${p.district || 'Jaipur'}` : p.district || 'your saved location',
            isDefault: false,
          })
        } else if (p?.district) {
          setOrigin((prev) => ({
            ...prev,
            label: p.area ? `${p.area}, ${p.district}` : p.district,
          }))
        }
        if (p?.availability?.radiusKm) {
          setRadius(Math.min(50, Math.max(2, p.availability.radiusKm)))
        }
      }
      if (appRes.status === 'fulfilled' && Array.isArray(appRes.value?.appliedJobIds)) {
        setApplied(new Set(appRes.value.appliedJobIds))
      }
      setProfileOriginLoaded(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const toggleSkill = (skill) =>
    setSelectedSkills((list) => (list.includes(skill) ? list.filter((s) => s !== skill) : [...list, skill]))

  const activeFilterCount = [
    locationFilter.trim() !== '',
    jobType !== 'all',
    shiftFilter !== 'all',
    minWage !== '',
    maxWage !== '',
    selectedSkills.length > 0,
  ].filter(Boolean).length

  const resetFilters = () => {
    setQuery('')
    setCategory('All')
    setLocationFilter('')
    setJobType('all')
    setShiftFilter('all')
    setMinWage('')
    setMaxWage('')
    setSelectedSkills([])
    setVerifiedOnly(false)
    setRadius(40)
  }

  // Live API loader keyed by mode and active filter params.
  const liveLoader = useCallback(async () => {
    if (isMockMode || !profileOriginLoaded) return null
    const shared = {
      q: debouncedQuery || undefined,
      category: category !== 'All' ? category : undefined,
      location: debouncedLocation || undefined,
      jobType: jobType !== 'all' ? jobType : undefined,
      shift: shiftFilter !== 'all' ? shiftFilter : undefined,
      minWage: debouncedMinWage !== '' ? debouncedMinWage : undefined,
      maxWage: debouncedMaxWage !== '' ? debouncedMaxWage : undefined,
      skills: selectedSkills.length ? selectedSkills.join(',') : undefined,
      verifiedOnly: verifiedOnly ? 'true' : undefined,
      includeFlagged: showFlagged ? 'true' : undefined,
    }

    if (mode === 'nearby') {
      return jobsApi.nearby({
        ...shared,
        lat: origin.lat,
        lng: origin.lng,
        radiusKm: radius,
        limit: 60,
      })
    }

    if (mode === 'recommended') {
      return jobsApi.recommended({
        lat: origin.lat,
        lng: origin.lng,
        limit: 40,
      })
    }

    return jobsApi.list({
      ...shared,
      lat: origin.lat,
      lng: origin.lng,
      sort: SORTS[sort]?.apiSort || 'match',
      limit: 60,
    })
  }, [
    profileOriginLoaded,
    mode,
    debouncedQuery,
    category,
    debouncedLocation,
    jobType,
    shiftFilter,
    debouncedMinWage,
    debouncedMaxWage,
    selectedSkills,
    verifiedOnly,
    showFlagged,
    origin.lat,
    origin.lng,
    radius,
    sort,
  ])

  const live = useResource(liveLoader, [liveLoader])

  const tokens = queryTokens(query)

  // Compute results uniformly into { job, score, distance, reasons, fraud } items.
  const { results, flaggedCount } = useMemo(() => {
    const matchesSharedFilters = (job, distance) => {
      if (category !== 'All' && job.category !== category && !(job.skills || []).includes(category)) return false
      if (locationFilter.trim()) {
        const locNeedle = locationFilter.trim().toLowerCase()
        if (!`${job.area} ${job.district}`.toLowerCase().includes(locNeedle)) return false
      }
      if (jobType !== 'all' && (job.jobType || 'daily') !== jobType) return false
      if (shiftFilter !== 'all' && !String(job.shift || '').toLowerCase().includes(shiftFilter)) return false
      if (minWage !== '' && job.wage < Number(minWage)) return false
      if (maxWage !== '' && job.wage > Number(maxWage)) return false
      if (selectedSkills.length > 0 && !selectedSkills.some((s) => (job.skills || []).includes(s) || job.category === s)) {
        return false
      }
      if (verifiedOnly && !job.employer?.verified) return false
      if (mode === 'nearby' && typeof distance === 'number' && distance > radius) return false
      const { title, area, district, employer, skills = [] } = job
      return matchesQuery(`${title} ${job.category} ${area} ${district} ${employer?.name || ''} ${skills.join(' ')}`, tokens)
    }

    if (!isMockMode) {
      const apiJobs = live.data?.jobs ?? []
      const mapped = apiJobs.map((job) => ({
        job,
        score: job.match?.score ?? null,
        distance: typeof job.distanceKm === 'number' ? job.distanceKm : job.match?.distance ?? null,
        reasons: job.match?.reasons ?? [],
        policy: job.match?.policy,
        qValue: job.match?.qValue,
        fraud: job.fraud ?? assessJob(job),
      }))
      const filtered =
        mode === 'recommended'
          ? mapped.filter((r) => matchesSharedFilters(r.job, r.distance))
          : mapped
      return {
        results: filtered,
        flaggedCount: live.data?.flaggedCount ?? filtered.filter((r) => r.fraud?.level === 'high').length,
      }
    }

    // Mock mode: reuse client scoring & filtering.
    const worker = { ...mockWorkerProfile, location: origin }
    const scored = mockJobs
      .filter((j) => j.status === 'active' && j.hired < j.workersNeeded)
      .map((job) => ({ job, ...scoreJob(worker, job), fraud: assessJob(job) }))

    const flagged = scored.filter((r) => r.fraud.level === 'high').length
    const effectiveSort = mode === 'nearby' ? 'nearest' : mode === 'recommended' ? 'match' : sort

    const filtered = scored
      .filter((r) => {
        if (r.fraud.level === 'high' && (!showFlagged || mode === 'recommended')) return false
        if (mode !== 'recommended' && mode === 'all' && r.distance > radius && radius < 40) {
          // In All jobs mode on mock, only apply radius when user explicitly tightens or uses Nearby
        }
        return matchesSharedFilters(r.job, r.distance)
      })
      .sort(SORTS[effectiveSort].fn)

    return { results: filtered, flaggedCount: flagged }
  }, [
    live.data,
    mode,
    category,
    locationFilter,
    jobType,
    shiftFilter,
    minWage,
    maxWage,
    selectedSkills,
    verifiedOnly,
    showFlagged,
    origin,
    radius,
    sort,
    tokens,
  ])

  const categories = useMemo(() => {
    const present = new Set(results.map((r) => r.job.category))
    return ['All', ...JOB_CATEGORIES.filter((c) => present.has(c) || c === category || isMockMode)]
  }, [results, category])

  const apply = async (job) => {
    if (isMockMode) {
      setApplied((s) => new Set(s).add(job.id))
      toast({ title: `Applied to ${job.employer.name}`, description: "We'll notify you as soon as they respond." })
      return
    }
    setApplyingId(job.id)
    try {
      await jobsApi.apply(job.id)
      setApplied((s) => new Set(s).add(job.id))
      toast({
        title: `Applied to ${job.employer?.name || 'employer'}`,
        description: "We'll notify you as soon as they respond.",
      })
    } catch (err) {
      if (err.status === 409) {
        setApplied((s) => new Set(s).add(job.id))
      }
      toast({ tone: 'danger', title: 'Could not apply', description: err.message })
    } finally {
      setApplyingId(null)
    }
  }

  const open = (match) => {
    if (!isMockMode && mode === 'recommended') {
      rlApi
        .recordEvent({
          jobId: match.job.id,
          eventType: 'viewed',
          policy: match.policy || live.data?.recommendationMeta?.engine || 'double_dqn',
          rlScore: match.score ?? null,
        })
        .catch(() => {})
    }
    setDetail({ open: true, match })
  }

  const handleFeedback = (match, eventType) => {
    if (eventType === 'dismissed') {
      setDismissedIds((s) => new Set(s).add(match.job.id))
    }
    if (!isMockMode) {
      rlApi
        .recordEvent({
          jobId: match.job.id,
          eventType,
          policy: match.policy || live.data?.recommendationMeta?.engine || 'double_dqn',
          rlScore: match.score ?? null,
        })
        .catch(() => {})
    }
    if (eventType === 'helpful') {
      toast({ title: 'Feedback saved', description: 'Thanks! We use this to refine future RL rankings.' })
    } else if (eventType === 'dismissed') {
      toast({ title: 'Hidden from recommendations' })
    }
  }

  const locateMe = () => {
    if (!navigator.geolocation) {
      setGpsStatus('denied')
      toast({ tone: 'error', title: 'Location is not available on this device' })
      return
    }
    setGpsStatus('locating')
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const here = { lat: coords.latitude, lng: coords.longitude }
        if (isMockMode && haversineKm(here, mockWorkerProfile.location) > 60) {
          setGpsStatus('granted')
          toast({
            tone: 'info',
            title: "You're outside the demo area",
            description: 'Showing jobs around Jaipur instead.',
          })
          return
        }
        setOrigin({ ...here, label: 'your current location', isDefault: false })
        setGpsStatus('granted')
        if (mode === 'all') setSort('nearest')
        toast({ title: 'Using your GPS location' })
      },
      () => {
        setGpsStatus('denied')
        toast({
          tone: 'error',
          title: 'Location permission denied',
          description: 'Showing jobs near your saved address.',
        })
      },
      { enableHighAccuracy: true, timeout: 8000 },
    )
  }

  const markers = results
    .filter((r) => typeof r.job.location?.lat === 'number' && typeof r.job.location?.lng === 'number')
    .map((r) => ({
      id: r.job.id,
      position: [r.job.location.lat, r.job.location.lng],
      label: formatINR(r.job.wage),
      variant: r.fraud?.level === 'high' ? 'danger' : r.job.urgent ? 'saffron' : 'brand',
      tooltip: r.job.title,
    }))

  return (
    <>
      <PageHeader
        title="Find jobs"
        description={
          mode === 'nearby'
            ? `Jobs within ${radius} km of ${origin.label}.`
            : mode === 'recommended'
              ? 'Personalized matches ranked by your skills, experience, expected wage and location.'
              : 'Search and filter open jobs across skills, wages, job types and locations.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={mode}
              onChange={(nextMode) => {
                setMode(nextMode)
                if (nextMode === 'nearby') setSort('nearest')
                if (nextMode === 'recommended') setSort('match')
              }}
              tabs={[
                { value: 'all', label: 'All jobs', icon: Search },
                { value: 'nearby', label: 'Nearby', icon: Compass },
                { value: 'recommended', label: 'For you', icon: Sparkles },
              ]}
            />
            <Tabs
              value={view}
              onChange={setView}
              tabs={[
                { value: 'list', label: 'List', icon: List },
                { value: 'map', label: 'Map', icon: MapIcon },
              ]}
            />
          </div>
        }
      />

      {mode === 'recommended' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-200 bg-violet-50/70 px-4 py-3 text-sm dark:border-violet-500/25 dark:bg-violet-500/10">
          <div className="flex flex-wrap items-center gap-2.5 text-violet-900 dark:text-violet-100">
            <Sparkles size={18} className="shrink-0 text-violet-600 dark:text-violet-300" />
            <span>
              Ranked for your profile · update your skills, expected wage & shift preferences anytime to improve matches.
            </span>
            {!isMockMode && live.data?.recommendationMeta && (
              <Badge tone={live.data.recommendationMeta.rlUsed ? 'brand' : 'neutral'}>
                {live.data.recommendationMeta.rlUsed
                  ? `Adaptive RL (${live.data.recommendationMeta.engine})`
                  : 'Rule-Based Fallback'}
              </Badge>
            )}
          </div>
          <Button size="xs" variant="outline" to="/worker/profile">
            Edit profile
          </Button>
        </div>
      )}

      {mode === 'nearby' && gpsStatus === 'denied' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-100">
          <span className="flex items-center gap-2">
            <MapPin size={16} className="shrink-0" />
            GPS permission was denied. Showing jobs near {origin.label}. Enable location access in your browser to use live GPS.
          </span>
        </div>
      )}

      <Card className="mb-5 space-y-4 p-3 sm:p-4">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Mason, Sanganer, tile… or tap the mic"
              className="control h-11 pl-10"
              aria-label="Search jobs"
            />
          </div>
          <VoiceSearchButton onTranscript={setQuery} size={44} />
          <Button
            variant={showFilters || activeFilterCount > 0 ? 'secondary' : 'outline'}
            icon={SlidersHorizontal}
            onClick={() => setShowFilters((s) => !s)}
          >
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </Button>
          {mode === 'all' && (
            <div className="hidden w-48 sm:block">
              <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort jobs">
                {Object.entries(SORTS).map(([key, s]) => (
                  <option key={key} value={key}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>

        <div className="-mx-1 no-scrollbar flex gap-2 overflow-x-auto px-1">
          {categories.map((c) => (
            <Chip
              key={c}
              active={category === c}
              onClick={() => setCategory(c)}
              icon={c === 'All' ? Sparkles : undefined}
            >
              {c === 'All' ? 'All categories' : c}
            </Chip>
          ))}
        </div>

        {showFilters && (
          <div className="space-y-4 border-t border-line pt-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Field label="Location / area">
                <Input
                  icon={MapPin}
                  value={locationFilter}
                  onChange={(e) => setLocationFilter(e.target.value)}
                  placeholder="e.g. Malviya Nagar, Jaipur"
                />
              </Field>
              <Field label="Job type">
                <Select value={jobType} onChange={(e) => setJobType(e.target.value)}>
                  <option value="all">All job types</option>
                  {JOB_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Shift">
                <Select value={shiftFilter} onChange={(e) => setShiftFilter(e.target.value)}>
                  {SHIFT_OPTIONS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Min daily wage">
                <Input
                  type="number"
                  min={0}
                  value={minWage}
                  onChange={(e) => setMinWage(e.target.value)}
                  placeholder="e.g. 500"
                  suffix="₹"
                />
              </Field>
              <Field label="Max daily wage">
                <Input
                  type="number"
                  min={0}
                  value={maxWage}
                  onChange={(e) => setMaxWage(e.target.value)}
                  placeholder="e.g. 1200"
                  suffix="₹"
                />
              </Field>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold tracking-wider text-muted uppercase">Filter by skills</span>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                  >
                    <X size={13} /> Clear all filters
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SKILL_FILTERS.map((skill) => (
                  <Chip
                    key={skill}
                    active={selectedSkills.includes(skill)}
                    onClick={() => toggleSkill(skill)}
                    className="h-8 px-3 text-xs"
                  >
                    {skill}
                  </Chip>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line pt-4">
          {mode === 'nearby' && (
            <label className="flex min-w-56 flex-1 items-center gap-3 text-sm font-semibold text-ink sm:max-w-xs">
              <span className="shrink-0">Within {radius} km</span>
              <input
                type="range"
                min={2}
                max={50}
                value={radius}
                onChange={(e) => setRadius(Number(e.target.value))}
                className="w-full"
              />
            </label>
          )}
          <Switch size="sm" checked={verifiedOnly} onChange={setVerifiedOnly} label="Verified employers only" />
          {mode !== 'recommended' && flaggedCount > 0 && (
            <Switch
              size="sm"
              checked={showFlagged}
              onChange={setShowFlagged}
              label={`Show ${flaggedCount} AI-flagged`}
            />
          )}
          <div className="flex items-center gap-2 sm:ml-auto">
            {mode === 'all' && (
              <div className="sm:hidden">
                <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort jobs" className="h-9">
                  {Object.entries(SORTS).map(([key, s]) => (
                    <option key={key} value={key}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <Button
              variant={gpsStatus === 'granted' ? 'secondary' : 'outline'}
              size="sm"
              icon={LocateFixed}
              loading={gpsStatus === 'locating'}
              onClick={locateMe}
            >
              {gpsStatus === 'granted' ? 'GPS active' : 'Use GPS'}
            </Button>
          </div>
        </div>
      </Card>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-2">
          <b className="text-ink">{results.length}</b> jobs found
          {tokens.length > 0 && (
            <>
              {' '}
              for <span className="font-semibold text-ink">“{tokens.join(' ')}”</span>
            </>
          )}
        </p>
        {mode !== 'recommended' && !showFlagged && flaggedCount > 0 && (
          <Badge tone="ai" icon={ShieldAlert} size="md">
            AI hid {flaggedCount} suspicious job{flaggedCount > 1 ? 's' : ''}
          </Badge>
        )}
      </div>

      {!isMockMode && (!profileOriginLoaded || live.loading || live.error) ? (
        <LoadState loading={!profileOriginLoaded || live.loading} error={live.error} onRetry={live.reload} />
      ) : results.length === 0 ? (
        <Card>
          <EmptyState
            icon={SearchX}
            title={mode === 'nearby' ? `No jobs within ${radius} km` : 'No jobs match these filters'}
            description={
              mode === 'nearby'
                ? 'Try increasing the distance radius or switching to All jobs.'
                : 'Try a wider distance, another category or clearing your filters.'
            }
            action={
              <Button variant="outline" onClick={resetFilters}>
                Reset filters
              </Button>
            }
          />
        </Card>
      ) : view === 'list' ? (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {results
            .filter((r) => !dismissedIds.has(r.job.id))
            .map((r) => (
              <JobCard
                key={r.job.id}
                job={r.job}
                match={r}
                applied={applied.has(r.job.id)}
                applying={applyingId === r.job.id}
                onApply={() => apply(r.job)}
                onFeedback={mode === 'recommended' ? (ev) => handleFeedback(r, ev) : undefined}
                onOpen={() => open(r)}
              />
            ))}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Suspense fallback={<div className="h-[420px] animate-pulse rounded-2xl bg-surface-2 lg:h-[600px]" />}>
            <MapView
              className="h-[420px] lg:h-[600px]"
              center={[origin.lat, origin.lng]}
              zoom={11}
              radiusKm={mode === 'nearby' ? radius : undefined}
              me={[origin.lat, origin.lng]}
              markers={markers}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </Suspense>
          <div className="scrollbar-thin space-y-2 lg:max-h-[600px] lg:overflow-y-auto lg:pr-1">
            {results.map((r) => (
              <button
                key={r.job.id}
                type="button"
                onClick={() => (selectedId === r.job.id ? open(r) : setSelectedId(r.job.id))}
                className={cn(
                  'flex w-full items-center gap-3 rounded-2xl border bg-surface p-3 text-left transition',
                  selectedId === r.job.id
                    ? 'border-brand-500 ring-4 ring-brand-500/10'
                    : 'border-line hover:border-line-strong',
                )}
              >
                <CategoryIcon category={r.job.category} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-ink">{r.job.title}</p>
                  <p className="text-xs text-muted">
                    {r.job.area}
                    {typeof r.distance === 'number' ? ` · ${r.distance.toFixed(1)} km` : ''}
                    {r.fraud?.level === 'high'
                      ? ' · flagged'
                      : r.score !== null && r.score !== undefined
                        ? ` · ${r.score}% match`
                        : ''}
                  </p>
                </div>
                <span className="text-sm font-extrabold text-ink">{formatINR(r.job.wage)}</span>
              </button>
            ))}
            <p className="px-1 pt-1 text-xs text-muted">Tap a job to highlight it on the map, tap again for details.</p>
          </div>
        </div>
      )}

      <JobDetail
        open={detail.open}
        job={detail.match?.job}
        match={detail.match}
        applied={detail.match && applied.has(detail.match.job.id)}
        applying={detail.match && applyingId === detail.match.job.id}
        onApply={() => apply(detail.match.job)}
        onMessage={() => navigate('/worker/messages')}
        onClose={() => setDetail((d) => ({ ...d, open: false }))}
      />
    </>
  )
}

// Live panchayat dashboard: registry statistics, idle workers and village events.
import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  ArrowRight,
  Briefcase,
  CalendarDays,
  CalendarPlus,
  Download,
  GraduationCap,
  HardHat,
  Landmark,
  MapPin,
  Search,
  Tent,
  Trash2,
  Users,
} from 'lucide-react'
import ChartCard, { ChartLegend, ChartTooltip } from '@/components/charts/ChartCard'
import {
  SERIES,
  barCursor,
  barProps,
  gridProps,
  hBarProps,
  xAxisProps,
  yAxisProps,
} from '@/components/charts/chartTheme'
import Avatar from '@/components/ui/Avatar'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import Modal from '@/components/ui/Modal'
import StatTile from '@/components/ui/StatTile'
import { useAuth } from '@/context/AuthContext'
import { useLang } from '@/context/LanguageContext'
import { useToast } from '@/context/ToastContext'
import { panchayatApi } from '@/api/panchayat'
import { fieldErrors } from '@/lib/api'
import { downloadCsv } from '@/lib/csv'
import { useResource } from '@/lib/useResource'
import { formatCompact, formatDate, formatINR, formatNumber, greetingKey } from '@/lib/utils'

const EVENT_ICONS = { Camp: Tent, 'Job fair': Briefcase, Training: GraduationCap }
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)

function EventModal({ open, onClose, onCreated }) {
  const toast = useToast()
  const [form, setForm] = useState({ title: 'e-Shram registration camp', kind: 'Camp', date: inDays(7), place: '' })
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const save = async (e) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    try {
      const event = await panchayatApi.createEvent(form)
      toast({ title: `${event.kind} scheduled`, description: `${event.title} · ${formatDate(event.date)}` })
      onCreated(event)
    } catch (err) {
      setErrors(fieldErrors(err))
      toast({ tone: 'error', title: 'Event not saved', description: err.message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Schedule a camp or event"
      description="Shown on your dashboard so ward members can spread the word."
      icon={CalendarPlus}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="event-form" loading={saving} icon={CalendarPlus}>
            Schedule
          </Button>
        </>
      }
    >
      <form id="event-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" required error={errors.title} className="sm:col-span-2">
          <Input value={form.title} onChange={set('title')} maxLength={140} required />
        </Field>
        <Field label="Type" error={errors.kind}>
          <Select value={form.kind} onChange={set('kind')}>
            {Object.keys(EVENT_ICONS).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </Select>
        </Field>
        <Field label="Date" required error={errors.date}>
          <Input type="date" min={inDays(0)} value={form.date} onChange={set('date')} required />
        </Field>
        <Field label="Place" required error={errors.place} className="sm:col-span-2">
          <Input
            value={form.place}
            onChange={set('place')}
            placeholder="e.g. Panchayat Bhawan"
            maxLength={160}
            required
          />
        </Field>
      </form>
    </Modal>
  )
}

export default function LivePanchayatDashboard() {
  const { user } = useAuth()
  const { t } = useLang()
  const toast = useToast()
  const [eventKey, setEventKey] = useState(0)
  const [eventOpen, setEventOpen] = useState(false)
  const overview = useResource(() => panchayatApi.overview(), [])
  const o = overview.data

  if (!o) return <LoadState loading={overview.loading} error={overview.error} onRetry={overview.reload} />

  const { info, stats } = o

  const report = async () => {
    try {
      const members = await panchayatApi.members()
      downloadCsv(
        `${info.name.replace(/\s+/g, '-').toLowerCase()}-${new Date().toISOString().slice(0, 7)}.csv`,
        ['Name', 'Ward', 'Age', 'Gender', 'Skill', 'Status', 'Days idle', 'e-Shram', 'Schemes', 'Worker ID'],
        members.map((m) => [
          m.name,
          m.ward,
          m.age,
          m.gender,
          m.skill,
          m.status,
          m.daysIdle ?? '',
          m.eShram ? 'Yes' : 'No',
          m.schemes.join(' '),
          m.workerCode,
        ]),
      )
      toast({ title: 'Monthly report downloaded', description: `${members.length} workers` })
    } catch (err) {
      toast({ tone: 'error', title: 'Report failed', description: err.message })
    }
  }

  const removeEvent = async (event) => {
    try {
      await panchayatApi.deleteEvent(event.id)
      overview.setData((d) => d && { ...d, events: d.events.filter((e) => e.id !== event.id) })
      toast({ title: 'Event cancelled', description: event.title })
    } catch (err) {
      toast({ tone: 'error', title: 'Could not cancel the event', description: err.message })
    }
  }

  return (
    <div className="space-y-6">
      <section className="relative overflow-hidden rounded-3xl bg-linear-to-br from-emerald-600 via-teal-700 to-brand-900 p-6 text-white sm:p-8">
        <div className="absolute inset-0 [background-image:radial-gradient(white_1.5px,transparent_1.5px)] [background-size:22px_22px] opacity-10" />
        <div className="absolute -right-10 -bottom-16 size-72 rounded-full bg-saffron-400/25 blur-3xl" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="flex items-center gap-1.5 text-sm font-semibold text-white/75">
              <MapPin size={15} /> {info.district} district
            </p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">{info.name}</h1>
            <p className="mt-1 text-white/80">
              {t(greetingKey())}, {info.official.title} {(info.official.name || user.name).split(' ')[0]} ji ·{' '}
              {t('dash.panchayatSub')}
            </p>
            <div className="mt-4 flex flex-wrap gap-2 text-sm">
              <span className="rounded-full bg-white/10 px-3 py-1 ring-1 ring-white/20">
                {formatNumber(stats.registered)} registered workers
              </span>
              <span className="rounded-full bg-white/10 px-3 py-1 ring-1 ring-white/20">
                {stats.linked} on Karya Setu
              </span>
              <span className="rounded-full bg-white/10 px-3 py-1 ring-1 ring-white/20">
                {info.wards} ward{info.wards === 1 ? '' : 's'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="glass" icon={Download} onClick={report}>
              Monthly report
            </Button>
            <Button
              variant="white"
              icon={CalendarPlus}
              onClick={() => {
                setEventKey((k) => k + 1)
                setEventOpen(true)
              }}
            >
              Schedule a camp
            </Button>
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Registered workers"
          value={formatNumber(stats.registered)}
          footer={`${stats.linked} linked to a Worker ID`}
          icon={Users}
          tone="brand"
        />
        <StatTile
          label="Employed now"
          value={formatNumber(stats.employed)}
          footer={`${stats.employedPct}% of registered workers`}
          icon={HardHat}
          tone="success"
        />
        <StatTile
          label="Seeking work"
          value={formatNumber(stats.seeking)}
          footer={`${stats.idle} idle for 30+ days`}
          icon={Search}
          tone="saffron"
        />
        <StatTile
          label="Scheme enrolments"
          value={formatNumber(stats.enrolments)}
          footer={`${stats.noEShram} without e-Shram`}
          icon={Landmark}
          tone="violet"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <ChartCard
          className="lg:col-span-2"
          title="Employment by ward"
          subtitle="Registered workers, now"
          legend={
            <ChartLegend
              items={[
                { label: 'Employed', color: SERIES[0] },
                { label: 'Seeking work', color: SERIES[1] },
              ]}
            />
          }
          table={{
            columns: [
              { key: 'ward', label: 'Ward' },
              { key: 'employed', label: 'Employed', align: 'right' },
              { key: 'seeking', label: 'Seeking work', align: 'right' },
            ],
            rows: o.wardEmployment,
          }}
        >
          <ResponsiveContainer>
            <BarChart data={o.wardEmployment} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="ward" {...xAxisProps} tickFormatter={(v) => v.replace('Ward ', 'W')} />
              <YAxis {...yAxisProps} width={36} allowDecimals={false} />
              <Tooltip content={<ChartTooltip />} cursor={barCursor} />
              <Bar
                dataKey="employed"
                name="Employed"
                stackId="w"
                fill={SERIES[0]}
                maxBarSize={28}
                stroke="var(--surface)"
                strokeWidth={2}
              />
              <Bar
                dataKey="seeking"
                name="Seeking work"
                stackId="w"
                fill={SERIES[1]}
                maxBarSize={28}
                radius={[4, 4, 0, 0]}
                stroke="var(--surface)"
                strokeWidth={2}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Person-days of work"
          subtitle="From wage records of linked workers"
          table={{
            columns: [
              { key: 'month', label: 'Month' },
              { key: 'days', label: 'Person-days', align: 'right', format: formatNumber },
            ],
            rows: o.personDays,
          }}
        >
          <ResponsiveContainer>
            <BarChart data={o.personDays} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="month" {...xAxisProps} />
              <YAxis {...yAxisProps} width={36} tickFormatter={formatCompact} />
              <Tooltip content={<ChartTooltip />} cursor={barCursor} />
              <Bar dataKey="days" name="Person-days" fill={SERIES[0]} {...barProps} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <CardHeader
            title="Needs attention"
            subtitle="No work for 30+ days. Match them with jobs or schemes."
            action={
              <Button variant="ghost" size="sm" iconRight={ArrowRight} to="/panchayat/workers">
                All workers
              </Button>
            }
          />
          {o.idle.length === 0 ? (
            <p className="mt-4 text-sm text-muted">Nobody has been without work for 30 days or more.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {o.idle.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Avatar name={w.name} size={38} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-ink">{w.name}</p>
                    <p className="text-xs text-muted">
                      Ward {w.ward} · {w.skill} · {w.age} yrs
                    </p>
                  </div>
                  <Badge tone="danger">{w.daysIdle} days idle</Badge>
                  {!w.eShram && <Badge tone="warning">No e-Shram</Badge>}
                  <Button size="sm" variant="outline" to={`/panchayat/workers?q=${encodeURIComponent(w.name)}`}>
                    Schemes
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-line pt-4 sm:grid-cols-3">
            {[
              ['Wages paid · 6 mo', formatINR(stats.wagesPaid6Months)],
              ['Open complaints', stats.complaintsActive],
              ['Complaints resolved', stats.complaintsResolved],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-surface-2 p-3">
                <p className="text-xs font-semibold text-muted">{label}</p>
                <p className="mt-0.5 text-lg font-extrabold text-ink">{value}</p>
              </div>
            ))}
          </div>
        </Card>

        <div className="space-y-6">
          <ChartCard
            title="Local skills"
            subtitle="Registered workers by primary skill"
            height={230}
            table={{
              columns: [
                { key: 'skill', label: 'Skill' },
                { key: 'workers', label: 'Workers', align: 'right' },
              ],
              rows: o.localSkills,
            }}
          >
            <ResponsiveContainer>
              <BarChart
                data={o.localSkills}
                layout="vertical"
                margin={{ top: 0, right: 12, left: 0, bottom: 0 }}
                barCategoryGap={4}
              >
                <CartesianGrid {...gridProps} horizontal={false} vertical />
                <XAxis type="number" {...xAxisProps} allowDecimals={false} />
                <YAxis type="category" dataKey="skill" {...yAxisProps} width={96} />
                <Tooltip content={<ChartTooltip />} cursor={barCursor} />
                <Bar dataKey="workers" name="Workers" fill={SERIES[0]} {...hBarProps} />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>

          <Card className="p-5">
            <CardHeader title="Upcoming" icon={CalendarDays} />
            {o.events.length === 0 ? (
              <p className="mt-4 text-sm text-muted">No camps or events scheduled.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {o.events.map((e) => {
                  const Icon = EVENT_ICONS[e.kind] ?? Tent
                  return (
                    <li key={e.id} className="group flex gap-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300">
                        <Icon size={18} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-ink">{e.title}</p>
                        <p className="text-xs text-muted">
                          {formatDate(e.date, { weekday: 'short', day: 'numeric', month: 'short' })} · {e.place}
                        </p>
                      </div>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Cancel ${e.title}`}
                        onClick={() => removeEvent(e)}
                      >
                        <Trash2 size={15} />
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <EventModal
        key={eventKey}
        open={eventOpen}
        onClose={() => setEventOpen(false)}
        onCreated={(event) => {
          setEventOpen(false)
          overview.setData(
            (d) =>
              d && {
                ...d,
                events: [...d.events, event].sort((a, b) => new Date(a.date) - new Date(b.date)).slice(0, 5),
              },
          )
        }}
      />
    </div>
  )
}

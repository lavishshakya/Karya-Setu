// Live village worker registry: add, edit, link to Worker IDs and enrol in schemes.
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  BadgeCheck,
  CircleCheck,
  CircleX,
  Landmark,
  Link2,
  Pencil,
  Search,
  Send,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react'
import Avatar from '@/components/ui/Avatar'
import Badge, { StatusBadge } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input, Select, Switch } from '@/components/ui/Field'
import LoadState from '@/components/ui/LoadState'
import { EmptyState, PageHeader } from '@/components/ui/Misc'
import Modal from '@/components/ui/Modal'
import Tabs from '@/components/ui/Tabs'
import { useToast } from '@/context/ToastContext'
import { panchayatApi } from '@/api/panchayat'
import { JOB_CATEGORIES } from '@/data/jobs'
import { schemes as schemeCatalog } from '@/data/panchayat'
import { fieldErrors } from '@/lib/api'
import { useDebouncedValue, useResource } from '@/lib/useResource'
import { cn } from '@/lib/utils'

const schemeName = (id) => schemeCatalog.find((s) => s.id === id)?.short ?? id
const SKILLS = [...new Set([...JOB_CATEGORIES, 'Farm worker', 'Tailor', 'Driver'])]

const blankMember = () => ({
  name: '',
  age: '30',
  gender: 'Female',
  ward: '1',
  skill: 'Farm worker',
  phone: '',
  income: '0',
  eShram: false,
  status: 'seeking',
  workerCode: '',
})

function MemberModal({ open, member, onClose, onSaved }) {
  const toast = useToast()
  const [form, setForm] = useState(() =>
    member
      ? {
          name: member.name,
          age: String(member.age),
          gender: member.gender,
          ward: String(member.ward),
          skill: member.skill,
          phone: member.phone,
          income: String(member.income),
          eShram: member.eShram,
          status: member.status,
          workerCode: member.workerCode,
        }
      : blankMember(),
  )
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const save = async (e) => {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    const body = {
      name: form.name.trim(),
      age: Number(form.age),
      gender: form.gender,
      ward: Number(form.ward),
      skill: form.skill,
      phone: form.phone.trim(),
      income: Number(form.income) || 0,
      eShram: form.eShram,
      status: form.status,
      workerCode: form.workerCode.trim(),
    }
    try {
      const saved = member ? await panchayatApi.updateMember(member.id, body) : await panchayatApi.createMember(body)
      toast({ title: member ? `${saved.name} updated` : `${saved.name} added to the registry` })
      onSaved(saved)
    } catch (err) {
      setErrors(fieldErrors(err))
      toast({ tone: 'error', title: 'Not saved', description: err.message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={member ? `Edit ${member.name}` : 'Add a village worker'}
      description="Workers not yet on Karya Setu can be added too. Link a Worker ID once they register."
      icon={member ? Pencil : UserPlus}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="member-form" loading={saving} icon={CircleCheck}>
            {member ? 'Save changes' : 'Add worker'}
          </Button>
        </>
      }
    >
      <form id="member-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" required error={errors.name} className="sm:col-span-2">
          <Input value={form.name} onChange={set('name')} maxLength={120} required />
        </Field>
        <Field label="Age" required error={errors.age}>
          <Input type="number" min="14" max="100" value={form.age} onChange={set('age')} required />
        </Field>
        <Field label="Gender" error={errors.gender}>
          <Select value={form.gender} onChange={set('gender')}>
            {['Female', 'Male', 'Other'].map((g) => (
              <option key={g}>{g}</option>
            ))}
          </Select>
        </Field>
        <Field label="Ward" required error={errors.ward}>
          <Input type="number" min="1" max="50" value={form.ward} onChange={set('ward')} required />
        </Field>
        <Field label="Main work" error={errors.skill}>
          <Select value={form.skill} onChange={set('skill')}>
            {SKILLS.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
        <Field label="Monthly income" error={errors.income}>
          <Input type="number" min="0" value={form.income} onChange={set('income')} suffix="₹" />
        </Field>
        <Field label="Work status" error={errors.status}>
          <Select value={form.status} onChange={set('status')}>
            <option value="seeking">Seeking work</option>
            <option value="employed">Employed</option>
          </Select>
        </Field>
        <Field label="Mobile (optional)" error={errors.phone}>
          <Input type="tel" value={form.phone} onChange={set('phone')} placeholder="98290 41212" maxLength={24} />
        </Field>
        <Field
          label="Karya Setu Worker ID (optional)"
          error={errors.workerCode}
          hint="Links wage records and complaints"
        >
          <Input value={form.workerCode} onChange={set('workerCode')} placeholder="KS-RJ-2026-000000" maxLength={64} />
        </Field>
        <div className="sm:col-span-2">
          <Switch
            checked={form.eShram}
            onChange={(v) => setForm((f) => ({ ...f, eShram: v }))}
            label="Has an e-Shram card"
            size="sm"
          />
        </div>
      </form>
    </Modal>
  )
}

function SchemesModal({ member, onClose, onChanged }) {
  const toast = useToast()
  const eligibility = useResource(
    () => (member ? panchayatApi.eligibility(member.id) : Promise.resolve(null)),
    [member?.id],
  )
  const [busy, setBusy] = useState(null)
  const schemes = eligibility.data ?? []

  const toggle = async (scheme) => {
    setBusy(scheme.id)
    try {
      const updated = scheme.enrolled
        ? await panchayatApi.unenrol(member.id, scheme.id)
        : await panchayatApi.enrol(member.id, scheme.id)
      onChanged(updated)
      eligibility.setData((list) => list.map((s) => (s.id === scheme.id ? { ...s, enrolled: !s.enrolled } : s)))
      toast({
        title: scheme.enrolled
          ? `${member.name} removed from ${scheme.short}`
          : `${member.name} enrolled in ${scheme.short}`,
      })
    } catch (err) {
      toast({ tone: 'error', title: 'Not updated', description: err.message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal
      open={Boolean(member)}
      onClose={onClose}
      title={member && `Schemes for ${member.name}`}
      description={member && `${member.age} yrs · ${member.skill} · ~₹${member.income.toLocaleString('en-IN')}/month`}
      icon={Landmark}
    >
      {!eligibility.data ? (
        <LoadState loading={eligibility.loading} error={eligibility.error} onRetry={eligibility.reload} compact />
      ) : (
        <ul className="space-y-2.5">
          {[...schemes]
            .sort((a, b) => Number(b.eligible) - Number(a.eligible) || Number(b.enrolled) - Number(a.enrolled))
            .map((s) => (
              <li
                key={s.id}
                className={cn(
                  'flex items-center gap-3 rounded-2xl border border-line p-3',
                  !s.eligible && !s.enrolled && 'opacity-60',
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-ink">{s.short}</p>
                  <p className="truncate text-xs text-muted">{s.eligible ? s.benefit : s.reasons.join(' · ')}</p>
                </div>
                {s.enrolled ? (
                  <div className="flex items-center gap-1.5">
                    <Badge tone="success" icon={CircleCheck}>
                      Enrolled
                    </Badge>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove from ${s.short}`}
                      disabled={busy === s.id}
                      onClick={() => toggle(s)}
                    >
                      <CircleX size={15} />
                    </Button>
                  </div>
                ) : s.eligible ? (
                  <Button size="sm" icon={Send} loading={busy === s.id} onClick={() => toggle(s)}>
                    Enrol
                  </Button>
                ) : (
                  <Badge tone="neutral">Not eligible</Badge>
                )}
              </li>
            ))}
        </ul>
      )}
    </Modal>
  )
}

export default function LiveVillageWorkers() {
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const [status, setStatus] = useState('all')
  const [ward, setWard] = useState('all')
  const [noEShram, setNoEShram] = useState(false)
  const [editing, setEditing] = useState(undefined) // undefined = closed, null = new, object = edit
  const [formKey, setFormKey] = useState(0)
  const [checking, setChecking] = useState(null)
  const [removing, setRemoving] = useState(null)
  const search = useDebouncedValue(query)

  const all = useResource(() => panchayatApi.members(), [])
  const list = useResource(
    () => panchayatApi.members({ status, ward, noEShram: noEShram ? 'true' : undefined, q: search }),
    [status, ward, noEShram, search],
  )
  const rows = list.data ?? []
  const everyone = all.data ?? []
  const wards = [...new Set(everyone.map((m) => m.ward))].sort((a, b) => a - b)

  const refresh = () => {
    list.reload()
    all.reload()
  }
  const replace = (m) => {
    list.setData((d) => d?.map((x) => (x.id === m.id ? m : x)))
    all.setData((d) => d?.map((x) => (x.id === m.id ? m : x)))
    setChecking((c) => (c?.id === m.id ? m : c))
  }
  const openForm = (member) => {
    setFormKey((k) => k + 1)
    setEditing(member)
  }

  const remove = async () => {
    try {
      await panchayatApi.deleteMember(removing.id)
      toast({ title: `${removing.name} removed from the registry` })
      setRemoving(null)
      refresh()
    } catch (err) {
      toast({ tone: 'error', title: 'Not removed', description: err.message })
    }
  }

  return (
    <>
      <PageHeader
        title="Village workers"
        description="Everyone registered from your panchayat, their work status and the welfare schemes they're part of."
        actions={
          <Button icon={UserPlus} onClick={() => openForm(null)}>
            Add worker
          </Button>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ['Registered', everyone.length, Users, 'text-brand-600'],
          ['Employed', everyone.filter((w) => w.status === 'employed').length, CircleCheck, 'text-emerald-600'],
          ['Seeking work', everyone.filter((w) => w.status === 'seeking').length, Search, 'text-amber-600'],
          ['No e-Shram card', everyone.filter((w) => !w.eShram).length, CircleX, 'text-rose-600'],
        ].map(([label, value, Icon, color]) => (
          <Card key={label} className="flex items-center gap-3 p-4">
            <Icon size={22} className={color} />
            <div>
              <p className="text-2xl font-extrabold text-ink">{value}</p>
              <p className="text-xs font-semibold text-muted">{label}</p>
            </div>
          </Card>
        ))}
      </div>

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
        <Tabs
          value={status}
          onChange={setStatus}
          tabs={[
            { value: 'all', label: 'All' },
            { value: 'employed', label: 'Employed' },
            { value: 'seeking', label: 'Seeking work' },
          ]}
        />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center lg:ml-auto">
          <Switch size="sm" checked={noEShram} onChange={setNoEShram} label="Only without e-Shram" />
          <div className="sm:w-36">
            <Select value={ward} onChange={(e) => setWard(e.target.value)} aria-label="Ward">
              <option value="all">All wards</option>
              {wards.map((w) => (
                <option key={w} value={String(w)}>
                  Ward {w}
                </option>
              ))}
            </Select>
          </div>
          <div className="sm:w-60">
            <Input
              icon={Search}
              value={query}
              onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })}
              placeholder="Name, skill or Worker ID"
              aria-label="Search workers"
            />
          </div>
        </div>
      </div>

      <Card className="overflow-hidden">
        {list.error ? (
          <LoadState error={list.error} onRetry={list.reload} className="m-5" />
        ) : list.loading && !list.data ? (
          <LoadState loading compact />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title={everyone.length ? 'No workers match these filters' : 'Your registry is empty'}
            action={
              !everyone.length && (
                <Button icon={UserPlus} onClick={() => openForm(null)}>
                  Add the first worker
                </Button>
              )
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base min-w-[900px]">
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Ward</th>
                  <th>Skill</th>
                  <th>Status</th>
                  <th>e-Shram</th>
                  <th>Schemes</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <Avatar name={w.name} size={34} verified={w.linked} />
                        <div>
                          <p className="font-semibold text-ink">{w.name}</p>
                          <p className="flex items-center gap-1 text-xs text-muted">
                            {w.gender}, {w.age} yrs
                            {w.linked && (
                              <span className="inline-flex items-center gap-0.5 text-brand-600">
                                · <Link2 size={11} /> {w.workerCode}
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="text-ink-2">{w.ward}</td>
                    <td className="text-ink-2">{w.skill}</td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={w.status} />
                        {w.daysIdle > 0 && (
                          <span
                            className={cn('text-xs font-semibold', w.daysIdle >= 30 ? 'text-rose-600' : 'text-muted')}
                          >
                            {w.daysIdle} days idle
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      {w.eShram ? (
                        <Badge tone="success" icon={BadgeCheck}>
                          Registered
                        </Badge>
                      ) : (
                        <Badge tone="danger" icon={CircleX}>
                          Missing
                        </Badge>
                      )}
                    </td>
                    <td>
                      <div className="flex max-w-56 flex-wrap gap-1">
                        {w.schemes.length ? (
                          w.schemes.map((id) => (
                            <span
                              key={id}
                              className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold text-ink-2"
                            >
                              {schemeName(id)}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-muted">None yet</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="outline" icon={Landmark} onClick={() => setChecking(w)}>
                          Schemes
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Edit ${w.name}`}
                          onClick={() => openForm(w)}
                        >
                          <Pencil size={15} />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove ${w.name}`}
                          onClick={() => setRemoving(w)}
                        >
                          <Trash2 size={15} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <MemberModal
        key={formKey}
        open={editing !== undefined}
        member={editing}
        onClose={() => setEditing(undefined)}
        onSaved={(saved) => {
          setEditing(undefined)
          if (editing) replace(saved)
          else refresh()
        }}
      />

      <SchemesModal member={checking} onClose={() => setChecking(null)} onChanged={replace} />

      <Modal
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={removing && `Remove ${removing.name}?`}
        description="Removes them from your village registry and their scheme enrolment records here. Their Karya Setu account, if any, is not affected."
        icon={Trash2}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              Keep
            </Button>
            <Button variant="danger" icon={Trash2} onClick={remove}>
              Remove
            </Button>
          </>
        }
      />
    </>
  )
}

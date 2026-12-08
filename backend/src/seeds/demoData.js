// Demo payments, complaints, verification queue and village registry for local development.
// Idempotent: each section is skipped when its collection already has data.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { ActivityLog } from '../models/ActivityLog.js'
import { Complaint, SLA_HOURS } from '../models/Complaint.js'
import { nextSequence } from '../models/Counter.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { PanchayatEvent } from '../models/PanchayatEvent.js'
import { PanchayatMember } from '../models/PanchayatMember.js'
import { DEFAULT_DUE_DAYS, Payment } from '../models/Payment.js'
import { User } from '../models/User.js'
import { VerificationDocument } from '../models/VerificationDocument.js'
import { WorkerProfile } from '../models/WorkerProfile.js'

const DAY = 24 * 3600 * 1000
const HOUR = 3600 * 1000
const daysAgo = (n) => new Date(Date.now() - n * DAY)
const atMidnight = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))

// Smallest valid PNG signature + IHDR header, enough to pass the magic-byte check.
const DEMO_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])

async function ensureWorker({ name, phone, workerId, skill, experience, district = 'Jaipur', password, config, verified = false }) {
  let user = await User.findOne({ phone })
  if (!user) {
    user = await User.create({
      name,
      phone,
      passwordHash: await bcrypt.hash(password, config.bcryptCost),
      role: 'worker',
      status: 'active',
      phoneVerified: true,
      verified,
      district,
    })
    await WorkerProfile.create({
      userId: user._id,
      workerId,
      primarySkill: skill,
      skills: [{ name: skill, level: 70 }],
      experience,
      district,
      verification: { phone: true, aadhaar: verified, skills: false, bank: verified, police: 'none' },
    })
  }
  return user
}

async function ensureEmployer({ name, phone, company, password, config, verified = false }) {
  let user = await User.findOne({ phone })
  if (!user) {
    user = await User.create({
      name,
      phone,
      passwordHash: await bcrypt.hash(password, config.bcryptCost),
      role: 'employer',
      contractor: true,
      status: 'active',
      phoneVerified: true,
      verified,
      district: 'Jaipur',
    })
    await EmployerProfile.create({ userId: user._id, company, contractor: true, district: 'Jaipur', verified })
  }
  return user
}

/** Weekly wage record ending `weeksAgo` weeks back. */
async function createWeeklyPayment({ employer, employerName, worker, workerCode, weeksAgo, days, rate, deductions = 0, status, method = 'UPI', paidLateBy = 0, jobTitle }) {
  const periodEnd = atMidnight(daysAgo(weeksAgo * 7 + 1))
  const periodStart = new Date(periodEnd.getTime() - 5 * DAY)
  const dueDate = new Date(periodEnd.getTime() + DEFAULT_DUE_DAYS * DAY)
  const paidAt = status === 'paid' ? new Date(periodEnd.getTime() + (2 + paidLateBy) * DAY) : null
  const history = [{ status: 'pending', at: new Date(periodEnd.getTime() + HOUR), byId: employer._id, byRole: 'employer', note: 'Wage record created' }]
  if (status === 'processing') history.push({ status: 'processing', at: new Date(periodEnd.getTime() + DAY), byId: employer._id, byRole: 'employer' })
  if (status === 'paid') history.push({ status: 'paid', at: paidAt, byId: employer._id, byRole: 'employer' })

  const seq = await nextSequence('payment', 10000)
  return Payment.create({
    ref: `PAY-${seq}`,
    employerId: employer._id,
    workerId: worker._id,
    employerName,
    workerName: worker.name,
    workerCode,
    district: 'Jaipur',
    jobTitle,
    periodStart,
    periodEnd,
    days,
    rate,
    deductions,
    method,
    reference: status === 'paid' && method !== 'Cash' ? `UTR${400000 + seq}` : '',
    status,
    dueDate,
    paidAt,
    statusHistory: history,
  })
}

export async function seedDemoData({ config, users, password }) {
  const summary = []
  const { worker: ramesh, employer: sharma, admin } = users

  const suresh = await ensureWorker({ name: 'Suresh Bairwa', phone: '+919784500120', workerId: 'KS-RJ-2026-007731', skill: 'Helper', experience: 3, password, config })
  const sunita = await ensureWorker({ name: 'Sunita Devi', phone: '+919784500121', workerId: 'KS-RJ-2026-005108', skill: 'Painter', experience: 6, password, config, verified: true })
  const balaji = await ensureEmployer({ name: 'Vikram Agarwal', phone: '+919414022900', company: 'Shree Balaji Builders', password, config })

  // ---- Payments -----------------------------------------------------------------------------
  let disputedPayment = null
  if (!(await Payment.exists({}))) {
    const sharmaName = 'Sharma Constructions'
    const job = 'Mason, G+3 residential building'
    for (let week = 24; week >= 2; week -= 2) {
      await createWeeklyPayment({
        employer: sharma, employerName: sharmaName, worker: ramesh, workerCode: 'KS-RJ-2026-004512',
        weeksAgo: week, days: week % 6 === 0 ? 5.5 : 6, rate: week > 12 ? 760 : 800,
        deductions: week === 8 ? 500 : 0, status: 'paid', paidLateBy: week === 14 ? 6 : 0,
        method: week === 10 ? 'Cash' : 'UPI', jobTitle: job,
      })
    }
    await createWeeklyPayment({ employer: sharma, employerName: sharmaName, worker: ramesh, workerCode: 'KS-RJ-2026-004512', weeksAgo: 0, days: 4, rate: 800, status: 'pending', jobTitle: job })
    await createWeeklyPayment({ employer: sharma, employerName: sharmaName, worker: suresh, workerCode: 'KS-RJ-2026-007731', weeksAgo: 0, days: 6, rate: 480, deductions: 1000, status: 'pending', jobTitle: 'Helper, Sanganer site' })
    await createWeeklyPayment({ employer: sharma, employerName: sharmaName, worker: sunita, workerCode: 'KS-RJ-2026-005108', weeksAgo: 0, days: 5, rate: 700, status: 'processing', jobTitle: 'Painter, Malviya Nagar villa' })
    await createWeeklyPayment({ employer: sharma, employerName: sharmaName, worker: sunita, workerCode: 'KS-RJ-2026-005108', weeksAgo: 1, days: 6, rate: 700, status: 'paid', jobTitle: 'Painter, Malviya Nagar villa' })
    disputedPayment = await createWeeklyPayment({ employer: balaji, employerName: 'Shree Balaji Builders', worker: ramesh, workerCode: 'KS-RJ-2026-004512', weeksAgo: 3, days: 6, rate: 820, status: 'pending', method: 'Bank', jobTitle: 'Mason, Jagatpura tower' })
    summary.push(`${await Payment.countDocuments()} payments`)
  }

  // ---- Complaints ---------------------------------------------------------------------------
  if (!(await Complaint.exists({}))) {
    const make = async (data, ageDays) => {
      const seq = await nextSequence('complaint', 1000)
      const createdAt = daysAgo(ageDays)
      return Complaint.create({
        ref: `KS-C-${seq}`,
        slaDueAt: new Date(createdAt.getTime() + SLA_HOURS * HOUR),
        district: 'Jaipur',
        createdAt,
        ...data,
      })
    }

    if (disputedPayment) {
      const c = await make(
        {
          complainantId: ramesh._id, complainantRole: 'worker', complainantName: ramesh.name,
          category: 'Payment not received', title: 'Payment pending for 6 days of work',
          description: 'Worked 6 days at the Jagatpura tower site. The contractor said wages would come by bank transfer but nothing has arrived.',
          against: 'Shree Balaji Builders', againstUserId: balaji._id, paymentId: disputedPayment._id,
          amount: disputedPayment.net, priority: 'high', status: 'in-review', assignedTo: admin._id,
          timeline: [
            { type: 'created', label: 'Complaint submitted', status: 'open', at: daysAgo(4), byId: ramesh._id, byRole: 'worker' },
            { type: 'status', label: 'Under review by a labour facilitator', status: 'in-review', at: daysAgo(3), byId: admin._id, byRole: 'admin' },
            { type: 'comment', label: 'Internal case note', note: 'Employer claims cash payment; asked for proof.', at: daysAgo(3), byId: admin._id, byRole: 'admin', internal: true },
          ],
        },
        4,
      )
      disputedPayment.status = 'disputed'
      disputedPayment.complaintId = c._id
      disputedPayment.statusHistory.push({ status: 'disputed', at: daysAgo(4), byId: ramesh._id, byRole: 'worker', note: `Complaint ${c.ref} filed` })
      await disputedPayment.save()
    }

    await make(
      {
        complainantId: sharma._id, complainantRole: 'employer', complainantName: 'Sharma Constructions',
        category: 'Worker no-show', title: 'Worker absent after taking advance',
        description: 'Gave a ₹1,000 advance on Monday; the worker has not come to the Sanganer site since.',
        against: 'Suresh Bairwa (KS-RJ-2026-007731)', againstUserId: suresh._id, amount: 1000, priority: 'medium', status: 'open',
        timeline: [{ type: 'created', label: 'Complaint submitted', status: 'open', at: daysAgo(1), byId: sharma._id, byRole: 'employer' }],
      },
      1,
    )

    await make(
      {
        complainantId: sunita._id, complainantRole: 'worker', complainantName: sunita.name,
        category: 'Unsafe working conditions', title: 'No drinking water or shade on the site',
        description: 'There is no drinking water or shade at the Jagatpura site during the afternoon shift.',
        against: 'Shree Balaji Builders', againstUserId: balaji._id, priority: 'high', status: 'escalated', assignedTo: admin._id,
        timeline: [
          { type: 'created', label: 'Complaint submitted', status: 'open', at: daysAgo(6), byId: sunita._id, byRole: 'worker' },
          { type: 'status', label: 'Escalated to the labour department', status: 'escalated', note: 'District labour office to inspect.', at: daysAgo(5), byId: admin._id, byRole: 'admin' },
        ],
      },
      6,
    )

    await make(
      {
        complainantId: ramesh._id, complainantRole: 'worker', complainantName: ramesh.name,
        category: 'Wage lower than agreed', title: 'Overtime not paid for 2 weeks',
        description: 'Overtime hours for two weeks were not included in the wage payment.',
        against: 'Sharma Constructions', againstUserId: sharma._id, amount: 2600, priority: 'medium', status: 'resolved', assignedTo: admin._id,
        resolution: { outcome: 'Paid in full', note: 'Employer paid ₹2,600 via UPI on day 3; worker confirmed.', at: daysAgo(18), byId: admin._id },
        resolvedAt: daysAgo(18),
        timeline: [
          { type: 'created', label: 'Complaint submitted', status: 'open', at: daysAgo(21), byId: ramesh._id, byRole: 'worker' },
          { type: 'response', label: 'Response from the other party', note: 'Overtime sheet missed; paying now.', at: daysAgo(19), byId: sharma._id, byRole: 'employer' },
          { type: 'status', label: 'Resolved: Paid in full', status: 'resolved', note: 'Employer paid ₹2,600 via UPI on day 3; worker confirmed.', at: daysAgo(18), byId: admin._id, byRole: 'admin' },
        ],
      },
      21,
    )
    summary.push(`${await Complaint.countDocuments()} complaints`)
  }

  // ---- Verification queue -------------------------------------------------------------------
  if (!(await VerificationDocument.exists({}))) {
    await fs.mkdir(config.uploadDir, { recursive: true })
    const pending = [
      { owner: suresh, ownerRole: 'worker', docType: 'aadhaar_kyc', name: 'aadhaar-suresh.png', ago: 9 },
      { owner: balaji, ownerRole: 'employer', docType: 'gstin', name: 'gst-certificate.png', ago: 5 },
      { owner: sharma, ownerRole: 'employer', docType: 'labour_licence', name: 'labour-licence.png', ago: 2 },
    ]
    for (const d of pending) {
      const storageKey = `${crypto.randomUUID()}.png`
      await fs.writeFile(path.join(config.uploadDir, storageKey), DEMO_PNG)
      await VerificationDocument.create({
        ownerId: d.owner._id,
        ownerRole: d.ownerRole,
        docType: d.docType,
        originalName: d.name,
        mimeType: 'image/png',
        size: DEMO_PNG.length,
        storageKey,
        sha256: crypto.createHash('sha256').update(DEMO_PNG).digest('hex'),
        status: 'pending',
        createdAt: new Date(Date.now() - d.ago * HOUR),
      })
    }
    await EmployerProfile.updateOne({ userId: sharma._id }, { $set: { 'verification.licence': 'pending' } })
    summary.push(`${pending.length} pending verification documents`)
  }

  // ---- Village registry & events -----------------------------------------------------------
  const { panchayat } = users
  const jurisdiction = { panchayat: panchayat.panchayat, district: panchayat.district }
  if (jurisdiction.panchayat && !(await PanchayatMember.exists(jurisdiction))) {
    const villagers = [
      { name: 'Ramesh Kumar', age: 34, gender: 'Male', ward: 6, skill: 'Mason', monthlyIncome: 17000, eShram: true, workStatus: 'employed', enrolments: ['eshram', 'pmsby', 'bocw'], link: ramesh, workerCode: 'KS-RJ-2026-004512' },
      { name: 'Suresh Bairwa', age: 23, gender: 'Male', ward: 2, skill: 'Helper', monthlyIncome: 8000, eShram: false, workStatus: 'employed', enrolments: [], link: suresh, workerCode: 'KS-RJ-2026-007731' },
      { name: 'Kamla Devi', age: 46, gender: 'Female', ward: 4, skill: 'Farm worker', monthlyIncome: 6000, eShram: true, workStatus: 'seeking', lastWorked: 41, enrolments: ['eshram', 'mgnrega'] },
      { name: 'Hemraj Saini', age: 29, gender: 'Male', ward: 2, skill: 'Helper', monthlyIncome: 7500, eShram: false, workStatus: 'seeking', lastWorked: 36, enrolments: [] },
      { name: 'Rekha Meena', age: 24, gender: 'Female', ward: 7, skill: 'Tailor', monthlyIncome: 5000, eShram: false, workStatus: 'seeking', lastWorked: 33, enrolments: ['pmjjby'] },
      { name: 'Bhanwar Lal', age: 52, gender: 'Male', ward: 4, skill: 'Farm worker', monthlyIncome: 9000, eShram: true, workStatus: 'employed', enrolments: ['eshram', 'mgnrega', 'pmjay'] },
      { name: 'Pinky Kanwar', age: 21, gender: 'Female', ward: 1, skill: 'Painter', monthlyIncome: 4000, eShram: false, workStatus: 'seeking', lastWorked: 12, enrolments: [] },
      { name: 'Gopal Prajapat', age: 38, gender: 'Male', ward: 5, skill: 'Carpenter', monthlyIncome: 14000, eShram: true, workStatus: 'employed', enrolments: ['eshram', 'vishwakarma'] },
      { name: 'Santosh Bai', age: 57, gender: 'Female', ward: 3, skill: 'Farm worker', monthlyIncome: 3500, eShram: true, workStatus: 'seeking', lastWorked: 58, enrolments: ['eshram'] },
      { name: 'Mahesh Gurjar', age: 31, gender: 'Male', ward: 8, skill: 'Driver', monthlyIncome: 12000, eShram: false, workStatus: 'employed', enrolments: ['pmsby'] },
    ]
    for (const v of villagers) {
      await PanchayatMember.create({
        ...jurisdiction,
        name: v.name,
        age: v.age,
        gender: v.gender,
        ward: v.ward,
        skill: v.skill,
        monthlyIncome: v.monthlyIncome,
        eShram: v.eShram,
        workStatus: v.workStatus,
        lastWorkedAt: v.lastWorked ? daysAgo(v.lastWorked) : null,
        enrolments: v.enrolments.map((schemeId) => ({ schemeId, enrolledAt: daysAgo(60), byId: panchayat._id })),
        workerCode: v.workerCode ?? '',
        linkedUserId: v.link?._id ?? null,
        createdBy: panchayat._id,
      })
    }
    const inDays = (n) => atMidnight(new Date(Date.now() + n * DAY))
    await PanchayatEvent.insertMany([
      { ...jurisdiction, title: 'e-Shram registration camp', kind: 'Camp', date: inDays(6), place: 'Panchayat Bhawan, Rampura', createdBy: panchayat._id },
      { ...jurisdiction, title: 'Rozgar Mela with local employers', kind: 'Job fair', date: inDays(11), place: 'Govt. Sr. Sec. School ground', createdBy: panchayat._id },
      { ...jurisdiction, title: 'PMKVY tiling batch admissions', kind: 'Training', date: inDays(15), place: 'PMKVY Centre, Sanganer', createdBy: panchayat._id },
    ])
    summary.push(`${villagers.length} village registry entries, 3 events`)
  }

  if (!(await ActivityLog.exists({}))) {
    await ActivityLog.insertMany([
      { type: 'verify', action: 'document.approved', text: 'GSTIN certificate for Sharma Constructions approved', actorId: admin._id, actorRole: 'admin', createdAt: daysAgo(3) },
      { type: 'dispute', action: 'complaint.in-review', text: 'Payment complaint against Shree Balaji Builders moved to in-review', actorId: admin._id, actorRole: 'admin', createdAt: daysAgo(3) },
      { type: 'payment', action: 'payment.paid', text: 'Sharma Constructions paid this week’s wages via UPI', actorRole: 'employer', createdAt: daysAgo(1) },
    ])
  }

  return {
    summary,
    extraAccounts: [
      ['Worker', 'Suresh Bairwa', '+919784500120'],
      ['Worker', 'Sunita Devi', '+919784500121'],
      ['Employer', 'Shree Balaji Builders', '+919414022900'],
    ],
  }
}

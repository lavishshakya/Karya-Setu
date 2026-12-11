// Demo payments, complaints, verification queue and village registry for local development.
// Idempotent: each section is skipped when its collection already has data.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { ActivityLog } from '../models/ActivityLog.js'
import { Attendance } from '../models/Attendance.js'
import { Complaint, SLA_HOURS } from '../models/Complaint.js'
import { nextSequence } from '../models/Counter.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { Job } from '../models/Job.js'
import { JobApplication } from '../models/JobApplication.js'
import { PanchayatEvent } from '../models/PanchayatEvent.js'
import { PanchayatMember } from '../models/PanchayatMember.js'
import { DEFAULT_DUE_DAYS, Payment } from '../models/Payment.js'
import { User } from '../models/User.js'
import { VerificationDocument } from '../models/VerificationDocument.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { assessJobPosting, parseExperienceYears } from '../services/jobIntelligence.js'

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

  // ---- Jobs --------------------------------------------------------------------------------
  if (!(await Job.exists({}))) {
    const seedJobs = [
      {
        employer: sharma,
        employerName: 'Sharma Constructions',
        employerVerified: true,
        employerRating: 4.6,
        title: 'Mason for G+3 residential building',
        category: 'Mason',
        jobType: 'contract',
        area: 'Malviya Nagar',
        district: 'Jaipur',
        lat: 26.8549,
        lng: 75.8243,
        wage: 800,
        duration: '1 month',
        shift: '8 AM – 6 PM',
        workersNeeded: 6,
        hired: 2,
        skills: ['Mason', 'Plastering'],
        experience: '3+ years',
        perks: ['Weekly payment', 'Lunch provided', 'Safety gear'],
        urgent: false,
        status: 'active',
        hoursAgo: 2,
        description:
          'Brickwork, plastering and finishing for a G+3 residential building. Weekly payment via UPI, helmets and gloves provided on site.',
      },
      {
        employer: sharma,
        employerName: 'Sharma Constructions',
        employerVerified: true,
        employerRating: 4.6,
        title: 'Bar bender & steel fixer',
        category: 'Mason',
        jobType: 'contract',
        area: 'Jagatpura',
        district: 'Jaipur',
        lat: 26.8261,
        lng: 75.8571,
        wage: 760,
        duration: '1 month',
        shift: '8 AM – 6 PM',
        workersNeeded: 4,
        hired: 1,
        skills: ['Bar bending', 'Mason'],
        experience: '2+ years',
        perks: ['Weekly payment', 'Safety gear'],
        urgent: false,
        status: 'active',
        hoursAgo: 32,
        description:
          'Cutting, bending and tying reinforcement for columns and slabs of a warehouse site in Jagatpura.',
      },
      {
        employer: sharma,
        employerName: 'Sharma Constructions',
        employerVerified: true,
        employerRating: 4.6,
        title: 'Site supervisor (civil)',
        category: 'Mason',
        jobType: 'monthly',
        area: 'Malviya Nagar',
        district: 'Jaipur',
        lat: 26.8549,
        lng: 75.8243,
        wage: 1100,
        duration: '3 months',
        shift: '8 AM – 6 PM',
        workersNeeded: 1,
        hired: 0,
        skills: ['Mason'],
        experience: '5+ years',
        perks: ['Overtime pay'],
        urgent: false,
        status: 'draft',
        hoursAgo: 24,
        description: 'Supervise labour, material and quality on a residential building site in Malviya Nagar.',
      },
      {
        employer: sharma,
        employerName: 'Sharma Constructions',
        employerVerified: true,
        employerRating: 4.6,
        title: 'Labour for road repair',
        category: 'Helper',
        jobType: 'daily',
        area: 'Sanganer',
        district: 'Jaipur',
        lat: 26.815,
        lng: 75.79,
        wage: 480,
        duration: '1 week',
        shift: '7 AM – 3 PM',
        workersNeeded: 12,
        hired: 12,
        skills: ['Helper'],
        experience: 'Any',
        perks: ['Daily payment'],
        urgent: false,
        status: 'closed',
        hoursAgo: 24 * 14,
        description: 'Patchwork and kerb repair on internal colony roads in Sanganer.',
      },
      {
        employer: balaji,
        employerName: 'Shree Balaji Builders',
        employerVerified: true,
        employerRating: 4.4,
        title: 'Plastering for duplex villas',
        category: 'Mason',
        jobType: 'daily',
        area: 'Mansarovar',
        district: 'Jaipur',
        lat: 26.8648,
        lng: 75.7652,
        wage: 780,
        duration: '2 weeks',
        shift: '8 AM – 6 PM',
        workersNeeded: 3,
        hired: 1,
        skills: ['Plastering', 'Mason'],
        experience: '3+ years',
        perks: ['Weekly payment', 'Safety gear'],
        urgent: true,
        status: 'active',
        hoursAgo: 3,
        description:
          'Internal and external plastering for four duplex villas in Mansarovar. Scaffolding and materials ready on site.',
      },
      {
        employer: balaji,
        employerName: 'Shree Balaji Builders',
        employerVerified: true,
        employerRating: 4.4,
        title: 'Plumber for apartment complex',
        category: 'Plumber',
        jobType: 'contract',
        area: 'Mansarovar',
        district: 'Jaipur',
        lat: 26.8721,
        lng: 75.7612,
        wage: 820,
        duration: '1 month',
        shift: '9 AM – 6 PM',
        workersNeeded: 2,
        hired: 0,
        skills: ['Plumber', 'Pipe fitting'],
        experience: '3+ years',
        perks: ['Weekly payment'],
        urgent: false,
        status: 'active',
        hoursAgo: 28,
        description: 'CPVC and sanitary line installation for 48 flats in Mansarovar. Must read basic plumbing drawings.',
      },
      {
        employer: balaji,
        employerName: 'Shree Balaji Builders',
        employerVerified: true,
        employerRating: 4.4,
        title: 'Tile fitter for villa bathrooms',
        category: 'Tile fitter',
        jobType: 'daily',
        area: 'Vaishali Nagar',
        district: 'Jaipur',
        lat: 26.9115,
        lng: 75.7417,
        wage: 850,
        duration: '2 weeks',
        shift: '9 AM – 6 PM',
        workersNeeded: 3,
        hired: 0,
        skills: ['Tile fitter', 'Mason'],
        experience: '2+ years',
        perks: ['Travel allowance', 'Weekly payment'],
        urgent: true,
        status: 'active',
        hoursAgo: 5,
        description:
          'Large-format vitrified and wall tiles in four bathrooms of a private villa. Precise cutting and levelling required.',
      },
      {
        employer: balaji,
        employerName: 'Shree Balaji Builders',
        employerVerified: true,
        employerRating: 4.4,
        title: 'Electrician for commercial wiring',
        category: 'Electrician',
        jobType: 'contract',
        area: 'C-Scheme',
        district: 'Jaipur',
        lat: 26.907,
        lng: 75.804,
        wage: 900,
        duration: '1 month',
        shift: '9 AM – 6 PM',
        workersNeeded: 4,
        hired: 1,
        skills: ['Electrician', 'Panel wiring'],
        experience: '4+ years',
        perks: ['Overtime pay'],
        urgent: false,
        status: 'active',
        hoursAgo: 9,
        description: 'Conduit and panel wiring for a three-floor office building in C-Scheme. Wireman licence preferred.',
      },
      {
        employer: balaji,
        employerName: 'Shree Balaji Builders',
        employerVerified: true,
        employerRating: 4.4,
        title: 'Helpers for shuttering work',
        category: 'Helper',
        jobType: 'daily',
        area: 'Jagatpura',
        district: 'Jaipur',
        lat: 26.8235,
        lng: 75.8634,
        wage: 500,
        duration: '3 months',
        shift: '8 AM – 6 PM',
        workersNeeded: 10,
        hired: 4,
        skills: ['Helper', 'Shuttering'],
        experience: 'Freshers welcome',
        perks: ['Lunch provided', 'Stay on site'],
        urgent: false,
        status: 'active',
        hoursAgo: 24,
        description:
          'Assist carpenters with shuttering and de-shuttering for an apartment tower. Training given on day one.',
      },
      {
        employer: balaji,
        employerName: 'Shree Balaji Builders',
        employerVerified: false,
        employerRating: 4.1,
        title: 'Security guard, night shift',
        category: 'Security guard',
        jobType: 'monthly',
        area: 'Jhotwara',
        district: 'Jaipur',
        lat: 26.9445,
        lng: 75.7448,
        wage: 520,
        duration: 'Ongoing',
        shift: 'Night (8 PM – 8 AM)',
        workersNeeded: 3,
        hired: 1,
        skills: ['Security guard'],
        experience: '1+ years',
        perks: ['Weekly payment'],
        urgent: false,
        status: 'active',
        hoursAgo: 40,
        description: 'Gate security and visitor log management for a residential construction site in Jhotwara.',
      },
    ]

    for (const j of seedJobs) {
      const fraud = assessJobPosting({
        title: j.title,
        description: j.description,
        category: j.category,
        wage: j.wage,
        employerVerified: j.employerVerified,
      })
      await Job.create({
        employerId: j.employer._id,
        employerName: j.employerName,
        employerVerified: j.employerVerified,
        employerRating: j.employerRating,
        title: j.title,
        category: j.category,
        jobType: j.jobType,
        description: j.description,
        area: j.area,
        district: j.district,
        location: { type: 'Point', coordinates: [j.lng, j.lat] },
        wage: j.wage,
        duration: j.duration,
        shift: j.shift,
        startDate: new Date(),
        workersNeeded: j.workersNeeded,
        hired: j.hired,
        skills: j.skills,
        experience: j.experience,
        experienceYears: parseExperienceYears(j.experience),
        perks: j.perks,
        urgent: j.urgent,
        status: j.status,
        fraud,
        postedAt: new Date(Date.now() - j.hoursAgo * HOUR),
      })
    }
    summary.push(`${await Job.countDocuments()} jobs`)
  }

  // ---- Applications & Attendance -----------------------------------------------------------
  if (!(await JobApplication.exists({}))) {
    const masonJob = await Job.findOne({ title: 'Mason for G+3 residential building' })
    const barBenderJob = await Job.findOne({ title: 'Bar bender & steel fixer' })
    const closedRoadJob = await Job.findOne({ title: 'Labour for road repair' })
    const duplexJob = await Job.findOne({ title: 'Plastering for duplex villas' })
    const tileJob = await Job.findOne({ title: 'Tile fitter for villa bathrooms' })

    const createdApps = []
    const addApp = async (job, worker, stage, extras = {}) => {
      if (!job || !worker) return null
      const app = await JobApplication.create({
        jobId: job._id,
        workerId: worker._id,
        employerId: job.employerId,
        stage,
        matchScore: extras.matchScore ?? 86,
        remarks: extras.remarks ?? '',
        shortlistedAt: stage === 'shortlisted' || stage === 'hired' ? daysAgo(4) : null,
        acceptedAt: stage === 'hired' ? daysAgo(extras.acceptedDaysAgo ?? 3) : null,
        rejectedAt: stage === 'rejected' ? daysAgo(2) : null,
        completedAt: extras.completedAt ?? null,
        reviewedBy: stage === 'applied' ? null : job.employerId,
        statusHistory: [{ stage, at: daysAgo(extras.acceptedDaysAgo ?? 3), byId: job.employerId, byRole: 'employer', remark: extras.remarks ?? '' }],
      })
      await Job.updateOne({ _id: job._id }, { $inc: { applicantsCount: 1 } })
      createdApps.push(app)
      return app
    }

    const rameshMasonApp = await addApp(masonJob, ramesh, 'hired', { matchScore: 94, acceptedDaysAgo: 7, remarks: 'Senior mason lead' })
    await addApp(masonJob, suresh, 'shortlisted', { matchScore: 76, remarks: 'Good site helper experience' })
    await addApp(masonJob, sunita, 'applied', { matchScore: 68 })
    await addApp(barBenderJob, suresh, 'hired', { matchScore: 81, acceptedDaysAgo: 5, remarks: 'Assigned to Jagatpura site' })
    await addApp(duplexJob, ramesh, 'shortlisted', { matchScore: 91, remarks: 'Call for site visit' })
    await addApp(tileJob, ramesh, 'applied', { matchScore: 84 })
    await addApp(tileJob, suresh, 'rejected', { matchScore: 45, remarks: 'Requires 2+ years tiling experience' })
    const rameshClosedApp = await addApp(closedRoadJob, ramesh, 'hired', {
      matchScore: 82,
      acceptedDaysAgo: 22,
      completedAt: daysAgo(15),
      remarks: 'Completed project on time',
    })

    summary.push(`${createdApps.length} job applications`)

    if (!(await Attendance.exists({}))) {
      let attCount = 0
      const markDay = async (app, daysBack, status, checkIn = '08:05', note = '') => {
        if (!app) return
        const d = atMidnight(daysAgo(daysBack))
        const ymd = d.toISOString().slice(0, 10)
        await Attendance.create({
          jobId: app.jobId,
          workerId: app.workerId,
          employerId: app.employerId,
          applicationId: app._id,
          date: ymd,
          workDate: d,
          status,
          checkIn: status === 'absent' ? '' : checkIn,
          hoursWorked: status === 'present' ? 8 : status === 'half' ? 4 : 0,
          note,
          markedBy: app.employerId,
          markedByRole: 'employer',
          history: [{ status, note: note || 'Marked on site', at: d, byId: app.employerId, byRole: 'employer' }],
        })
        attCount += 1
      }

      for (const [d, st] of [[6, 'present'], [5, 'present'], [4, 'present'], [3, 'absent'], [2, 'present'], [1, 'present']]) {
        await markDay(rameshMasonApp, d, st, '08:02', st === 'absent' ? 'Personal leave' : '')
      }
      for (const [d, st] of [[21, 'present'], [20, 'present'], [19, 'present'], [18, 'present'], [17, 'half'], [16, 'present']]) {
        await markDay(rameshClosedApp, d, st, '07:55')
      }
      summary.push(`${attCount} attendance records`)
    }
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

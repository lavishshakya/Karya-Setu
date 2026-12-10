import crypto from 'node:crypto'
import bcrypt from 'bcryptjs'
import { connectDb, disconnectDb } from '../config/db.js'
import { loadConfig } from '../config/env.js'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { User } from '../models/User.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import { seedDemoData } from './demoData.js'

function resolveSeedPassword(envValue) {
  if (envValue && envValue.length >= 12) return { password: envValue, generated: false }
  return { password: crypto.randomBytes(12).toString('base64url'), generated: true }
}

async function upsertUser({ name, phone, email, role, password, extraUser = {}, config }) {
  const existing = await User.findOne({ phone })
  if (existing) return { user: existing, created: false }

  const passwordHash = await bcrypt.hash(password, config.bcryptCost)
  const user = await User.create({
    name,
    phone,
    email,
    passwordHash,
    role,
    status: 'active',
    phoneVerified: true,
    ...extraUser,
  })
  return { user, created: true }
}

async function run() {
  const config = loadConfig()
  if (config.isProd) {
    throw new Error('devSeed must not be executed in NODE_ENV=production.')
  }

  await connectDb(config.mongodbUri)

  const adminPass = resolveSeedPassword(process.env.SEED_ADMIN_PASSWORD)
  const panchayatPass = resolveSeedPassword(process.env.SEED_PANCHAYAT_PASSWORD)
  const demoPass = resolveSeedPassword(process.env.SEED_DEMO_PASSWORD)

  const adminRes = await upsertUser({
    name: 'Priya Nair',
    phone: '+919000000001',
    email: 'priya.nair@karyasetu.example.in',
    role: 'admin',
    password: adminPass.password,
    extraUser: { title: 'Platform administrator', verified: true, district: 'Jaipur' },
    config,
  })

  const panchayatRes = await upsertUser({
    name: 'Mohan Lal Meena',
    phone: '+919000000002',
    email: 'mohan.meena@karyasetu.example.in',
    role: 'panchayat',
    password: panchayatPass.password,
    extraUser: {
      title: 'Sarpanch',
      panchayat: 'Rampura Gram Panchayat',
      verified: true,
      district: 'Jaipur',
    },
    config,
  })

  const workerRes = await upsertUser({
    name: 'Ramesh Kumar',
    phone: '+919829041212',
    email: 'ramesh.kumar@example.in',
    role: 'worker',
    password: demoPass.password,
    extraUser: { verified: true, district: 'Jaipur' },
    config,
  })
  if (workerRes.created) {
    await WorkerProfile.create({
      userId: workerRes.user._id,
      workerId: 'KS-RJ-2026-004512',
      primarySkill: 'Mason',
      skills: [
        { name: 'Mason', level: 90 },
        { name: 'Plastering', level: 80 },
      ],
      experience: 9,
      expectedWage: 750,
      area: 'Mansarovar',
      district: 'Jaipur',
      location: { type: 'Point', coordinates: [75.7568, 26.8701] },
      about: 'Mason with 9 years on residential and commercial sites across Jaipur.',
      verification: { phone: true, aadhaar: true, skills: true, bank: true, police: 'none' },
      rating: 4.8,
      reviews: 46,
      jobsDone: 38,
    })
  }

  const employerRes = await upsertUser({
    name: 'Anil Sharma',
    phone: '+919414022871',
    email: 'anil@sharmaconstructions.example.in',
    role: 'employer',
    password: demoPass.password,
    extraUser: { contractor: true, verified: true, district: 'Jaipur' },
    config,
  })
  if (employerRes.created) {
    await EmployerProfile.create({
      userId: employerRes.user._id,
      company: 'Sharma Constructions',
      contractor: true,
      businessType: 'Builder / contractor',
      gstin: '08ABCDE1234F1Z5',
      contactPerson: 'Anil Sharma',
      district: 'Jaipur',
      address: 'Plot 14, Sector 3, Malviya Nagar, Jaipur 302017',
      verification: { phone: true, gstin: true, udyam: true, address: true, licence: 'none' },
      verified: true,
      verifiedPlus: false,
    })
  }

  const demo = await seedDemoData({
    config,
    users: {
      admin: adminRes.user,
      panchayat: panchayatRes.user,
      worker: workerRes.user,
      employer: employerRes.user,
    },
    password: demoPass.password,
  })

  console.info('Dev seed completed:')
  console.info(`- Admin (${adminRes.created ? 'created' : 'exists'}): +919000000001${adminRes.created && adminPass.generated ? ` / password: ${adminPass.password}` : ''}`)
  console.info(`- Panchayat (${panchayatRes.created ? 'created' : 'exists'}): +919000000002${panchayatRes.created && panchayatPass.generated ? ` / password: ${panchayatPass.password}` : ''}`)
  console.info(`- Worker (${workerRes.created ? 'created' : 'exists'}): +919829041212${workerRes.created && demoPass.generated ? ` / password: ${demoPass.password}` : ''}`)
  console.info(`- Employer (${employerRes.created ? 'created' : 'exists'}): +919414022871${employerRes.created && demoPass.generated ? ` / password: ${demoPass.password}` : ''}`)

  for (const [role, name, phone] of demo.extraAccounts) {
    console.info(`- ${role} ${name}: ${phone} (same password as the demo worker/employer)`)
  }
  if (demo.summary.length) console.info(`- Demo data: ${demo.summary.join(', ')}`)

  await disconnectDb()
}

run().catch(async (err) => {
  console.error('Seed failed:', err.message)
  await disconnectDb()
  process.exit(1)
})

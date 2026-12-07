import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import mongoose from 'mongoose'
import multer from 'multer'
import { z } from 'zod'
import { EmployerProfile } from '../models/EmployerProfile.js'
import { User } from '../models/User.js'
import { DOCUMENT_TYPES, VerificationDocument } from '../models/VerificationDocument.js'
import { WorkerProfile } from '../models/WorkerProfile.js'
import {
  serializeDocument,
  serializeEmployerProfile,
  serializeUser,
  serializeWorkerProfile,
} from '../services/serializers.js'
import { AppError, asyncHandler } from '../utils/errors.js'
import { validateUploadedFile } from '../utils/magicBytes.js'
import { normalizeEmail } from '../utils/normalize.js'

const PRIVILEGED_FIELDS = new Set([
  'role',
  'status',
  'verified',
  'verifiedPlus',
  'phoneVerified',
  'workerId',
  'rating',
  'reviews',
  'jobsDone',
  'passwordHash',
  'tokenVersion',
  'verification',
  'phone',
  'userId',
  'id',
  '_id',
])

const WORKER_DOC_TYPES = new Set(['aadhaar_kyc', 'skill_certificate', 'bank_proof', 'police_verification'])
const EMPLOYER_DOC_TYPES = new Set(['gstin', 'udyam', 'address_proof', 'labour_licence'])

const workerPatchSchema = z
  .object({
    name: z.string().trim().min(3).max(120).optional(),
    email: z.string().trim().max(160).optional(),
    district: z.string().trim().min(2).max(80).optional(),
    area: z.string().trim().max(120).optional(),
    primarySkill: z.string().trim().min(2).max(80).optional(),
    skills: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(80),
          level: z.coerce.number().min(10).max(100),
        }),
      )
      .max(30)
      .optional(),
    experience: z.coerce.number().min(0).max(70).optional(),
    expectedWage: z.coerce.number().min(0).max(100000).optional(),
    languages: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
    available: z.boolean().optional(),
    availability: z
      .object({
        days: z.array(z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])).max(7),
        shift: z.enum(['day', 'night', 'flexible']),
        radiusKm: z.coerce.number().min(1).max(200),
      })
      .optional(),
    dob: z.string().trim().max(30).optional(),
    bloodGroup: z.string().trim().max(10).optional(),
    address: z.string().trim().max(300).optional(),
    emergencyContact: z.string().trim().max(160).optional(),
    about: z.string().trim().max(1500).optional(),
    history: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(60),
          role: z.string().trim().min(1).max(100),
          employer: z.string().trim().min(1).max(120),
          place: z.string().trim().max(120).optional().default(''),
          from: z.string().trim().max(40).optional().default(''),
          to: z.string().trim().max(40).optional().default('Present'),
          description: z.string().trim().max(500).optional().default(''),
        }),
      )
      .max(25)
      .optional(),
    certificates: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(60),
          name: z.string().trim().min(1).max(140),
          issuer: z.string().trim().max(140).optional().default(''),
          number: z.string().trim().max(80).optional().default(''),
          issued: z.string().trim().max(40).optional().default(''),
        }),
      )
      .max(25)
      .optional(),
    location: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .optional(),
    requestPoliceVerification: z.boolean().optional(),
  })
  .strict()

const employerPatchSchema = z
  .object({
    name: z.string().trim().min(3).max(120).optional(),
    email: z.string().trim().max(160).optional(),
    district: z.string().trim().min(2).max(80).optional(),
    company: z.string().trim().min(2).max(160).optional(),
    businessType: z.string().trim().min(2).max(80).optional(),
    gstin: z.string().trim().max(20).optional(),
    udyam: z.string().trim().max(30).optional(),
    contactPerson: z.string().trim().min(2).max(120).optional(),
    address: z.string().trim().max(300).optional(),
    about: z.string().trim().max(1500).optional(),
  })
  .strict()

function assertNoPrivilegedKeys(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'INVALID_PAYLOAD', 'Request body must be a JSON object.')
  }
  for (const key of Object.keys(body)) {
    if (PRIVILEGED_FIELDS.has(key)) {
      throw new AppError(403, 'FORBIDDEN_FIELD', `Field "${key}" cannot be modified directly.`)
    }
  }
}

export function createUserRouter(config, { authenticate, requireRole }) {
  const router = Router()

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1 },
  })

  router.get(
    '/me/profile',
    authenticate,
    requireRole('worker', 'employer'),
    asyncHandler(async (req, res) => {
      const user = await User.findById(req.user.id)
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Account not found.')

      if (user.role === 'worker') {
        const profile = await WorkerProfile.findOne({ userId: user._id })
        if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Worker profile not found.')
        return res.status(200).json({
          user: serializeUser(user, profile),
          profile: serializeWorkerProfile(user, profile),
        })
      }

      const profile = await EmployerProfile.findOne({ userId: user._id })
      if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Employer profile not found.')
      return res.status(200).json({
        user: serializeUser(user, profile),
        profile: serializeEmployerProfile(user, profile),
      })
    }),
  )

  router.patch(
    '/me/profile',
    authenticate,
    requireRole('worker', 'employer'),
    asyncHandler(async (req, res) => {
      assertNoPrivilegedKeys(req.body)

      const user = await User.findById(req.user.id)
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Account not found.')

      if (user.role === 'worker') {
        let patch
        try {
          patch = workerPatchSchema.parse(req.body)
        } catch (err) {
          if (err?.issues?.some((i) => i.code === 'unrecognized_keys')) {
            throw new AppError(422, 'UNSUPPORTED_FIELDS', 'One or more fields are not permitted on worker profile.')
          }
          throw err
        }

        const profile = await WorkerProfile.findOne({ userId: user._id })
        if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Worker profile not found.')

        if (patch.name !== undefined) user.name = patch.name
        if (patch.district !== undefined) {
          user.district = patch.district
          profile.district = patch.district
        }
        if (patch.email !== undefined) {
          user.email = normalizeEmail(patch.email)
        }

        const directFields = [
          'area',
          'primarySkill',
          'skills',
          'experience',
          'expectedWage',
          'languages',
          'available',
          'availability',
          'dob',
          'bloodGroup',
          'address',
          'emergencyContact',
          'about',
          'history',
        ]
        for (const field of directFields) {
          if (patch[field] !== undefined) {
            profile[field] = patch[field]
          }
        }

        if (patch.certificates !== undefined) {
          const verifiedById = new Map(
            (profile.certificates || []).filter((c) => c.verified).map((c) => [c.id, true]),
          )
          profile.certificates = patch.certificates.map((c) => ({
            ...c,
            verified: Boolean(verifiedById.get(c.id)),
          }))
        }

        if (patch.location !== undefined) {
          profile.location = { type: 'Point', coordinates: [patch.location.lng, patch.location.lat] }
        }

        if (patch.requestPoliceVerification && profile.verification?.police === 'none') {
          profile.verification.police = 'requested'
        }

        await user.save()
        await profile.save()

        return res.status(200).json({
          user: serializeUser(user, profile),
          profile: serializeWorkerProfile(user, profile),
        })
      }

      let patch
      try {
        patch = employerPatchSchema.parse(req.body)
      } catch (err) {
        if (err?.issues?.some((i) => i.code === 'unrecognized_keys')) {
          throw new AppError(422, 'UNSUPPORTED_FIELDS', 'One or more fields are not permitted on employer profile.')
        }
        throw err
      }

      const profile = await EmployerProfile.findOne({ userId: user._id })
      if (!profile) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Employer profile not found.')

      if (patch.name !== undefined) user.name = patch.name
      if (patch.district !== undefined) {
        user.district = patch.district
        profile.district = patch.district
      }
      if (patch.email !== undefined) {
        user.email = normalizeEmail(patch.email)
      }

      const employerFields = ['company', 'businessType', 'gstin', 'udyam', 'contactPerson', 'address', 'about']
      for (const field of employerFields) {
        if (patch[field] !== undefined) {
          profile[field] =
            field === 'gstin' || field === 'udyam' ? patch[field].toUpperCase() : patch[field]
        }
      }

      await user.save()
      await profile.save()

      return res.status(200).json({
        user: serializeUser(user, profile),
        profile: serializeEmployerProfile(user, profile),
      })
    }),
  )

  router.post(
    '/me/documents',
    authenticate,
    requireRole('worker', 'employer'),
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const docType = typeof req.body?.docType === 'string' ? req.body.docType.trim() : ''
      if (!DOCUMENT_TYPES.includes(docType)) {
        throw new AppError(422, 'INVALID_DOC_TYPE', 'Unsupported verification document type.')
      }
      const allowedForRole = req.user.role === 'worker' ? WORKER_DOC_TYPES : EMPLOYER_DOC_TYPES
      if (!allowedForRole.has(docType)) {
        throw new AppError(403, 'FORBIDDEN_DOC_TYPE', `Document type "${docType}" is not valid for your role.`)
      }

      const checked = validateUploadedFile(req.file)
      if (!checked.ok) {
        throw new AppError(422, 'INVALID_FILE', checked.message)
      }

      await fs.mkdir(config.uploadDir, { recursive: true })
      const storageKey = `${crypto.randomUUID()}.${checked.ext}`
      const targetPath = path.join(config.uploadDir, storageKey)
      const sha256 = crypto.createHash('sha256').update(req.file.buffer).digest('hex')

      await fs.writeFile(targetPath, req.file.buffer, { flag: 'wx' })

      let doc
      try {
        doc = await VerificationDocument.create({
          ownerId: req.user.id,
          ownerRole: req.user.role,
          docType,
          originalName: path.basename(req.file.originalname || `document.${checked.ext}`).slice(0, 200),
          mimeType: checked.mimeType,
          size: req.file.size,
          storageKey,
          sha256,
          status: 'pending',
        })
      } catch (err) {
        await fs.unlink(targetPath).catch(() => {})
        throw err
      }

      if (req.user.role === 'employer' && docType === 'labour_licence') {
        await EmployerProfile.updateOne(
          { userId: req.user.id, 'verification.licence': { $in: ['none', 'rejected'] } },
          { $set: { 'verification.licence': 'pending' } },
        )
      }
      if (req.user.role === 'worker' && docType === 'police_verification') {
        await WorkerProfile.updateOne(
          { userId: req.user.id, 'verification.police': 'none' },
          { $set: { 'verification.police': 'requested' } },
        )
      }

      res.status(201).json({ document: serializeDocument(doc) })
    }),
  )

  router.get(
    '/me/documents',
    authenticate,
    requireRole('worker', 'employer'),
    asyncHandler(async (req, res) => {
      const docs = await VerificationDocument.find({ ownerId: req.user.id }).sort({ createdAt: -1 })
      res.status(200).json({ documents: docs.map(serializeDocument) })
    }),
  )

  router.get(
    '/me/documents/:id',
    authenticate,
    asyncHandler(async (req, res) => {
      if (!mongoose.isValidObjectId(req.params.id)) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.')
      }

      const doc = await VerificationDocument.findById(req.params.id)
      if (!doc) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.')
      }

      if (String(doc.ownerId) !== req.user.id && req.user.role !== 'admin') {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this document.')
      }

      const resolvedRoot = path.resolve(config.uploadDir)
      const filePath = path.resolve(resolvedRoot, path.basename(doc.storageKey))
      if (!filePath.startsWith(resolvedRoot + path.sep)) {
        throw new AppError(400, 'INVALID_PATH', 'Invalid storage reference.')
      }

      let data
      try {
        data = await fs.readFile(filePath)
      } catch {
        throw new AppError(404, 'DOCUMENT_FILE_MISSING', 'Document file is unavailable.')
      }

      res.setHeader('Content-Type', doc.mimeType)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Content-Disposition', `inline; filename="${doc.originalName.replace(/["\\]/g, '_')}"`)
      res.status(200).send(data)
    }),
  )

  return router
}

import mongoose from 'mongoose'

export const DOCUMENT_TYPES = [
  'aadhaar_kyc',
  'skill_certificate',
  'bank_proof',
  'police_verification',
  'gstin',
  'udyam',
  'address_proof',
  'labour_licence',
]

export const DOCUMENT_STATUSES = ['pending', 'approved', 'rejected']

const verificationDocumentSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    ownerRole: {
      type: String,
      enum: ['worker', 'employer'],
      required: true,
    },
    docType: {
      type: String,
      enum: DOCUMENT_TYPES,
      required: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    mimeType: {
      type: String,
      required: true,
    },
    size: {
      type: Number,
      required: true,
    },
    storageKey: {
      type: String,
      required: true,
      unique: true,
    },
    sha256: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: DOCUMENT_STATUSES,
      default: 'pending',
    },
    reviewReason: {
      type: String,
      trim: true,
      maxlength: 400,
      default: '',
    },
    reviewerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
)

export const VerificationDocument = mongoose.model('VerificationDocument', verificationDocumentSchema)

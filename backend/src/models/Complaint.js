import mongoose from 'mongoose'

export const COMPLAINT_CATEGORIES = [
  'Payment not received',
  'Wage lower than agreed',
  'Unsafe working conditions',
  'Harassment or abuse',
  'Fraudulent job posting',
  'Worker no-show',
  'Other',
]
export const PAYMENT_CATEGORIES = new Set(['Payment not received', 'Wage lower than agreed'])

export const COMPLAINT_STATUSES = ['open', 'in-review', 'escalated', 'resolved']
export const COMPLAINT_PRIORITIES = ['low', 'medium', 'high', 'critical']
export const COMPLAINT_OUTCOMES = [
  'Paid in full',
  'Partial settlement agreed',
  'Complaint not upheld',
  'Referred to labour department',
  'Account suspended',
]
// Outcomes that count towards "wages recovered".
export const RECOVERY_OUTCOMES = new Set(['Paid in full', 'Partial settlement agreed'])

export const SLA_HOURS = 72

const evidenceSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    originalName: { type: String, required: true, trim: true, maxlength: 200 },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    storageKey: { type: String, required: true },
    sha256: { type: String, required: true },
  },
  { _id: false },
)

const timelineEventSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['created', 'status', 'comment', 'response', 'system'], required: true },
    label: { type: String, required: true, trim: true, maxlength: 160 },
    note: { type: String, trim: true, maxlength: 1000, default: '' },
    status: { type: String, enum: COMPLAINT_STATUSES, default: null },
    at: { type: Date, default: Date.now },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byRole: { type: String, default: 'system' },
    // `internal` entries are admin-only case notes.
    internal: { type: Boolean, default: false },
  },
  { _id: true },
)

const complaintSchema = new mongoose.Schema(
  {
    ref: { type: String, required: true, unique: true },
    complainantId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    complainantRole: { type: String, enum: ['worker', 'employer'], required: true },
    complainantName: { type: String, required: true, trim: true, maxlength: 160 },
    district: { type: String, trim: true, maxlength: 80, default: '' },
    category: { type: String, enum: COMPLAINT_CATEGORIES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 3000 },
    against: { type: String, required: true, trim: true, maxlength: 160 },
    againstUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', default: null, index: true },
    amount: { type: Number, min: 0, max: 10000000, default: null },
    priority: { type: String, enum: COMPLAINT_PRIORITIES, default: 'medium' },
    status: { type: String, enum: COMPLAINT_STATUSES, default: 'open', index: true },
    anonymous: { type: Boolean, default: false },
    evidence: { type: [evidenceSchema], default: () => [] },
    timeline: { type: [timelineEventSchema], default: () => [] },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    slaDueAt: { type: Date, required: true },
    resolution: {
      outcome: { type: String, enum: COMPLAINT_OUTCOMES, default: null },
      note: { type: String, trim: true, maxlength: 1000, default: '' },
      at: { type: Date, default: null },
      byId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true },
)

complaintSchema.index({ status: 1, createdAt: -1 })

export const Complaint = mongoose.model('Complaint', complaintSchema)

/** Default priority from category and amount; admins can override it. */
export function defaultPriority(category, amount) {
  if (category === 'Harassment or abuse') return 'critical'
  if (category === 'Unsafe working conditions' || category === 'Fraudulent job posting') return 'high'
  if (PAYMENT_CATEGORIES.has(category)) return amount && amount >= 5000 ? 'high' : 'medium'
  if (category === 'Worker no-show') return 'medium'
  return 'low'
}

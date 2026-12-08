import mongoose from 'mongoose'

export const PAYMENT_STATUSES = ['pending', 'processing', 'paid', 'failed', 'disputed', 'cancelled']
export const PAYMENT_METHODS = ['UPI', 'Bank', 'Cash']

/**
 * Status moves an employer may make. Admins may override any status (with a note).
 * Workers never change status directly: filing a complaint against a payment marks it `disputed`.
 */
export const EMPLOYER_TRANSITIONS = {
  pending: ['processing', 'paid', 'cancelled'],
  processing: ['paid', 'failed'],
  failed: ['processing', 'paid', 'cancelled'],
  disputed: ['paid'],
  paid: [],
  cancelled: [],
}

// Payment of Wages Act: wages are due within 7 days of the end of the wage period.
export const DEFAULT_DUE_DAYS = 7

const statusEventSchema = new mongoose.Schema(
  {
    status: { type: String, enum: PAYMENT_STATUSES, required: true },
    at: { type: Date, default: Date.now },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byRole: { type: String, default: 'system' },
    note: { type: String, trim: true, maxlength: 300, default: '' },
  },
  { _id: false },
)

const paymentSchema = new mongoose.Schema(
  {
    ref: { type: String, required: true, unique: true },
    employerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    workerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Snapshots so history stays readable even if names change later.
    employerName: { type: String, trim: true, maxlength: 160, required: true },
    workerName: { type: String, trim: true, maxlength: 120, required: true },
    workerCode: { type: String, trim: true, maxlength: 64, default: '' },
    district: { type: String, trim: true, maxlength: 80, default: '' },
    // Optional link to the Jobs module once it exists.
    jobId: { type: mongoose.Schema.Types.ObjectId, default: null },
    jobTitle: { type: String, trim: true, maxlength: 140, default: '' },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    days: { type: Number, required: true, min: 0.5, max: 31 },
    rate: { type: Number, required: true, min: 1, max: 100000 },
    gross: { type: Number, required: true, min: 0 },
    deductions: { type: Number, default: 0, min: 0 },
    net: { type: Number, required: true, min: 0 },
    method: { type: String, enum: PAYMENT_METHODS, default: 'UPI' },
    reference: { type: String, trim: true, maxlength: 64, default: '' },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    status: { type: String, enum: PAYMENT_STATUSES, default: 'pending', index: true },
    dueDate: { type: Date, required: true },
    paidAt: { type: Date, default: null },
    complaintId: { type: mongoose.Schema.Types.ObjectId, ref: 'Complaint', default: null },
    statusHistory: { type: [statusEventSchema], default: () => [] },
  },
  { timestamps: true },
)

paymentSchema.pre('validate', function computeAmounts(next) {
  this.gross = Math.round((this.days || 0) * (this.rate || 0))
  this.deductions = Math.round(this.deductions || 0)
  this.net = this.gross - this.deductions
  if (this.net < 0) {
    this.invalidate('deductions', 'Deductions cannot be more than gross wages.')
  }
  if (this.periodStart && this.periodEnd && this.periodEnd < this.periodStart) {
    this.invalidate('periodEnd', 'Period end must be on or after period start.')
  }
  next()
})

paymentSchema.index({ employerId: 1, periodEnd: -1 })
paymentSchema.index({ workerId: 1, periodEnd: -1 })
paymentSchema.index({ status: 1, paidAt: -1 })

export const Payment = mongoose.model('Payment', paymentSchema)

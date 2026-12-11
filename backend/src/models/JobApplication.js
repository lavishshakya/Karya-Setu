import mongoose from 'mongoose'

export const APPLICATION_STAGES = ['applied', 'viewed', 'shortlisted', 'hired', 'rejected', 'withdrawn']

const applicationHistorySchema = new mongoose.Schema(
  {
    stage: { type: String, enum: APPLICATION_STAGES, required: true },
    at: { type: Date, default: Date.now },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byRole: { type: String, default: 'system' },
    remark: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { _id: false },
)

const jobApplicationSchema = new mongoose.Schema(
  {
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      required: true,
      index: true,
    },
    workerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    employerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    stage: {
      type: String,
      enum: APPLICATION_STAGES,
      default: 'applied',
      index: true,
    },
    matchScore: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    remarks: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    shortlistedAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    withdrawnAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    statusHistory: {
      type: [applicationHistorySchema],
      default: () => [],
    },
  },
  { timestamps: true },
)

jobApplicationSchema.index({ jobId: 1, workerId: 1 }, { unique: true })
jobApplicationSchema.index({ workerId: 1, createdAt: -1 })
jobApplicationSchema.index({ employerId: 1, stage: 1, createdAt: -1 })
jobApplicationSchema.index({ jobId: 1, stage: 1 })

export const JobApplication = mongoose.model('JobApplication', jobApplicationSchema)

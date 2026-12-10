import mongoose from 'mongoose'

export const APPLICATION_STAGES = ['applied', 'viewed', 'shortlisted', 'hired', 'rejected']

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
    },
    matchScore: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
  },
  { timestamps: true },
)

jobApplicationSchema.index({ jobId: 1, workerId: 1 }, { unique: true })
jobApplicationSchema.index({ workerId: 1, createdAt: -1 })

export const JobApplication = mongoose.model('JobApplication', jobApplicationSchema)

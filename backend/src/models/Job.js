import mongoose from 'mongoose'

export const JOB_CATEGORIES = [
  'Mason',
  'Carpenter',
  'Electrician',
  'Plumber',
  'Painter',
  'Welder',
  'Tile fitter',
  'Helper',
  'Farm worker',
  'Driver',
  'Cook',
  'Housekeeping',
  'Security guard',
  'Tailor',
  'Loader',
]

export const JOB_TYPES = ['daily', 'contract', 'monthly', 'seasonal']
export const JOB_STATUSES = ['active', 'draft', 'closed']

const jobSchema = new mongoose.Schema(
  {
    employerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    employerName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    employerVerified: {
      type: Boolean,
      default: false,
    },
    employerRating: {
      type: Number,
      min: 0,
      max: 5,
      default: 4.5,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 6,
      maxlength: 140,
    },
    category: {
      type: String,
      enum: JOB_CATEGORIES,
      required: true,
      index: true,
    },
    jobType: {
      type: String,
      enum: JOB_TYPES,
      default: 'daily',
      index: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      minlength: 15,
      maxlength: 3000,
    },
    area: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    district: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
      default: 'Jaipur',
      index: true,
    },
    location: {
      type: {
        type: String,
        enum: ['Point'],
        default: 'Point',
        required: true,
      },
      coordinates: {
        type: [Number], // [lng, lat]
        required: true,
        validate: {
          validator: (coords) =>
            Array.isArray(coords) &&
            coords.length === 2 &&
            Number.isFinite(coords[0]) &&
            Number.isFinite(coords[1]) &&
            coords[0] >= -180 &&
            coords[0] <= 180 &&
            coords[1] >= -90 &&
            coords[1] <= 90,
          message: 'Location coordinates must be valid [lng, lat] values.',
        },
      },
    },
    wage: {
      type: Number,
      required: true,
      min: 100,
      max: 100000,
      index: true,
    },
    duration: {
      type: String,
      trim: true,
      maxlength: 60,
      default: '1 month',
    },
    shift: {
      type: String,
      trim: true,
      maxlength: 60,
      default: '8 AM – 6 PM',
    },
    startDate: {
      type: Date,
      default: Date.now,
    },
    workersNeeded: {
      type: Number,
      required: true,
      min: 1,
      max: 500,
      default: 1,
    },
    hired: {
      type: Number,
      min: 0,
      default: 0,
    },
    applicantsCount: {
      type: Number,
      min: 0,
      default: 0,
    },
    skills: {
      type: [String],
      default: () => [],
      index: true,
    },
    experience: {
      type: String,
      trim: true,
      maxlength: 60,
      default: 'Any',
    },
    experienceYears: {
      type: Number,
      min: 0,
      max: 50,
      default: 0,
    },
    perks: {
      type: [String],
      default: () => [],
    },
    urgent: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: JOB_STATUSES,
      default: 'active',
      index: true,
    },
    fraud: {
      risk: { type: Number, min: 0, max: 100, default: 4 },
      level: { type: String, enum: ['low', 'medium', 'high'], default: 'low' },
      reasons: { type: [String], default: () => [] },
    },
    postedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  { timestamps: true },
)

jobSchema.index({ location: '2dsphere' })
jobSchema.index({ status: 1, district: 1, category: 1, wage: 1 })
jobSchema.index({ employerId: 1, status: 1, createdAt: -1 })

export const Job = mongoose.model('Job', jobSchema)

import mongoose from 'mongoose'

const skillEntrySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    level: { type: Number, min: 10, max: 100, default: 50 },
  },
  { _id: false },
)

const historyEntrySchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    role: { type: String, required: true, trim: true, maxlength: 100 },
    employer: { type: String, required: true, trim: true, maxlength: 120 },
    place: { type: String, trim: true, maxlength: 120, default: '' },
    from: { type: String, trim: true, maxlength: 40, default: '' },
    to: { type: String, trim: true, maxlength: 40, default: 'Present' },
    description: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { _id: false },
)

const certificateEntrySchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 140 },
    issuer: { type: String, trim: true, maxlength: 140, default: '' },
    number: { type: String, trim: true, maxlength: 80, default: '' },
    issued: { type: String, trim: true, maxlength: 40, default: '' },
    verified: { type: Boolean, default: false },
  },
  { _id: false },
)

const workerProfileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    workerId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    primarySkill: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
      default: 'Mason',
    },
    skills: {
      type: [skillEntrySchema],
      default: () => [],
    },
    experience: {
      type: Number,
      min: 0,
      max: 70,
      default: 0,
    },
    expectedWage: {
      type: Number,
      min: 0,
      max: 100000,
      default: 600,
    },
    languages: {
      type: [String],
      default: () => ['Hindi'],
    },
    available: {
      type: Boolean,
      default: true,
    },
    availability: {
      days: {
        type: [String],
        default: () => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      },
      shift: {
        type: String,
        enum: ['day', 'night', 'flexible'],
        default: 'day',
      },
      radiusKm: {
        type: Number,
        min: 1,
        max: 200,
        default: 15,
      },
    },
    area: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
    },
    district: {
      type: String,
      trim: true,
      maxlength: 80,
      default: 'Jaipur',
    },
    dob: {
      type: String,
      trim: true,
      maxlength: 30,
      default: '',
    },
    bloodGroup: {
      type: String,
      trim: true,
      maxlength: 10,
      default: '',
    },
    address: {
      type: String,
      trim: true,
      maxlength: 300,
      default: '',
    },
    emergencyContact: {
      type: String,
      trim: true,
      maxlength: 160,
      default: '',
    },
    about: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: '',
    },
    history: {
      type: [historyEntrySchema],
      default: () => [],
    },
    certificates: {
      type: [certificateEntrySchema],
      default: () => [],
    },
    location: {
      type: {
        type: String,
        enum: ['Point'],
      },
      coordinates: {
        type: [Number],
        default: undefined,
      },
    },
    verification: {
      phone: { type: Boolean, default: true },
      aadhaar: { type: Boolean, default: false },
      skills: { type: Boolean, default: false },
      bank: { type: Boolean, default: false },
      police: { type: String, enum: ['none', 'requested', 'verified'], default: 'none' },
    },
    rating: {
      type: Number,
      default: 0,
    },
    reviews: {
      type: Number,
      default: 0,
    },
    jobsDone: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true },
)

workerProfileSchema.index({ location: '2dsphere' }, { sparse: true })

export const WorkerProfile = mongoose.model('WorkerProfile', workerProfileSchema)

import mongoose from 'mongoose'

export const USER_ROLES = ['worker', 'employer', 'admin', 'panchayat']
export const USER_STATUSES = ['active', 'pending', 'suspended']

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    phone: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: undefined,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      required: true,
    },
    contractor: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: USER_STATUSES,
      default: 'active',
    },
    phoneVerified: {
      type: Boolean,
      default: false,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    district: {
      type: String,
      trim: true,
      maxlength: 80,
      default: 'Jaipur',
    },
    title: {
      type: String,
      trim: true,
      maxlength: 100,
      default: undefined,
    },
    panchayat: {
      type: String,
      trim: true,
      maxlength: 120,
      default: undefined,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true },
)

userSchema.index(
  { email: 1 },
  {
    unique: true,
    partialFilterExpression: { email: { $type: 'string' } },
  },
)

export const User = mongoose.model('User', userSchema)

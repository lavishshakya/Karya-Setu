import mongoose from 'mongoose'

const employerProfileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    company: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    contractor: {
      type: Boolean,
      default: false,
    },
    businessType: {
      type: String,
      trim: true,
      maxlength: 80,
      default: 'Builder / contractor',
    },
    gstin: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 20,
      default: '',
    },
    udyam: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 30,
      default: '',
    },
    contactPerson: {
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
    address: {
      type: String,
      trim: true,
      maxlength: 300,
      default: '',
    },
    about: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: '',
    },
    verification: {
      phone: { type: Boolean, default: true },
      gstin: { type: Boolean, default: false },
      udyam: { type: Boolean, default: false },
      address: { type: Boolean, default: false },
      licence: { type: String, enum: ['none', 'pending', 'verified', 'rejected'], default: 'none' },
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedPlus: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true },
)

export const EmployerProfile = mongoose.model('EmployerProfile', employerProfileSchema)

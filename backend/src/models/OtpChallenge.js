import mongoose from 'mongoose'

const otpChallengeSchema = new mongoose.Schema(
  {
    phone: {
      type: String,
      required: true,
      index: true,
    },
    purpose: {
      type: String,
      enum: ['register', 'password_reset'],
      required: true,
    },
    codeHash: {
      type: String,
      required: true,
    },
    proofHash: {
      type: String,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    resendCount: {
      type: Number,
      default: 0,
    },
    lastSentAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true },
)

otpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const OtpChallenge = mongoose.model('OtpChallenge', otpChallengeSchema)
